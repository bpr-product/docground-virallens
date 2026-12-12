import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError, readSession } from '../apps/web/lib/api.ts';

const session = {
    user: { id: 'fixture', name: 'Fixture', email: 'fixture@example.com' },
    workspace: { id: 'workspace', revision: '1' },
    layoutEnabled: false,
    limits: { uploadBytes: 1024, maxPages: 10, maxDocuments: 2 },
};

test('a signed-out 401 resolves to a stable null session', async t => {
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 'AUTH_REQUIRED' }, { status: 401 }));
    assert.equal(await readSession(), null);
    assert.equal(await readSession(), null);
    assert.equal(fetch.mock.callCount(), 2);
});

test('an authenticated session uses same-origin cookies and no-store', async t => {
    const signal = new AbortController().signal;
    t.mock.method(globalThis, 'fetch', async (url: unknown, options?: RequestInit) => {
        assert.equal(url, '/api/v1/me');
        assert.equal(options?.credentials, 'same-origin');
        assert.equal(options?.cache, 'no-store');
        assert.equal(options?.signal, signal);
        return Response.json(session);
    });
    assert.deepEqual(await readSession(signal), session);
});

test('service failures are not misclassified as signed-out sessions', async t => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 'INTERNAL_ERROR', detail: 'Try again.' }, { status: 500 }));
    await assert.rejects(readSession(), (error: unknown) => error instanceof ApiError && error.status === 500);
});

test('network failures are propagated instead of hiding them as sign-out', async t => {
    t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('Network unavailable'); });
    await assert.rejects(readSession(), /Network unavailable/);
});
