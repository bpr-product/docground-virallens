import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerFromEvidence, greeting, isGreeting, isOverviewQuestion } from '../packages/rag/answering.ts';
import { prioritizeHits, selectEvidence, identifierPatterns, prioritizeExact, needsQuestionContext } from '../packages/rag/evidence.ts';
import type { AnswerDraft } from '../packages/core/contracts.ts';
import type { Evidence } from '../packages/rag/evidence.ts';

// Synthetic fixtures, not the user's HUSH documents.
const evidence: Evidence[] = [
    { id: 'E1', chunkId: 'c1', documentId: 'd1', versionId: 'v1', documentName: 'Architecture.pdf', pageNumber: 1, content: 'The API writes events to SQLite.', kind: 'text' },
    { id: 'E2', chunkId: 'c2', documentId: 'd1', versionId: 'v1', documentName: 'Architecture.pdf', pageNumber: 3, content: 'A worker reads persisted events and builds a search index.', kind: 'text' },
];
const supported: AnswerDraft = { status: 'answered', claims: [
    { text: 'The API persists events in SQLite.', supports: [{ evidenceId: 'E1', quote: 'The API writes events to SQLite.' }] },
    { text: 'A worker indexes persisted events.', supports: [{ evidenceId: 'E2', quote: 'A worker reads persisted events and builds a search index.' }] },
], explanation: '' };
const unsupported = { ...supported, claims: [...supported.claims, { text: 'The worker uses Redis.', supports: [{ evidenceId: 'E2', quote: 'A worker reads persisted events' }] }] };
const abstained: AnswerDraft = { status: 'insufficient_evidence', claims: [], explanation: '' };

test('only exact greetings get a fixed non-factual response', () => {
    assert.equal(isGreeting('Hi!'), true);
    assert.equal(isGreeting('Hi, what is the architecture?'), false);
    assert.equal(greeting().status, 'guidance');
    assert.deepEqual(greeting().citations, []);
});
test('overview requests include summaries and architecture questions', () => {
    assert.equal(isOverviewQuestion('what is the assignment about'), true);
    assert.equal(isOverviewQuestion('give me the archtecture design of hush'), true);
    assert.equal(isOverviewQuestion('what database is used?'), false);
});
test('overview combines independently supported facts with source citations', async () => {
    const result = await answerFromEvidence('Explain the architecture', evidence, { draft: async () => supported, verify: async () => true });
    assert.equal(result.stage, 'verified');
    assert.equal(result.answer.claims.length, 2);
    assert.deepEqual(result.answer.citations.map(c => c.pageNumber), [1, 3]);
    assert.match(result.answer.explanation, /limited/);
});
test('unsupported multi-claim draft gets one repair and fresh verification', async () => {
    let verifications = 0;
    const result = await answerFromEvidence('Explain the architecture', evidence, {
        draft: async (_q, _e, reason) => { if (reason) assert.equal(reason, 'unsupported_claims'); return reason ? supported : unsupported; },
        verify: async () => ++verifications === 2,
    });
    assert.equal(result.stage, 'verified_after_repair');
    assert.equal(verifications, 2);
    assert.equal(result.answer.claims.length, 2);
    assert.ok(!result.answer.claims.some(c => c.text.includes('Redis')));
});
test('invalid quote is never sent to semantic verifier', async () => {
    let verifies = 0;
    const invalid = { ...supported, claims: [{ text: 'Redis', supports: [{ evidenceId: 'E1', quote: 'Redis stores events' }] }] };
    const result = await answerFromEvidence('Explain the architecture', evidence, { draft: async () => invalid, verify: async () => { verifies++; return true; } });
    assert.equal(verifies, 0);
    assert.equal(result.attempts, 2);
    assert.equal(result.answer.status, 'insufficient_evidence');
    assert.equal(result.answer.citations.length, 0);
});
test('failed verification on both attempts never exposes facts', async () => {
    const result = await answerFromEvidence('Explain the architecture', evidence, { draft: async () => unsupported, verify: async () => false });
    assert.equal(result.stage, 'unsupported_claims');
    assert.equal(result.answer.claims.length, 0);
});
test('broad abstention can be retried once; narrow missing fact is not retried', async () => {
    let calls = 0;
    const provider = { draft: async () => { calls++; return abstained; }, verify: async () => false };
    await answerFromEvidence('Explain the architecture', evidence, provider);
    assert.equal(calls, 2);
    await answerFromEvidence('What is the CEO salary?', evidence, provider);
    assert.equal(calls, 3);
});
test('no retrieved evidence makes no provider calls', async () => {
    const result = await answerFromEvidence('Explain the architecture', [], { draft: async () => { throw Error('unexpected call'); }, verify: async () => false });
    assert.equal(result.stage, 'no_retrieved_chunks');
    assert.equal(result.attempts, 0);
});
test('repair may not silently turn a conflicting answer into an ordinary answer', async () => {
    let verifies = 0;
    const result = await answerFromEvidence('What is the database?', evidence, { draft: async (_q, _e, reason) => reason ? supported : { ...supported, status: 'conflicting_evidence' }, verify: async () => ++verifies > 1 });
    assert.equal(verifies, 1);
    assert.equal(result.answer.status, 'insufficient_evidence');
    assert.equal(result.answer.claims.length, 0);
});
test('strong direct hits precede adjacent chunks under a limited evidence budget', () => {
    const a = { ...evidence[0]!, id: 'a', ordinal: 1 };
    const b = { ...evidence[1]!, id: 'b', ordinal: 9 };
    const neighbor = { ...a, id: 'adjacent', ordinal: 2, content: 'Neighbor ' + 'x'.repeat(1000) };
    const ordered = prioritizeHits([a, b], [neighbor, a, b]);
    assert.deepEqual(ordered.map(x => x.id), ['a', 'b', 'adjacent']);
    assert.equal(selectEvidence(ordered, 650).length, 2);
});


test('compound SKU matching preserves the complete identifier and prioritizes exact rows', () => {
    assert.deepEqual(identifierPatterns('Cost of ten RF-240 sheets before GST?'), ['\\mRF-240\\M']);
    assert.deepEqual(identifierPatterns('What is the architecture?'), []);
    const exact = { id: 'rf240' }, wrong = { id: 'rf210' };
    assert.deepEqual(prioritizeExact([exact], [wrong, exact]).map(x => x.id), ['rf240', 'rf210']);
});
test('only questions that may depend on prior context are sent for rewriting', () => {
    assert.equal(needsQuestionContext('What is the price of RF-240?'), false);
    assert.equal(needsQuestionContext('Explain the complete system architecture.'), false);
    assert.equal(needsQuestionContext('How much does it cost?'), true);
});

 test('deterministic arithmetic guard repairs incorrect explicit multiplication before semantic review',async()=>{
    const wrong={...supported,claims:[{...supported.claims[0]!,text:'10 × 1,450 = 14,000'}]};
    const right={...supported,claims:[{...supported.claims[0]!,text:'10 × 1,450 = 14,500'}]};
    let verifications=0;
    const result=await answerFromEvidence('Calculate the total cost',evidence,{draft:async(_q,_e,reason)=>reason?right:wrong,verify:async()=>{verifications++;return true;}});
    assert.equal(result.stage,'verified_after_repair');assert.equal(verifications,1);assert.match(result.answer.claims[0]!.text,/14,500/);
});
