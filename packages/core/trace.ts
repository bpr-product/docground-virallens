import { AsyncLocalStorage } from 'node:async_hooks';
import { AppError } from './errors.ts';
import { progressFromTrace } from './request-progress.ts';

type Fields = Record<string, unknown>;
const context = new AsyncLocalStorage<Fields>();
export function withTrace<T>(fields: Fields, fn: () => T): T {
    return context.run({ ...context.getStore(), ...fields }, fn);
}
/** Metadata is always logged. Content is opt-in, development-only, and bounded. */
export function traceContent(value: string): string | undefined {
    if (process.env.NODE_ENV === 'production' || process.env.DOCGROUND_TRACE_CONTENT !== '1') return undefined;
    return value.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 1200);
}
export function trace(event: string, fields: Fields = {}) {
    progressFromTrace(event);
    if (process.env.NODE_ENV === 'test') return;
    console.info(JSON.stringify({ time: new Date().toISOString(), event, ...context.getStore(), ...fields }));
}
export function traceError(error: unknown): Fields {
    // Never stringify provider errors or database messages; they can include secrets or source data.
    return { errorClass: error instanceof Error ? error.name : 'unknown', code: error instanceof AppError ? error.code : 'UNEXPECTED', retryable: error instanceof AppError ? error.retryable : undefined };
}
export async function traced<T>(event: string, fields: Fields, fn: () => Promise<T>): Promise<T> {
    const started = Date.now();
    trace(`${event}.start`, fields);
    try { const result = await fn(); trace(`${event}.done`, { ...fields, ms: Date.now() - started }); return result; }
    catch (error) { trace(`${event}.failed`, { ...fields, ...traceError(error), ms: Date.now() - started }); throw error; }
}
