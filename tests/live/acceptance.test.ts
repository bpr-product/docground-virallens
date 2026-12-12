import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
const base = process.env.APP_URL ?? 'http://localhost:3000';
const live = process.env.RUN_LIVE_TESTS === '1';
function agent() { let cookie = ''; return async (path: string, options: RequestInit = {}) => { const headers = new Headers(options.headers); headers.set('Origin', base); if (cookie)
    headers.set('Cookie', cookie); if (options.body && !(options.body instanceof FormData))
    headers.set('Content-Type', 'application/json'); const response = await fetch(base + path, { ...options, headers, redirect: 'manual' }); const set = response.headers.getSetCookie(); if (set.length)
    cookie = set.map(c => c.split(';')[0]).join('; '); return response; }; }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function ready(a: ReturnType<typeof agent>, id: string) { for (let i = 0; i < 180; i++) {
    const r = await a(`/api/v1/documents/${id}`);
    assert.equal(r.status, 200);
    const d = await r.json() as {
        status: string;
        errorCode?: string;
    };
    if (['ready', 'partial'].includes(d.status))
        return;
    if (d.status === 'failed')
        throw new Error(`Ingestion failed: ${d.errorCode}`);
    await sleep(2000);
} throw new Error('Ingestion did not finish in test window'); }
async function upload(a: ReturnType<typeof agent>, name: string, path = '/api/v1/documents') { const bytes = await readFile(new URL(`../fixtures/${name}`, import.meta.url)); const form = new FormData(); form.set('file', new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), name); const r = await a(path, { method: 'POST', headers: { 'Idempotency-Key': randomUUID() }, body: form }); assert.equal(r.status, 202, await r.clone().text()); return await r.json() as {
    documentId: string;
    versionId: string;
}; }
async function newChat(a: ReturnType<typeof agent>, documentIds: string[] | null = null) { const r = await a('/api/v1/conversations', { method: 'POST', body: JSON.stringify({ documentIds }) }); assert.equal(r.status, 201); return (await r.json() as {
    id: string;
}).id; }
async function ask(a: ReturnType<typeof agent>, id: string, question: string) { const r = await a(`/api/v1/conversations/${id}/messages`, { method: 'POST', body: JSON.stringify({ question, requestId: randomUUID() }) }); assert.equal(r.status, 200, await r.clone().text()); return await r.json() as {
    id: string;
    answer: {
        status: string;
        claims: {
            text: string;
        }[];
        citations: {
            id: string;
            pageNumber: number;
            versionId: string;
        }[];
    };
}; }
// Run only against an isolated development deployment; creates synthetic accounts and uses paid AI calls.
test('real signup, document retrieval, isolation, replacement, deletion', { skip: !live, timeout: 1200000 }, async () => {
    const a = agent(), b = agent();
    const suffix = randomUUID();
    for (const [i, client] of [a, b].entries()) {
        const r = await client('/api/auth/sign-up/email', { method: 'POST', body: JSON.stringify({ name: 'Fixture ' + i, email: `fixture-${i}-${suffix}@example.com`, password: randomUUID() + '-Strong!' }) });
        assert.ok(r.ok, await r.clone().text());
    }
    assert.equal((await agent()('/api/v1/documents')).status, 401);
    const first = await upload(a, 'policy-v1.pdf');
    try {
        await ready(a, first.documentId);
        assert.equal((await b(`/api/v1/documents/${first.documentId}`)).status, 404);
        assert.equal((await b(`/api/v1/documents/${first.documentId}/file`)).status, 404);
        assert.equal((await b(`/api/v1/documents/${first.documentId}`, { method: 'DELETE' })).status, 404);
        const unaffectedChat = await newChat(a);
        await ask(a, unaffectedChat, 'Hi');
        const chat = await newChat(a, [first.documentId]);
        const count = await ask(a, chat, 'How many documents do I have?');
        assert.equal(count.answer.status, 'metadata');
        assert.match(count.answer.claims[0]!.text, /1 uploaded document/);
        const bChat = await newChat(b);
        const emptyCount = await ask(b, bChat, 'How many documents do I have?');
        assert.equal(emptyCount.answer.status, 'metadata');
        assert.match(emptyCount.answer.claims[0]!.text, /0 uploaded documents/);
        const answer = await ask(a, chat, 'How many days of paid annual leave do full-time employees receive?');
        assert.equal(answer.answer.status, 'answered');
        assert.match(answer.answer.claims.map(c => c.text).join(' '), /20/);
        assert.ok(answer.answer.citations.length);
        assert.equal(answer.answer.citations[0]?.pageNumber, 1);
        assert.equal((await b(`/api/v1/conversations/${chat}/messages`)).status, 404);
        const cite = answer.answer.citations[0]!;
        assert.equal((await b(`/api/v1/messages/${answer.id}/citations/${cite.id}`)).status, 404);
        const uploaded = await ask(a, chat, 'When did I upload that?');
        assert.equal(uploaded.answer.status, 'metadata');
        assert.match(uploaded.answer.claims[0]!.text, /policy-v1\.pdf/);
        assert.equal(uploaded.answer.citations.length, 0);
        const missing = await ask(a, chat, 'What is the monthly salary of the CEO?');
        assert.equal(missing.answer.status, 'insufficient_evidence');
        const updated = await upload(a, 'policy-v2.pdf', `/api/v1/documents/${first.documentId}/versions`);
        await ready(a, first.documentId);
        const preserved = await a(`/api/v1/conversations/${chat}/messages`);
        assert.equal(preserved.status, 200);
        const historical = await preserved.json() as { id: string; messages: { question: string; answer: { status: string; invalidationReason?: string; claims: unknown[]; citations: unknown[]; metadataSources?: unknown[] } }[] };
        assert.equal(historical.id, chat);
        assert.ok(historical.messages.length >= 4);
        assert.ok(historical.messages.every(m => m.answer.status === 'invalidated' && m.answer.invalidationReason === 'replaced' && !m.answer.claims.length && !m.answer.citations.length && !m.answer.metadataSources));
        assert.ok(historical.messages.some(m => m.question.includes('paid annual leave')));
        assert.equal((await a(`/api/v1/messages/${answer.id}/citations/${cite.id}`)).status, 404);
        const safeHistory = await a(`/api/v1/conversations/${unaffectedChat}/messages`);
        assert.equal(safeHistory.status, 200);
        assert.equal((await safeHistory.json() as {messages: {answer: {status: string}}[]}).messages[0]?.answer.status, 'guidance');
        assert.equal((await a(`/api/v1/documents/${first.documentId}/file?versionId=${first.versionId}`)).status, 404);
        const nextChat = chat;
        const fresh = await ask(a, nextChat, 'How many days of paid annual leave do full-time employees receive?');
        assert.equal(fresh.answer.status, 'answered');
        assert.match(fresh.answer.claims.map(c => c.text).join(' '), /24/);
        assert.ok(fresh.answer.citations.every(c => c.versionId === updated.versionId));
        assert.equal((await a(`/api/v1/documents/${first.documentId}`, { method: 'DELETE' })).status, 202);
        assert.equal((await a(`/api/v1/documents/${first.documentId}/file`)).status, 404);
        const scrubbed = await a(`/api/v1/conversations/${nextChat}/messages`);
        assert.equal(scrubbed.status, 200);
        const redacted = await scrubbed.json() as {title: string; documentIds: string[]; messages: { question: string; answer: { status: string; invalidationReason?: string; claims: unknown[]; citations: unknown[]; metadataSources?: unknown[] } }[]};
        assert.deepEqual(redacted.documentIds, []);
        assert.equal(redacted.title, 'Conversation (source removed)');
        assert.ok(redacted.messages.every(m => m.question === '[Question removed]' && m.answer.status === 'invalidated' && m.answer.invalidationReason === 'deleted' && !m.answer.claims.length && !m.answer.citations.length && !m.answer.metadataSources));
        assert.equal((await a(`/api/v1/messages/${fresh.id}/citations/${fresh.answer.citations[0]!.id}`)).status, 404);
        assert.equal((await a(`/api/v1/conversations/${unaffectedChat}/messages`)).status, 200);
        for (let i = 0; i < 120; i++) {
            const r = await a(`/api/v1/documents/${first.documentId}`);
            if (r.status === 404)
                return;
            await sleep(1000);
        }
        assert.fail('Deletion did not complete');
    }
    finally {
        await a(`/api/v1/documents/${first.documentId}`, { method: 'DELETE' }).catch(() => { });
    }
});
