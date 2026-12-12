import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CloudflareAI } from '../packages/providers/cloudflare.ts';
import { aiModels } from '../packages/providers/ai-models.ts';
import { providerError, normalizeProviderError } from '../packages/providers/provider-errors.ts';
import { AppError } from '../packages/core/errors.ts';
const accountId = 'a'.repeat(32);
const token = 'synthetic-token';
const dimensions = aiModels.cloudflare.dimensions;
const vector = (n: number) => Array.from({ length: dimensions }, () => n);
function adapter(fetcher: typeof fetch) { return new CloudflareAI({ accountId, token, timeoutMs: 1000, fetcher }); }
function response(data: unknown, status = 200): typeof fetch { return async () => Response.json(data, { status }); }
test('Cloudflare uses separate model identity and dimensions', () => {
    assert.equal(dimensions, 1024); assert.equal(aiModels.openai.dimensions, 1536); assert.notEqual(aiModels.openai.embedding, aiModels.cloudflare.embedding);
});
test('embedding request uses documented endpoint and preserves input order', async () => {
    const ai = adapter(async (url, init) => {
        assert.equal(url, `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1/embeddings`);
        assert.deepEqual(JSON.parse(String(init?.body)), { model: aiModels.cloudflare.embedding, input: ['one', 'two'] });
        assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${token}`);
        assert.equal(init?.redirect, 'error');
        return Response.json({ data: [{ index: 1, embedding: vector(2) }, { index: 0, embedding: vector(1) }] });
    });
    assert.deepEqual(await ai.embed(['one', 'two']), [vector(1), vector(2)]);
});
test('wrong dimensions, zero vectors, and duplicate indices fail closed', async () => {
    for (const data of [[{ index: 0, embedding: [1] }], [{ index: 0, embedding: vector(0) }], [{ index: 2, embedding: vector(1) }]])
        await assert.rejects(adapter(response({ data })).embed(['one']), { code: 'AI_INVALID_RESPONSE' });
    await assert.rejects(adapter(response({ data: [{ index: 0, embedding: vector(1) }, { index: 0, embedding: vector(2) }] })).embed(['a','b']), { code: 'AI_INVALID_RESPONSE' });
});
test('native JSON mode requests a schema and accepts a structured response', async () => {
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] };
    const ai = adapter(async (url, init) => {
        assert.equal(url, `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${aiModels.cloudflare.generation}`);
        const body = JSON.parse(String(init?.body));
        assert.deepEqual(body.response_format, { type: 'json_schema', json_schema: schema });
        assert.equal(body.max_tokens, 100); assert.equal(body.stream, false);
        return Response.json({ success: true, result: { response: { ok: true } } });
    });
    assert.deepEqual(await ai.structured(schema, 'system', 'question', 100), { ok: true });
    assert.deepEqual(await adapter(response({ success: true, result: { response: '{"ok":true}' } })).structured(schema, 's','q',100), { ok: true });
});
test('invalid JSON, absent generation result, or success=false fails closed', async () => {
    for (const data of [{ result: { response: 'not JSON' } }, { result: {} }])
        await assert.rejects(adapter(response(data)).structured({},'s','q',100), { code: 'AI_INVALID_RESPONSE' });
    await assert.rejects(adapter(response({ success: false, errors: [{code: 3036}] })).embed(['one']), { code: 'AI_QUOTA_EXHAUSTED' });
});
test('daily free quota and credential errors are not retried; capacity is retryable', async () => {
    for (const [status, code, expected, retryable] of [[429,3036,'AI_QUOTA_EXHAUSTED',false],[401,10000,'AI_AUTHORIZATION_FAILED',false],[403,5035,'AI_AUTHORIZATION_FAILED',false],[429,3040,'AI_RATE_LIMITED',true],[400,5007,'AI_MODEL_UNAVAILABLE',false]] as const) {
        await assert.rejects(adapter(response({ success: false, errors: [{code, message: 'private source text'}] }, status)).embed(['one']), (e: unknown) => e instanceof AppError && e.code === expected && e.retryable === retryable && !e.message.includes('private source text'));
    }
});
test('legacy OpenAI quota error is classified without leaking provider body', () => {
    const error = normalizeProviderError({ statusCode: 429, responseBody: JSON.stringify({ error: {code: 'credit_balance_exhausted',type: 'insufficient_quota',message:'private'} }) });
    assert.equal(error.code, 'AI_QUOTA_EXHAUSTED'); assert.equal(error.retryable, false); assert.ok(!error.message.includes('private'));
    assert.equal(providerError(429,['rate_limit_exceeded']).retryable,true);
});
test('network failures are retryable and cancelled requests propagate cancellation', async () => {
    const ai = adapter(async () => { throw new TypeError('network error includes sensitive data'); });
    await assert.rejects(ai.embed(['one']), (e: unknown) => e instanceof AppError && e.retryable && !e.message.includes('sensitive'));
    const controller = new AbortController(); controller.abort();
    await assert.rejects(ai.embed(['one'],controller.signal), { name: 'AbortError' });
});
