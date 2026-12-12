import { Readable } from 'node:stream';
import { AppError } from '../core/errors.ts';

interface Options { url: string; secret: string; bucket: string; maxBytes: number; fetcher?: typeof fetch }
const failure = (status?: number) => new AppError(status === 404 ? 404 : 503, status === 401 || status === 403 ? 'STORAGE_AUTHORIZATION_FAILED' : status === 404 ? 'STORAGE_NOT_FOUND' : 'STORAGE_UNAVAILABLE', 'Private file storage could not complete the request.', status !== 401 && status !== 403 && status !== 404);
function pathKey(key: string) {
    // All keys originate from the authenticated workspace/version lifecycle, never from a URL supplied by a user.
    if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(key) || key.split('/').some(p => p === '.' || p === '..')) throw new Error('Invalid storage object key');
    return key.split('/').map(encodeURIComponent).join('/');
}
export function supabaseStorage(options: Options) {
    const base = new URL(options.url);
    if (base.protocol !== 'https:' || !/^[a-z0-9-]+\.supabase\.co$/.test(base.hostname) || base.username || base.password || base.port || base.pathname !== '/' || base.search || base.hash) throw new Error('SUPABASE_URL must be the HTTPS project URL.');
    if (!/^sb_secret_[\w-]+$/.test(options.secret) || !/^[a-zA-Z0-9_-]+$/.test(options.bucket)) throw new Error('Use a Supabase server secret key and valid private bucket.');
    const fetcher = options.fetcher ?? fetch;
    const bucket = encodeURIComponent(options.bucket);
    const api = `${base.origin}/storage/v1`;
    async function request(path: string, init: RequestInit = {}, timeout = 120000) {
        try {
            return await fetcher(`${api}${path}`, { ...init, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout), headers: { apikey: options.secret, 'Accept-Encoding': 'identity', ...init.headers } });
        } catch { throw failure(); }
    }
    async function check(response: Response) {
        if (!response.ok) { await response.body?.cancel().catch(() => {}); throw failure(response.status); }
    }
    async function open(key: string, offset = 0, count?: number) {
        if (!Number.isSafeInteger(offset) || offset < 0 || offset >= options.maxBytes || (count !== undefined && (!Number.isSafeInteger(count) || count < 1 || offset + count > options.maxBytes))) throw new Error('Invalid storage range');
        const range = offset > 0 || count !== undefined;
        const response = await request(`/object/authenticated/${bucket}/${pathKey(key)}`, { headers: range ? { Range: `bytes=${offset}-${count === undefined ? '' : offset + count - 1}` } : {} });
        // Some Storage API gateways return HTTP 400 for a missing object. Only
        // treat the documented missing-object codes as absence, not generic 400s.
        if (response.status === 400) {
            const error = await response.json().catch(() => null) as {code?: string; error?: string; statusCode?: string} | null;
            const code = error?.code ?? error?.error;
            if (code === 'NoSuchKey' || code === 'not_found' || error?.statusCode === '404') throw failure(404);
            throw failure(400);
        }
        await check(response);
        if (!response.body) throw failure();
        let skip = offset;
        if (response.status === 206) {
            const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '');
            if (!match || Number(match[1]) !== offset || Number(match[3]) > options.maxBytes || Number(match[2]) < offset || (count !== undefined && Number(match[2]) !== offset + count - 1)) {
                await response.body.cancel().catch(() => {}); throw failure();
            }
            skip = 0;
        } else if (response.status !== 200) { await response.body.cancel().catch(() => {}); throw failure(); }
        const size = response.headers.get('content-length');
        if (size !== null && Number(size) > options.maxBytes) { await response.body.cancel().catch(() => {}); throw failure(); }
        // Some storage gateways ignore Range. Stream only the requested bytes, without buffering the entire object.
        const body = response.body;
        async function* bytes() {
            const reader = body.getReader();
            let seen = 0, sent = 0;
            try {
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    seen += value.length;
                    if (seen > options.maxBytes) throw failure();
                    if (skip >= value.length) { skip -= value.length; continue; }
                    const start = skip; skip = 0;
                    const end = count === undefined ? value.length : Math.min(value.length, start + count - sent);
                    if (end > start) { sent += end - start; yield Buffer.from(value.subarray(start, end)); }
                    if (count !== undefined && sent === count) return;
                }
                if (skip || (count !== undefined && sent !== count)) throw failure();
            } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
        }
        return { readableStreamBody: Readable.from(bytes()) };
    }
    return {
        async init() {
            const response = await request(`/bucket/${bucket}`, {}, 30000);
            await check(response);
            const metadata = await response.json() as { public?: boolean; file_size_limit?: number | null };
            if (metadata.public !== false) throw new Error('Supabase bucket must be private.');
            if (metadata.file_size_limit != null && metadata.file_size_limit < options.maxBytes) throw new Error('Supabase bucket file limit is smaller than the application limit.');
        },
        async put(key: string, bytes: Buffer) {
            if (!bytes.length || bytes.length > options.maxBytes) throw new Error('Stored object exceeds upload policy');
            const response = await request(`/object/${bucket}/${pathKey(key)}`, { method: 'POST', headers: { 'Content-Type': 'application/pdf', 'x-upsert': 'false', 'Cache-Control': 'private, no-store' }, body: new Uint8Array(bytes) });
            await check(response); await response.body?.cancel().catch(() => {});
        },
        open,
        async read(key: string) {
            const { readableStreamBody } = await open(key);
            const chunks: Buffer[] = [];
            for await (const data of readableStreamBody) chunks.push(Buffer.from(data));
            return Buffer.concat(chunks);
        },
        async remove(key: string) {
            pathKey(key);
            const response = await request(`/object/${bucket}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [key] }) }, 30000);
            await check(response); await response.body?.cancel().catch(() => {});
        },
    };
}
