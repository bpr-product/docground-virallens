import { ApiError, isReady } from './api.ts';
import { documentHealth } from './document-health.ts';
import type { Chat, DocumentItem, Message } from './api.ts';

export type ChatAttempt = { question: string; requestId: string; conversationId?: string };
export type ChatPhase = 'answering' | 'confirming' | 'recovering';

/** Match the idempotency key, never just the question text (which may be repeated). */
export function savedMessage(chat: Chat | undefined, attempt: ChatAttempt): Message | undefined {
    if (!chat || (attempt.conversationId && chat.id !== attempt.conversationId)) return undefined;
    return chat.messages.find(message => message.requestId === attempt.requestId && (message.question === attempt.question || (message.answer.status === 'invalidated' && message.answer.invalidationReason === 'deleted')));
}

/** An upstream HTTP error without our problem envelope is not proof the write failed. */
export function isUncertainResponse(error: unknown): boolean {
    if (error instanceof ApiError) {
        return error.code === 'RESPONSE_INVALID' || (error.code === 'REQUEST_FAILED' && (error.status === 408 || error.status >= 500));
    }
    return error instanceof TypeError || (error instanceof Error && error.name === 'TimeoutError');
}

function isRecoverableHistoryError(error: unknown): boolean {
    return isUncertainResponse(error) || (error instanceof ApiError && (error.status >= 500 || error.status === 429 || error.status === 408));
}

type Operations = {
    send: () => Promise<Message>;
    readHistory: () => Promise<Chat>;
    isCurrent: () => boolean;
    onPhase: (phase: ChatPhase) => void;
    retry?: boolean;
    maxChecks?: number;
    wait?: () => Promise<void>;
};

/** Never automatically repeat a POST after an ambiguous transport failure. Read authoritative history instead. */
export async function settleChatRequest(attempt: ChatAttempt, ops: Operations): Promise<Chat | undefined> {
    if (!ops.isCurrent()) return;
    if (ops.retry) {
        ops.onPhase('confirming');
        try {
            const history = await ops.readHistory();
            if (!ops.isCurrent()) return;
            if (savedMessage(history, attempt)) return history;
        } catch (error) {
            if (!ops.isCurrent()) return;
            if (!isRecoverableHistoryError(error)) throw error;
        }
    }
    if (!ops.isCurrent()) return;
    ops.onPhase('answering');
    let acknowledged = false;
    try {
        await ops.send();
        acknowledged = true;
    } catch (error) {
        if (!ops.isCurrent()) return;
        if (!isUncertainResponse(error)) throw error;
    }
    if (!ops.isCurrent()) return;
    ops.onPhase(acknowledged ? 'confirming' : 'recovering');
    const maxChecks = ops.maxChecks ?? 24;
    const wait = ops.wait ?? (() => new Promise<void>(resolve => setTimeout(resolve, 5000)));
    const deadline = Date.now() + 120_000;
    for (let check = 0; check < maxChecks && Date.now() < deadline; check++) {
        if (!ops.isCurrent()) return;
        try {
            const history = await ops.readHistory();
            if (!ops.isCurrent()) return;
            if (savedMessage(history, attempt)) return history;
            // If the server already acknowledged the write but history no longer contains it,
            // a deletion or source replacement may have occurred. Do not display the old response.
            if (acknowledged) throw new ApiError(409, 'ANSWER_NO_LONGER_AVAILABLE', 'The answer is no longer available in this conversation. Your documents may have changed.');
        } catch (error) {
            if (!ops.isCurrent()) return;
            if (!isRecoverableHistoryError(error)) throw error;
        }
        ops.onPhase('recovering');
        if (check + 1 < maxChecks) await wait();
    }
    if (!ops.isCurrent()) return;
    throw new ApiError(504, 'ANSWER_UNCONFIRMED', 'We could not confirm whether your answer was saved. Retry will check the same request before sending it again.');
}

/** Keep cached data visible when a background refresh fails. */
export function blockingQueryError(error: unknown, data: unknown, busy: boolean): unknown {
    return !busy && data === undefined ? error : undefined;
}

export function scopeCoverage(documents: DocumentItem[]) {
    const partial = documents.filter(d => isReady(d)&&documentHealth(d).tone==='warn');
    const unavailable = documents.filter(d => !isReady(d));
    return { searchable: documents.filter(isReady).length, partial, unavailable };
}

export function chatPhaseLabel(phase: ChatPhase): string {
    if (phase === 'confirming') return 'Answer ready. Checking saved sources…';
    if (phase === 'recovering') return 'Connection dropped. Checking whether your answer was saved…';
    return 'Searching and checking your sources…';
}

export type RequestStage='checking'|'planning'|'searching'|'drafting'|'verifying'|'waiting_capacity'|'saving';
export type RequestProgress={stage:RequestStage|null;startedAt?:number;updatedAt?:number};
const progressLabels:Record<RequestStage,string>={
    checking:'Checking your library…',planning:'Understanding your question…',searching:'Finding relevant passages…',drafting:'Preparing an answer from your sources…',verifying:'Checking claims against their citations…',waiting_capacity:'Waiting for AI capacity · no need to retry',saving:'Saving your answer…',
};
export function requestProgressLabel(phase:ChatPhase,stage:RequestStage|null|undefined):string{
    return phase!=='answering'?chatPhaseLabel(phase):stage?progressLabels[stage]??'Working on your question…':'Working on your question…';
}
export function chatErrorDetails(error:unknown):{message:string;retry:boolean;reference?:string;capacity?:boolean}{
    if(!(error instanceof ApiError))return {message:'The connection was interrupted. Retry will check whether your answer was saved.',retry:true};
    const code=error.code;
    const messages:Record<string,string>={
        USAGE_LIMIT:'Your hourly workspace question limit has been reached. Your files and saved answers are unchanged. Try again when the allowance resets.',
        AI_BUSY:'Several questions are being answered right now. Try again shortly.',
        AI_PROVIDER_LIMIT:'The AI provider is restricting requests. Your PDFs are still available. Try again later or open your library.',
        AI_QUOTA_EXHAUSTED:'The AI usage allowance is currently exhausted. Your PDFs and saved answers are still available.',
        AI_BUDGET_EXHAUSTED:'The shared AI allowance is currently in use. Try again later or review your saved answers.',
        AI_RATE_LIMITED:'The AI provider is busy. Try again later.',
        AI_PROVIDER_WINDOW:'AI capacity is temporarily full. Try again when capacity becomes available.',
        AI_CIRCUIT_OPEN:'AI service is temporarily unavailable. Your files and history are unchanged.',
        AI_REQUEST_BUDGET:'This request requires more AI processing than available. Ask a narrower question.',
        AI_PROVIDER_INPUT_LIMIT:'This request is too large for the available AI model. Select fewer sources or ask a narrower question.',
        AI_INPUT_BUDGET:'Your question and source context are too large. Select fewer sources or ask a narrower question.',
        AI_DEADLINE:'The answer took too long to complete. Try a more specific question.',
        AI_INVALID_RESPONSE:'I could not validate the response. Retry your question, or edit it if you want to be more specific. Your files have not changed.',
    };
    return {message:messages[code]??error.message,capacity:['USAGE_LIMIT','AI_BUSY','AI_PROVIDER_LIMIT','AI_QUOTA_EXHAUSTED','AI_BUDGET_EXHAUSTED','AI_RATE_LIMITED','AI_PROVIDER_WINDOW','AI_CIRCUIT_OPEN'].includes(code),retry:error.retryable!==false&&!['AI_INPUT_BUDGET','AI_PROVIDER_INPUT_LIMIT','AI_REQUEST_BUDGET','AI_AUTHORIZATION_FAILED','AI_MODEL_UNAVAILABLE','AUTH_REQUIRED','INVALID_INPUT'].includes(code),reference:error.requestId};
}
