import { ApiError, isReady } from './api.ts';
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
    const partial = documents.filter(d => d.status === 'partial');
    const unavailable = documents.filter(d => !isReady(d));
    return { searchable: documents.filter(isReady).length, partial, unavailable };
}

export function chatPhaseLabel(phase: ChatPhase): string {
    if (phase === 'confirming') return 'Answer generated. Checking saved sources…';
    if (phase === 'recovering') return 'Connection interrupted. Checking whether your answer was saved…';
    return 'Searching and checking your sources…';
}
