import { AsyncLocalStorage } from 'node:async_hooks';
import { AppError } from './errors.ts';
import { freeHosting, policy } from './policy.ts';
import type { CallProvider } from '../providers/ai-models.ts';

export type WorkKind = 'chat' | 'ingest';
export type CallKind = 'generation' | 'embedding';
export type TokenUsage = { input: number; output: number };
export type CallEstimate = TokenUsage & { kind: CallKind };
function intSetting(name: string, fallback: number, min: number, max: number): number {
    const raw = process.env[name];
    if (!raw) return fallback;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error(`Invalid ${name}; expected integer ${min}..${max}`);
    return n;
}
// The free deployment deliberately leaves account-wide headroom. These are
// application estimates, not Cloudflare's authoritative billing counter.
export const aiPolicy = Object.freeze({
    dailyNeurons: intSetting('DOCGROUND_AI_DAILY_NEURONS', 9000, 100, freeHosting ? 10000 : 1000000),
    workspaceNeurons: intSetting('DOCGROUND_AI_WORKSPACE_NEURONS', 4500, 100, freeHosting ? 10000 : 1000000),
    ingestReserveNeurons: intSetting('DOCGROUND_AI_INGEST_RESERVE_NEURONS', 300, 0, 1000),
    dailyTokens: intSetting('DOCGROUND_AI_DAILY_TOKENS', 2000000, 10000, 100000000),
    workspaceTokens: intSetting('DOCGROUND_AI_WORKSPACE_TOKENS', 500000, 10000, 100000000),
    // Conservative limits within the published GPT-OSS Free allocation.
    groqDailyTokens: intSetting('DOCGROUND_GROQ_DAILY_TOKENS',160000,1000,200000),
    groqWorkspaceTokens: intSetting('DOCGROUND_GROQ_WORKSPACE_TOKENS',50000,1000,200000),
    groqMinuteTokens: intSetting('DOCGROUND_GROQ_MINUTE_TOKENS',7500,1000,8000),
    groqDailyCalls: 800, groqMinuteCalls: 25, groqEvidenceTokens: 2400,
    chats: intSetting('DOCGROUND_AI_CHAT_CONCURRENCY', freeHosting ? 2 : 6, 1, 32),
    calls: intSetting('DOCGROUND_AI_CALL_CONCURRENCY', freeHosting ? 3 : 8, 1, 40),
    ingestCalls: freeHosting ? 1 : 2,
    requestMs: 120000, callMs: policy.providerTimeoutMs,
    requestCalls: 10, requestInput: 64000, requestOutput: 8500,
    generationInput: 16000, evidenceTokens: 10500,
    leaseGraceMs: 30000, cacheMinutes: 15, cacheEntries: 64,
});
// UTF-8-weighted conservative heuristic; no provider tokenizer is bundled.
// Includes JSON schema, message framing and unicode bytes. Provider reports,
// when present, are reconciled separately rather than called exact estimates.
export function estimateTokens(value: string): number {
    return Math.ceil(Buffer.byteLength(value, 'utf8') / 2.8) + 32;
}
export function generationEstimate(system: string, prompt: string, schema: unknown, output: number): CallEstimate {
    const input = estimateTokens(JSON.stringify({messages:[{role:'system',content:system},{role:'user',content:prompt}],schema})) + 128;
    if (!Number.isSafeInteger(output) || output < 1 || output > 3000 || input > aiPolicy.generationInput || input + output > 22000)
        throw new AppError(422, 'AI_INPUT_BUDGET', 'The question and source context exceed the AI input budget. Select fewer documents or ask a narrower question.');
    return { kind: 'generation', input, output };
}
export function embeddingEstimate(values: string[]): CallEstimate {
    if (!values.length || values.length > 16 || values.some(v => estimateTokens(v) > 7800))
        throw new AppError(422, 'AI_INPUT_BUDGET', 'The embedding request exceeds the supported input budget.');
    return {kind:'embedding',input:values.reduce((sum,v)=>sum+estimateTokens(v),0),output:0};
}
// Rates from Cloudflare Workers AI pricing for the two pinned models, checked
// 2026-12-12. Integer milli-neurons avoid rounding drift. OpenAI uses tokens
// (milli-tokens) instead, not a fabricated dollar price. Never mix units.
export function chargeMilli(provider: CallProvider, kind: CallKind, usage: TokenUsage): number {
    if (provider !== 'cloudflare') return (usage.input + usage.output) * 1000;
    const n = kind === 'embedding' ? usage.input * 1075 : usage.input * 26668 + usage.output * 204805;
    return Math.max(1, Math.ceil(n / 1000));
}
export function validUsage(input: unknown, output: unknown = 0): TokenUsage | undefined {
    if (typeof input !== 'number' || typeof output !== 'number' || !Number.isSafeInteger(input) || !Number.isSafeInteger(output) || input <= 0 || output < 0 || input > 1000000 || output > 1000000) return undefined;
    return {input,output};
}
export function readProviderUsage(value: unknown, kind: CallKind): TokenUsage | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const v = value as Record<string,unknown>;
    const output=kind==='embedding'?0:v.completion_tokens??v.output_tokens??v.outputTokens;
    if(typeof output!=='number')return undefined;
    return validUsage(v.prompt_tokens ?? v.input_tokens ?? v.inputTokens ?? (kind === 'embedding' ? v.tokens ?? v.total_tokens : undefined),output);
}
export function budgetLimits(provider: CallProvider, kind: WorkKind) {
    if(provider==='groq')return {global:aiPolicy.groqDailyTokens*1000,workspace:Math.min(aiPolicy.groqDailyTokens,aiPolicy.groqWorkspaceTokens)*1000};
    const total = (provider==='cloudflare'?aiPolicy.dailyNeurons:aiPolicy.dailyTokens)*1000;
    const workspace = Math.min(total,(provider==='cloudflare'?aiPolicy.workspaceNeurons:aiPolicy.workspaceTokens)*1000);
    const reserve = provider==='cloudflare'?Math.min(Math.floor(total/5),aiPolicy.ingestReserveNeurons*1000):Math.floor(total/20);
    return {global:kind==='chat'?total-reserve:total,workspace};
}
export const budgetError = () => new AppError(503, 'AI_BUDGET_EXHAUSTED', 'Today’s shared AI allowance is currently reserved or used. Try again later or use library information and previously verified answers.', true);
export const busyError = () => new AppError(429, 'AI_BUSY', 'Other document questions are being processed. Please retry shortly.', true);
export const deadlineError = () => new AppError(503, 'AI_DEADLINE', 'This question exceeded its processing time budget. Try a more specific question.', true);
export type Work = {workspaceId: string; kind: WorkKind; deadline: number; signal: AbortSignal; calls: number; input: number; output: number;generationProvider?:CallProvider};
const workContext = new AsyncLocalStorage<Work>();
export function runInWork<T>(workspaceId: string, kind: WorkKind, fn: () => Promise<T>, external?: AbortSignal): Promise<T> {
    const timeout=AbortSignal.timeout(aiPolicy.requestMs);
    const signal=external?AbortSignal.any([external,timeout]):timeout;
    return workContext.run({workspaceId,kind,deadline:Date.now()+aiPolicy.requestMs,signal,calls:0,input:0,output:0},fn);
}
export function currentWork(): Work {
    const work=workContext.getStore();
    if(!work)throw new AppError(503,'AI_CONTEXT_REQUIRED','The AI operation was not admitted by the application.');
    return work;
}
export function checkDeadline(): void {
    const work=workContext.getStore();
    if(work&&(work.signal.aborted||Date.now()>=work.deadline))throw deadlineError();
}
export function takeCall(estimate: CallEstimate): Work {
    const work=currentWork();
    checkDeadline();
    if(work.calls+1>aiPolicy.requestCalls || work.input+estimate.input>aiPolicy.requestInput || work.output+estimate.output>aiPolicy.requestOutput)
        throw new AppError(503,'AI_REQUEST_BUDGET','This question reached its AI processing budget. Try a narrower question.',true);
    work.calls++;work.input+=estimate.input;work.output+=estimate.output;
    return work;
}
export function callSignal(work:Work, external?:AbortSignal):AbortSignal {
    const left=work.deadline-Date.now();
    if(left<=0||work.signal.aborted)throw deadlineError();
    const timeout=AbortSignal.timeout(Math.max(1,Math.min(left,aiPolicy.callMs)));
    return AbortSignal.any([work.signal,timeout,...(external?[external]:[])]);
}
export type Circuit = {failures:number; until:Date|null};
export function nextCircuit(previous: Circuit, code: string | null, now: Date, retryAfterMs?:number): Circuit {
    const delay=(fallback:number)=>Math.max(fallback,Math.min(86400000,retryAfterMs??0));
    // 4006 is an account restriction, not proof of a particular reset time.
    if(code==='AI_PROVIDER_LIMIT')return {failures:3,until:new Date(+now+delay(300000))};
    if(code===null)return {failures:0,until:null};
    if(code==='AI_QUOTA_EXHAUSTED'){
        const midnight=new Date(now);midnight.setUTCHours(24,0,0,0);
        return {failures:3,until:midnight};
    }
    if(code==='AI_AUTHORIZATION_FAILED'||code==='AI_MODEL_UNAVAILABLE')return {failures:3,until:new Date(+now+300000)};
    if(code==='AI_RATE_LIMITED')return {failures:3,until:new Date(+now+delay(15000))};
    if(code==='AI_SERVICE_UNAVAILABLE'||code==='AI_CALL_TIMEOUT'){
        const failures=Math.min(3,previous.failures+1);
        return {failures,until:failures>=3?new Date(+now+30000):null};
    }
    return previous; // malformed model JSON is not an infrastructure outage
}
export function isWorkerAdmissionError(error: unknown): boolean {
    return error instanceof AppError && ['AI_BUSY','AI_BUDGET_EXHAUSTED','AI_CIRCUIT_OPEN','AI_QUOTA_EXHAUSTED','AI_RATE_LIMITED','AI_PROVIDER_LIMIT'].includes(error.code);
}
