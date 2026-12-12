import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError, request } from '../apps/web/lib/api.ts';
import type { Chat, DocumentItem, Message } from '../apps/web/lib/api.ts';
import { blockingQueryError, chatPhaseLabel, savedMessage, scopeCoverage, settleChatRequest } from '../apps/web/lib/chat-request.ts';
import type { ChatPhase } from '../apps/web/lib/chat-request.ts';
import { InFlightAnswers } from '../packages/rag/in-flight.ts';
import { AppError } from '../packages/core/errors.ts';
import { ConversationRequests } from '../apps/web/lib/conversation-requests.ts';

const attempt = { conversationId: 'chat-one', requestId: 'request-one', question: 'What is the price of RF-240?' };
const message: Message = { id: 'message-one', requestId: attempt.requestId, question: attempt.question, answer: { status: 'answered', claims: [], citations: [], explanation: '' }, createdAt: '2026-12-11T00:00:00Z', knowledgeRevision: '1' };
const empty: Chat = { id: attempt.conversationId, title: 'Fixture', documentIds: null, createdAt: message.createdAt, updatedAt: message.createdAt, messages: [] };
const saved: Chat = { ...empty, messages: [message] };
const immediate = async () => {};
function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

test('slow answer stays in answering state until the POST completes', async () => {
    const response = deferred<Message>();
    const phases: ChatPhase[] = [];
    let reads = 0;
    const result = settleChatRequest(attempt, { send: () => response.promise, readHistory: async () => { reads++; return saved; }, isCurrent: () => true, onPhase: phase => phases.push(phase), wait: immediate });
    assert.deepEqual(phases, ['answering']);
    assert.equal(reads, 0);
    response.resolve(message);
    assert.equal(await result, saved);
    assert.deepEqual(phases, ['answering', 'confirming']);
    assert.equal(reads, 1);
});

test('a proxy 504 recovers the exact persisted message without a duplicate POST', async () => {
    let sends = 0, reads = 0;
    const phases: ChatPhase[] = [];
    const result = await settleChatRequest(attempt, {
        send: async () => { sends++; throw new ApiError(504, 'REQUEST_FAILED', 'Gateway timeout'); },
        readHistory: async () => ++reads === 1 ? empty : saved,
        isCurrent: () => true, onPhase: phase => phases.push(phase), wait: immediate,
    });
    assert.equal(result, saved);
    assert.equal(sends, 1);
    assert.equal(reads, 2);
    assert.ok(phases.includes('recovering'));
});

test('a saved answer survives a subsequent structured history-read failure', async () => {
    let reads = 0;
    const result = await settleChatRequest(attempt, {
        send: async () => message,
        readHistory: async () => { if (++reads === 1) throw new ApiError(500, 'INTERNAL_ERROR', 'Read interrupted'); return saved; },
        isCurrent: () => true, onPhase: () => {}, wait: immediate,
    });
    assert.equal(result, saved);
    assert.equal(reads, 2);
});

test('a history-read rate limit after a successful send is retried as a read only', async () => {
    let reads = 0, sends = 0;
    const result = await settleChatRequest(attempt, {
        send: async () => { sends++; return message; },
        readHistory: async () => { if (++reads === 1) throw new ApiError(429, 'RATE_LIMIT', 'Busy'); return saved; },
        isCurrent: () => true, onPhase: () => {}, wait: immediate,
    });
    assert.equal(result, saved);
    assert.equal(sends, 1);
});

test('a genuine quota failure is returned immediately instead of displaying fake progress', async () => {
    let reads = 0;
    await assert.rejects(settleChatRequest(attempt, {
        send: async () => { throw new ApiError(503, 'AI_QUOTA_EXHAUSTED', 'Daily quota exhausted'); },
        readHistory: async () => { reads++; return empty; }, isCurrent: () => true, onPhase: () => {}, wait: immediate,
    }), (error: unknown) => error instanceof ApiError && error.code === 'AI_QUOTA_EXHAUSTED');
    assert.equal(reads, 0);
});

test('a repeated question with another request ID is not mistaken for the pending answer', () => {
    assert.equal(savedMessage({ ...empty, messages: [{ ...message, requestId: 'older-request' }] }, attempt), undefined);
    assert.equal(savedMessage({ ...saved, id: 'another-chat' }, attempt), undefined);
    assert.equal(savedMessage(saved, attempt), message);
});

test('a manual retry checks saved history first and does not regenerate a completed answer', async () => {
    let sends = 0;
    const result = await settleChatRequest(attempt, {
        send: async () => { sends++; return message; }, readHistory: async () => saved,
        isCurrent: () => true, onPhase: () => {}, retry: true, wait: immediate,
    });
    assert.equal(result, saved);
    assert.equal(sends, 0);
});

test('after bounded read recovery, an uncertain request reports its uncertain outcome', async () => {
    let sends = 0, reads = 0;
    await assert.rejects(settleChatRequest(attempt, {
        send: async () => { sends++; throw new TypeError('Offline'); },
        readHistory: async () => { reads++; return empty; }, isCurrent: () => true, onPhase: () => {}, maxChecks: 3, wait: immediate,
    }), (error: unknown) => error instanceof ApiError && error.code === 'ANSWER_UNCONFIRMED');
    assert.equal(sends, 1);
    assert.equal(reads, 3);
});

test('a conversation deleted during generation cannot render the old POST response', async () => {
    await assert.rejects(settleChatRequest(attempt, {
        send: async () => message,
        readHistory: async () => { throw new ApiError(404, 'NOT_FOUND', 'Conversation deleted'); },
        isCurrent: () => true, onPhase: () => {}, wait: immediate,
    }), (error: unknown) => error instanceof ApiError && error.status === 404);
});

test('a successful POST missing from current history does not publish stale content', async () => {
    await assert.rejects(settleChatRequest(attempt, {
        send: async () => message, readHistory: async () => empty, isCurrent: () => true, onPhase: () => {}, wait: immediate,
    }), (error: unknown) => error instanceof ApiError && error.code === 'ANSWER_NO_LONGER_AVAILABLE');
});

test('navigation during an answer prevents its result from entering a different conversation', async () => {
    let current = true, reads = 0;
    const response = deferred<Message>();
    const result = settleChatRequest(attempt, { send: () => response.promise, readHistory: async () => { reads++; return saved; }, isCurrent: () => current, onPhase: () => {}, wait: immediate });
    current = false;
    response.resolve(message);
    assert.equal(await result, undefined);
    assert.equal(reads, 0);
});

test('background errors with cached data or an active request do not block chat', () => {
    const error = new Error('Poll failed');
    assert.equal(blockingQueryError(error, saved, false), undefined);
    assert.equal(blockingQueryError(error, undefined, true), undefined);
    assert.equal(blockingQueryError(error, undefined, false), error);
    assert.equal(blockingQueryError(error, null, false), undefined);
});

const doc = (status: string): DocumentItem => ({ id: status, name: status + '.pdf', status, activeVersionId: null, pendingVersionId: null, versionId: null, versionNumber: null, versionStatus: null, pageCount: null, byteSize: null, warnings: [], errorCode: null, createdAt: '', updatedAt: '' });
test('coverage is derived only from documents in the selected scope', () => {
    const ready = doc('ready'), partial = doc('partial'), failed = doc('failed');
    const all = scopeCoverage([ready, partial, failed]);
    assert.equal(all.searchable, 2);
    assert.deepEqual(all.partial, [partial]);
    assert.deepEqual(all.unavailable, [failed]);
    assert.deepEqual(scopeCoverage([ready]), { searchable: 1, partial: [], unavailable: [] });
});

test('loading and recovery labels do not claim the request failed', () => {
    assert.match(chatPhaseLabel('answering'), /Searching/);
    assert.match(chatPhaseLabel('confirming'), /Checking saved/);
    assert.match(chatPhaseLabel('recovering'), /Checking whether/);
});

test('non-JSON proxy errors retain their status and request reference', async t => {
    t.mock.method(globalThis, 'fetch', async () => new Response('<html>bad gateway</html>', { status: 502, headers: { 'X-Request-ID': 'ref-502' } }));
    await assert.rejects(request('/fixture'), (error: unknown) => error instanceof ApiError && error.status === 502 && error.code === 'REQUEST_FAILED' && error.requestId === 'ref-502');
});

test('a truncated successful JSON response can be recovered', async t => {
    t.mock.method(globalThis, 'fetch', async () => new Response('{', { status: 200 }));
    await assert.rejects(request('/fixture'), (error: unknown) => error instanceof ApiError && error.code === 'RESPONSE_INVALID');
});

test('the API coalesces concurrent submissions with the same authenticated request key', async () => {
    const store = new InFlightAnswers<Message>();
    const response = deferred<Message>();
    let runs = 0;
    const first = store.run('user/chat/request', attempt.question, () => { runs++; return response.promise; });
    const second = store.run('user/chat/request', attempt.question, () => { runs++; return response.promise; });
    assert.equal(first, second);
    await assert.rejects(store.run('user/chat/request', 'A different question', async () => message), (error: unknown) => error instanceof AppError && error.status === 409);
    response.resolve(message);
    assert.equal(await first, message);
    assert.equal(await second, message);
    assert.equal(runs, 1);
});

test('in-flight requests are released after failure, allowing an explicit retry', async () => {
    const store = new InFlightAnswers<Message>();
    await assert.rejects(store.run('request', attempt.question, async () => { throw new Error('Temporary failure'); }));
    assert.equal(await store.run('request', attempt.question, async () => message), message);
});

test('a real HTTP connection dropped after saving recovers history without resending', async () => {
    const { createServer } = await import('node:http');
    let persisted = false, posts = 0, reads = 0;
    const server = createServer((req, res) => {
        if (req.method === 'POST') {
            posts++;
            req.resume();
            req.on('end', () => { persisted = true; req.socket.destroy(); });
            return;
        }
        reads++;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(persisted ? saved : empty));
    });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            server.removeListener('error', reject);
            resolve();
        });
    });
    try {
        const address = server.address();
        assert.ok(address && typeof address !== 'string');
        const url = `http://127.0.0.1:${address.port}/messages`;
        const result = await settleChatRequest(attempt, {
            send: () => request<Message>(url, { method: 'POST', body: JSON.stringify(attempt), signal: AbortSignal.timeout(5000) }),
            readHistory: () => request<Chat>(url, { signal: AbortSignal.timeout(5000) }),
            isCurrent: () => true, onPhase: () => {}, maxChecks: 2, wait: immediate,
        });
        assert.deepEqual(result, saved);
        assert.equal(posts, 1);
        assert.equal(reads, 1);
    } finally {
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
    }
});

test('navigation preserves the pending question and commits once to the originating chat',async()=>{
    const requests=new ConversationRequests(),response=deferred<Message>();
    let selected=empty.id,sends=0;
    const token=requests.start(empty.id,attempt)!;const cache=new Map<string,Chat>();
    const work=settleChatRequest(attempt,{send:()=>{sends++;return response.promise;},readHistory:async()=>saved,isCurrent:()=>requests.current(token),onPhase:p=>requests.phase(token,p),wait:immediate});
    selected='chat-two';assert.equal(requests.snapshot().entries.get(selected),undefined);
    assert.equal(requests.snapshot().entries.get(empty.id)?.attempt.question,attempt.question);
    assert.equal(token.controller.signal.aborted,false);
    assert.equal(requests.start(selected,{...attempt,conversationId:selected}),null);
    selected=empty.id;assert.equal(requests.snapshot().entries.get(selected)?.busy,true);
    selected='chat-two';response.resolve(message);
    const result=await work;assert.ok(result);cache.set(token.key,result);requests.complete(token);requests.release(token);
    assert.equal(cache.get(selected),undefined);assert.equal(cache.get(empty.id),saved);assert.equal(sends,1);
    assert.equal(requests.snapshot().busy,false);assert.equal(requests.snapshot().entries.size,0);
});
test('creating a chat binds a pending draft to its server conversation without contaminating another draft',()=>{
    const requests=new ConversationRequests();const token=requests.start('draft:1',{question:attempt.question,requestId:attempt.requestId})!;
    requests.discardInactiveDraft('draft:1');assert.equal(requests.bind(token,empty.id),true);
    assert.equal(requests.snapshot().entries.get('draft:1'),undefined);assert.equal(requests.snapshot().entries.get('draft:2'),undefined);
    assert.equal(requests.snapshot().entries.get(empty.id)?.attempt.conversationId,empty.id);
    requests.fail(token,{message:'Retry later',retry:true,reference:'ref'});requests.release(token);
    assert.equal(requests.snapshot().entries.get(empty.id)?.issue?.reference,'ref');
    assert.equal(requests.reconcile(empty.id,{...saved,id:'chat-two'}),false);assert.equal(requests.reconcile(empty.id,saved),true);
});
test('only origin deletion or lifecycle invalidation cancels a request, and stale releases cannot affect a new request',()=>{
    const requests=new ConversationRequests();const token=requests.start(empty.id,attempt)!;
    requests.cancel('other');assert.equal(requests.current(token),true);
    requests.cancel(empty.id);assert.equal(token.controller.signal.aborted,true);assert.equal(requests.snapshot().entries.size,0);
    assert.equal(requests.start('other',{...attempt,conversationId:'other'}),null);
    requests.release(token);const next=requests.start('other',{...attempt,requestId:'next',conversationId:'other'})!;
    requests.release(token);assert.equal(requests.current(next),true);
    requests.cancelAll();assert.equal(requests.current(next),false);assert.equal(requests.snapshot().entries.size,0);
    requests.release(next);assert.equal(requests.snapshot().busy,false);
});
test('failed attempts remain retryable after another chat completes',()=>{
    const requests=new ConversationRequests();const first=requests.start(empty.id,attempt)!;
    requests.fail(first,{message:'Connection interrupted',retry:true});requests.release(first);
    const second=requests.start('other',{...attempt,requestId:'second',conversationId:'other'})!;
    requests.complete(second);requests.release(second);
    assert.equal(requests.snapshot().entries.get(empty.id)?.attempt.requestId,attempt.requestId);
    const retry=requests.start(empty.id,requests.snapshot().entries.get(empty.id)!.attempt)!;
    assert.equal(retry.attempt.requestId,attempt.requestId);requests.cancelAll();requests.release(retry);
});
