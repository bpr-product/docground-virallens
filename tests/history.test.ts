import assert from 'node:assert/strict';
import { test } from 'node:test';
import { currentHistory, invalidatedAnswer, invalidateHistory, invalidateHistorySql } from '../packages/rag/history.ts';
import type { Tx } from '../packages/database/db.ts';
import { savedMessage } from '../apps/web/lib/chat-request.ts';
import type { Chat, Message } from '../apps/web/lib/api.ts';

const answered = { status: 'answered', claims: [{ text: 'Old value', citationIds: ['old-citation'] }], citations: [], explanation: '' };

test('replacement markers contain no old claims, citations or metadata', () => {
    const a = invalidatedAnswer('replaced');
    assert.equal(a.status, 'invalidated');
    assert.equal(a.invalidationReason, 'replaced');
    assert.deepEqual(a.claims, []);
    assert.deepEqual(a.citations, []);
    assert.equal(a.metadataSources, undefined);
    assert.match(a.explanation, /Ask again/);
});
test('deletion markers do not retain source names, values or references', () => {
    const a = invalidatedAnswer('deleted');
    assert.equal(a.invalidationReason, 'deleted');
    assert.deepEqual(a.claims, []);
    assert.deepEqual(a.citations, []);
    assert.equal(a.metadataSources, undefined);
    assert.match(a.explanation, /question and answer were removed/);
});
test('history is cut at the most recent invalidation boundary, not merely filtered', () => {
    const turns = [
        { question: 'Old source question', answer: answered },
        { question: 'Old follow-up', answer: invalidatedAnswer('replaced') },
        { question: 'Intermediate question', answer: answered },
        { question: '[Question removed]', answer: invalidatedAnswer('deleted') },
        { question: 'Current source question', answer: answered },
    ];
    assert.deepEqual(currentHistory(turns), [turns[4]]);
    assert.deepEqual(currentHistory(turns.slice(0, 4)), []);
    assert.deepEqual(currentHistory(turns.slice(0, 1)), turns.slice(0, 1));
    assert.deepEqual(currentHistory([]), []);
});
test('history invalidation is one parameterized workspace-scoped operation', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const tx = { query: async (sql: string, params: unknown[]) => {
        calls.push({ sql, params });
        return { rows: [{ messages: 3, conversations: 2, removed_dependencies: 0 }] };
    } } as unknown as Tx;
    const result = await invalidateHistory(tx, 'workspace-id', 'document-id', 'replaced');
    assert.equal(result?.messages, 3);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.sql, invalidateHistorySql);
    assert.deepEqual(calls[0]?.params.slice(0, 3), ['workspace-id', 'document-id', 'replaced']);
    assert.deepEqual(JSON.parse(String(calls[0]?.params[3])), invalidatedAnswer('replaced'));
    assert.doesNotMatch(invalidateHistorySql, /DELETE FROM docground\.conversations/i);
    assert.match(invalidateHistorySql, /m\.workspace_id=\$1::uuid/);
    assert.match(invalidateHistorySql, /\(m\.created_at,m\.id\)>=\(b\.created_at,b\.id\)/);
});
test('deletion passes a scrub marker and removes only the deleted document from an explicit scope', async () => {
    let params: unknown[] = [];
    const tx = { query: async (_sql: string, args: unknown[]) => { params = args; return { rows: [{ messages: 2, conversations: 1, removed_dependencies: 3 }] }; } } as unknown as Tx;
    await invalidateHistory(tx, 'workspace-id', 'document-id', 'deleted');
    assert.equal(params[2], 'deleted');
    assert.deepEqual(JSON.parse(String(params[3])), invalidatedAnswer('deleted'));
    assert.match(invalidateHistorySql, /array_remove\(c\.document_ids,\$2::uuid\)/);
    assert.match(invalidateHistorySql, /THEN '\[Question removed\]'/);
    assert.match(invalidateHistorySql, /DELETE FROM docground\.message_dependencies/);
});
test('recovery recognizes a redacted request only by its own immutable request ID', () => {
    const marker: Message = { id: 'message', requestId: 'request', question: '[Question removed]', answer: invalidatedAnswer('deleted'), knowledgeRevision: '1', createdAt: '2026-12-11T00:00:00Z' };
    const chat: Chat = { id: 'chat', title: 'Conversation (source removed)', documentIds: [], createdAt: marker.createdAt, updatedAt: marker.createdAt, messages: [marker] };
    assert.equal(savedMessage(chat, { conversationId: 'chat', requestId: 'request', question: 'Original question' }), marker);
    assert.equal(savedMessage(chat, { conversationId: 'chat', requestId: 'different', question: 'Original question' }), undefined);
    assert.equal(savedMessage(chat, { conversationId: 'other', requestId: 'request', question: 'Original question' }), undefined);
});
