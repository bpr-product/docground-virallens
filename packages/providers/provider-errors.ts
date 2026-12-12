import { AppError } from '../core/errors.ts';
/** Never propagate provider response bodies, credentials, or source text to logs or clients. */
export function providerError(status: number | undefined, codes: readonly (string | number)[] = [], retryAfterMs?:number): AppError {
    const values = new Set(codes.map(String));
    if (status === 401 || status === 403 || values.has('invalid_api_key') || values.has('10000') || values.has('9109'))
        return new AppError(503, 'AI_AUTHORIZATION_FAILED', 'The AI service rejected its credentials or model access. Check the server configuration.', false);
    if (values.has('3036') || values.has('insufficient_quota') || values.has('credit_balance_exhausted') || values.has('billing_hard_limit_reached'))
        return new AppError(503, 'AI_QUOTA_EXHAUSTED', 'The AI service usage quota is exhausted. Try after the quota resets or contact the administrator.', false);
    if(status===429&&values.has('4006'))return new AppError(503,'AI_PROVIDER_LIMIT','The AI provider has restricted requests for this account. Try again later.',true,retryAfterMs);
    if (status === 429)
        return new AppError(503, 'AI_RATE_LIMITED', 'The AI provider is currently rate limited. Try again later.', true,retryAfterMs);
    if (status === 404 || status === 410 || values.has('5007') || values.has('3042') || values.has('5028'))
        return new AppError(503, 'AI_MODEL_UNAVAILABLE', 'The configured AI model is not available.', false);
    if(status===400&&values.has('json_validate_failed'))return badProviderResponse();
    if (status === 400 || status === 413 || status === 422)
        return new AppError(503, 'AI_REQUEST_REJECTED', 'The AI service rejected the request. The administrator may need to adjust the configuration or input limits.', false);
    return new AppError(503, 'AI_SERVICE_UNAVAILABLE', 'The AI service is temporarily unavailable. Please retry.', true);
}
export function badProviderResponse(): AppError {
    return new AppError(503, 'AI_INVALID_RESPONSE', 'The AI service returned an invalid response. Please retry.', true);
}
function record(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}
export function extractProviderCodes(value: unknown): (string | number)[] {
    const result = record(value);
    const error = record(result.error);
    return [result.code, error.code, error.type, ...(Array.isArray(result.errors) ? result.errors.map(item => record(item).code) : [])].filter((v): v is number | string => typeof v === 'number' || typeof v === 'string');
}
export function normalizeProviderError(error: unknown): AppError {
    if (error instanceof AppError) return error;
    const e = record(error);
    const status = typeof e.statusCode === 'number' ? e.statusCode : undefined;
    let body: unknown;
    if (typeof e.responseBody === 'string') {
        try { body = JSON.parse(e.responseBody); } catch { /* Only parse known fields. */ }
    }
    const codes = [...extractProviderCodes(e.data), ...extractProviderCodes(body), ...extractProviderCodes(e)];
    return providerError(status, codes);
}

/** Only numeric retry seconds and numeric provider codes reach diagnostics. */
export function retryDelay(header:string|null):number|undefined{
    if(!header||!/^\d+(?:\.\d+)?$/.test(header))return undefined;
    const ms=Math.ceil(Number(header)*1000);return Number.isSafeInteger(ms)&&ms>0?Math.min(ms,86400000):undefined;
}
export function safeProviderCodes(codes:readonly(string|number)[]):string[]{return [...new Set(codes.map(String).filter(c=>/^\d{1,8}$/.test(c)))].slice(0,8);}
