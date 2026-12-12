import { conflict } from '../core/errors.ts';

/** Coalesce repeated idempotent requests within one API process. The database remains
 * the authoritative durable idempotency boundary, including across restarts. */
export class InFlightAnswers<T> {
    private readonly entries = new Map<string, { question: string; promise: Promise<T> }>();

    run(key: string, question: string, work: () => Promise<T>): Promise<T> {
        const existing = this.entries.get(key);
        if (existing) {
            if (existing.question !== question) return Promise.reject(conflict('This request identifier has already been used for a different question.'));
            return existing.promise;
        }
        const promise = Promise.resolve().then(work).finally(() => this.entries.delete(key));
        this.entries.set(key, { question, promise });
        return promise;
    }
}
