import assert from 'node:assert/strict';
import { test } from 'node:test';
import { supabaseStorage } from '../packages/providers/supabase-storage.ts';
const base = { url: 'https://example.supabase.co', secret: 'sb_secret_fake_for_unit_test', bucket: 'documents', maxBytes: 64 };
const key = 'workspace/document/version/original.pdf';
const original = Buffer.from('%PDF-1.4\nSynthetic file');
function adapter(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
    return supabaseStorage({ ...base, fetcher: async (input, init) => handler(String(input), init ?? {}) });
}
test('private storage validates bucket and rejects public bucket', async () => {
    await adapter((url, init) => { assert.match(url, /\/storage\/v1\/bucket\/documents$/); assert.equal(new Headers(init.headers).get('apikey'), base.secret); assert.equal(init.redirect, 'error'); return Response.json({ public: false, file_size_limit: 64 }); }).init();
    await assert.rejects(adapter(() => Response.json({ public: true })).init(), /private/);
    await assert.rejects(adapter(() => Response.json({ public: false, file_size_limit: 63 })).init(), /smaller/);
});
test('storage rejects non-HTTPS, unexpected domains, publishable keys and traversal', async () => {
    assert.throws(() => supabaseStorage({ ...base, url: 'http://example.supabase.co' }));
    assert.throws(() => supabaseStorage({ ...base, url: 'https://example.supabase.co.evil.test' }));
    assert.throws(() => supabaseStorage({ ...base, secret: 'sb_publishable_fake' }));
    const storage = adapter(() => { throw new Error('must not reach network'); });
    await assert.rejects(storage.put('workspace/../other.pdf', original), /Invalid storage/);
    await assert.rejects(storage.put(key, Buffer.alloc(65)), /upload policy/);
});
test('new storage versions upload without overwrite; credentials are server-only request headers', async () => {
    await adapter((url, init) => {
        assert.equal(url, `${base.url}/storage/v1/object/documents/${key}`);
        const headers = new Headers(init.headers);
        assert.equal(init.method, 'POST'); assert.equal(headers.get('x-upsert'), 'false');
        assert.equal(headers.get('content-type'), 'application/pdf'); assert.equal(headers.get('authorization'), null);
        assert.deepEqual(Buffer.from(init.body as Uint8Array), original);
        return Response.json({ Key: key });
    }).put(key, original);
});
test('private storage returns full data, with no public URLs or signed credentials', async () => {
    const storage = adapter((url, init) => {
        assert.equal(url, `${base.url}/storage/v1/object/authenticated/documents/${key}`);
        assert.equal(new Headers(init.headers).get('range'), null);
        return new Response(new Uint8Array(original), { headers: { 'content-length': String(original.length) } });
    });
    assert.deepEqual(await storage.read(key), original);
});
test('storage accepts and validates exact partial responses', async () => {
    const storage = adapter((_url, init) => {
        assert.equal(new Headers(init.headers).get('range'), 'bytes=1-4');
        return new Response(new Uint8Array(original.subarray(1, 5)), { status: 206, headers: { 'content-range': `bytes 1-4/${original.length}` } });
    });
    const { readableStreamBody } = await storage.open(key, 1, 4);
    const chunks: Buffer[] = []; for await (const chunk of readableStreamBody) chunks.push(Buffer.from(chunk));
    assert.deepEqual(Buffer.concat(chunks), original.subarray(1, 5));
    await assert.rejects(adapter(() => new Response('bad', { status: 206, headers: { 'content-range': 'bytes 2-5/30' } })).open(key, 1, 4));
});
test('storage streams the requested range if remote gateway ignores Range', async () => {
    const storage = adapter(() => new Response(new Uint8Array(original)));
    const { readableStreamBody } = await storage.open(key, 4, 6);
    const chunks: Buffer[] = []; for await (const chunk of readableStreamBody) chunks.push(Buffer.from(chunk));
    assert.deepEqual(Buffer.concat(chunks), original.subarray(4, 10));
});
test('storage bounds download size and rejects truncated requested ranges', async () => {
    await assert.rejects(adapter(() => new Response(new Uint8Array(65))).read(key));
    const { readableStreamBody } = await adapter(() => new Response('short')).open(key, 2, 10);
    await assert.rejects(async () => { for await (const _ of readableStreamBody) {} });
});
test('purge deletes only the exact object key; absent key is an idempotent success', async () => {
    await adapter((url, init) => { assert.equal(url, `${base.url}/storage/v1/object/documents`); assert.equal(init.method, 'DELETE'); assert.deepEqual(JSON.parse(String(init.body)), { prefixes: [key] }); return Response.json([]); }).remove(key);
});
test('provider failure does not disclose credentials or response content', async () => {
    await assert.rejects(adapter(() => new Response(base.secret, { status: 403 })).read(key), (e: unknown) => e instanceof Error && (e as Error & { code?: string }).code === 'STORAGE_AUTHORIZATION_FAILED' && !e.message.includes(base.secret));
});

test('missing object is distinguished from invalid storage configuration during cutover', async () => {
    for (const [status, body] of [[404, {code:'NoSuchKey'}], [400, {code:'NoSuchKey'}], [400, {error:'not_found'}]] as const) {
        await assert.rejects(adapter(() => Response.json(body, {status})).read(key), (e: unknown) => e instanceof Error && (e as Error & {code?: string}).code === 'STORAGE_NOT_FOUND');
    }
    await assert.rejects(adapter(() => Response.json({code:'InvalidRequest'}, {status:400})).read(key), (e: unknown) => e instanceof Error && (e as Error & {code?: string}).code === 'STORAGE_UNAVAILABLE');
});
