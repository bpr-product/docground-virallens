import { aiModels } from './ai-models.ts';
import { badProviderResponse, extractProviderCodes, providerError, retryDelay, safeProviderCodes } from './provider-errors.ts';
import { AppError } from '../core/errors.ts';
import { trace } from '../core/trace.ts';
import { readProviderUsage, type TokenUsage } from '../core/ai-budget.ts';

type Options = { accountId: string; token: string; timeoutMs: number; fetcher?: typeof fetch };
type JsonRecord = Record<string, unknown>;
const object = (v: unknown): JsonRecord => v && typeof v === 'object' && !Array.isArray(v) ? v as JsonRecord : {};

/** Workers AI's native JSON mode and OpenAI-compatible embeddings have different response shapes. */
export class CloudflareAI {
    readonly #base: string;
    readonly #token: string;
    readonly #timeoutMs: number;
    readonly #fetch: typeof fetch;
    constructor(options: Options) {
        if (!/^[a-f0-9]{32}$/i.test(options.accountId) || !options.token.trim())
            throw new AppError(503, 'AI_AUTHORIZATION_FAILED', 'Configure a valid Cloudflare account ID and API token.');
        this.#base = `https://api.cloudflare.com/client/v4/accounts/${options.accountId}/ai`;
        this.#token = options.token;
        this.#timeoutMs = options.timeoutMs;
        this.#fetch = options.fetcher ?? fetch;
    }
    async #post(path: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
        const timeout = AbortSignal.timeout(this.#timeoutMs);
        const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
        try {
            const response = await this.#fetch(this.#base + path, {
                method: 'POST',
                headers: { Authorization: `Bearer ${this.#token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(body), signal: requestSignal, redirect: 'error',
            });
            let data: unknown;
            try { data = await response.json(); } catch { if (!response.ok) throw providerError(response.status); throw badProviderResponse(); }
            if (!response.ok || object(data).success === false){
                const codes=extractProviderCodes(data),retryAfterMs=retryDelay(response.headers.get('retry-after'));
                trace('ai.provider_rejected',{provider:'cloudflare',httpStatus:response.status,providerCodes:safeProviderCodes(codes),retryAfterMs});
                throw providerError(response.ok ? undefined : response.status,codes,retryAfterMs);
            }
            return data;
        } catch (error) {
            if (error instanceof AppError) throw error;
            if (signal?.aborted) signal.throwIfAborted();
            throw providerError(undefined);
        }
    }
    async embed(values: string[], signal?: AbortSignal, report?: (usage:TokenUsage)=>void): Promise<number[][]> {
        if (!values.length) return [];
        const data = object(await this.#post('/v1/embeddings', { model: aiModels.cloudflare.embedding, input: values }, signal));
        // The compatible endpoint returns index + embedding, not the native result.data shape.
        if (!Array.isArray(data.data) || data.data.length !== values.length) throw badProviderResponse();
        const usage=readProviderUsage(data.usage,'embedding');
        if(usage)report?.(usage);
        const ordered: number[][] = [];
        const seen = new Set<number>();
        for (const item of data.data) {
            const { index, embedding } = object(item);
            if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= values.length || seen.has(index) || !Array.isArray(embedding) || embedding.length !== aiModels.cloudflare.dimensions || !embedding.every(n => typeof n === 'number' && Number.isFinite(n)) || !embedding.some(n => n !== 0)) throw badProviderResponse();
            seen.add(index);
            ordered[index] = embedding;
        }
        return ordered;
    }
    async structured(schema: Record<string, unknown>, system: string, prompt: string, maxTokens: number, signal?:AbortSignal, report?: (usage:TokenUsage)=>void): Promise<unknown> {
        const data = object(await this.#post(`/run/${aiModels.cloudflare.generation}`, {
            messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
            response_format: { type: 'json_schema', json_schema: schema },
            max_tokens: maxTokens, temperature: 0, stream: false,
        },signal));
        const usage=readProviderUsage(object(data.result).usage??data.usage,'generation');
        if(usage)report?.(usage);
        const response = object(data.result).response;
        if (typeof response === 'string') {
            try { return JSON.parse(response); } catch { throw badProviderResponse(); }
        }
        if (response && typeof response === 'object') return response;
        throw badProviderResponse();
    }
}
