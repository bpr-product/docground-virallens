// Local operator-only cutover. Never run this with owner credentials on Render.
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { parseEnv } from 'node:util';
import pg from 'pg';
import { BlobServiceClient } from '@azure/storage-blob';
import { supabaseStorage } from '../packages/providers/supabase-storage.ts';
import { AppError } from '../packages/core/errors.ts';
const root = new URL('../', import.meta.url);
const maxBytes = 25 * 1024 * 1024;
const expectedHost = 'ep-lively-wind-awow3789.c-12.us-east-1.aws.neon.tech';
const existingDb = 'docground';
const emulator = (key: string | undefined) => key ? `DefaultEndpointsProtocol=http;AccountName=docgroundlocal;AccountKey=${key};BlobEndpoint=http://127.0.0.1:10000/docgroundlocal;` : '';
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
let stage = 'read deployment environment';
let client: pg.Client | undefined;
let copied = 0, verified = 0, missingInactive = 0;
interface Version { storage_key: string; checksum: string; byte_size: string; status: string; error_code: string | null; }
function verifyBytes(bytes: Buffer, v: Version) {
    if (bytes.length !== Number(v.byte_size) || digest(bytes) !== v.checksum) throw new Error('Original PDF checksum or size mismatch');
}
function verifyDbUrl(value: string | undefined, role: string) {
    const url = new URL(value ?? '');
    if (url.hostname !== expectedHost || decodeURIComponent(url.pathname) !== `/${existingDb}` || decodeURIComponent(url.username) !== role || !url.password || url.searchParams.get('sslmode') !== 'verify-full') throw new Error('Unexpected database connection');
    return url.toString();
}
try {
    const local = parseEnv(await readFile(new URL('.env', root), 'utf8'));
    const env = parseEnv(await readFile(new URL('.env.render.local', root), 'utf8'));
    const owner = verifyDbUrl(env.MIGRATION_DATABASE_URL, 'docground_owner');
    verifyDbUrl(env.DATABASE_URL, 'docground_runtime');
    if (!/^[a-f0-9]{32}$/i.test(env.CLOUDFLARE_ACCOUNT_ID ?? '') || !env.CLOUDFLARE_API_TOKEN || !env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32 || env.AI_PROVIDER !== 'cloudflare' || env.STORAGE_PROVIDER !== 'supabase' || env.SUPABASE_BUCKET !== 'documents') throw new Error('Incomplete deployment environment');
    stage = 'verify existing migrations';
    client = new pg.Client({connectionString: owner, connectionTimeoutMillis: 15000});
    await client.connect();
    const { rows: [identity] } = await client.query('SELECT current_database() AS db, current_user AS role');
    if (identity?.db !== existingDb || identity?.role !== 'docground_owner') throw new Error('Wrong migration database');
    const { rows: applied } = await client.query('SELECT name,checksum FROM public.docground_migrations ORDER BY name');
    const files = (await readdir(new URL('packages/database/migrations/', root))).filter(n=>n.endsWith('.sql')).sort();
    if (files.length !== applied.length) throw new Error('Migration count mismatch');
    for (const [index, file] of files.entries()) if (file !== applied[index]?.name || digest(await readFile(new URL(`packages/database/migrations/${file}`, root))) !== applied[index]?.checksum) throw new Error('Migration checksum mismatch');
    console.log(JSON.stringify({check:'existing_migrations',status:'passed',count:files.length}));
    stage = 'check that local ingestion has stopped';
    const { rows: [pending] } = await client.query("SELECT count(*)::int AS count FROM docground.jobs WHERE status IN ('queued','running')");
    if (pending?.count !== 0) throw new Error('Finish existing ingestion or deletion before cutover');
    const { rows } = await client.query<Version>('SELECT storage_key, checksum, byte_size, status, error_code FROM docground.versions ORDER BY created_at, id');
    if (rows.length && !process.argv.includes('--copy-existing-pdfs')) throw new Error('Explicit --copy-existing-pdfs consent required to move existing originals to private Supabase');
    stage = 'verify private Supabase bucket';
    const cloud = supabaseStorage({url:env.SUPABASE_URL ?? '',secret:env.SUPABASE_SECRET_KEY ?? '',bucket:env.SUPABASE_BUCKET,maxBytes});
    await cloud.init();
    // Only the documented local emulator is accepted. Do not transfer files from an unrelated cloud account.
    const connection = (local.BLOB_CONNECTION_STRING || emulator(local.DOCGROUND_LOCAL_STORAGE_KEY)).replace(/http:\/\/storage:10000\//, 'http://127.0.0.1:10000/');
    const endpoint = connection.match(/(?:^|;)BlobEndpoint=([^;]+)/i)?.[1];
    if (rows.length && (!endpoint || !['127.0.0.1','localhost'].includes(new URL(endpoint).hostname))) throw new Error('Expected local Azurite endpoint');
    const storage = BlobServiceClient.fromConnectionString(connection, {retryOptions:{maxTries:3,tryTimeoutInMs:30000}}).getContainerClient('private-documents');
    stage = 'copy and verify existing PDF originals';
    for (const v of rows) {
        if (!/^\d+$/.test(String(v.byte_size)) || Number(v.byte_size) < 1 || Number(v.byte_size)>maxBytes || !/^[a-f0-9]{64}$/.test(v.checksum)) throw new Error('Invalid version metadata or file exceeds free profile');
        const expectedKey = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/original\.pdf$/i;
        if (!expectedKey.test(v.storage_key)) throw new Error('Unexpected storage key');
        let current: Buffer | undefined;
        try { current = await cloud.read(v.storage_key); } catch (e) {
            if (!(e instanceof AppError && e.code === 'STORAGE_NOT_FOUND')) throw e;
        }
        if (current) { verifyBytes(current,v); verified++; continue; }
        const blob = storage.getBlockBlobClient(v.storage_key);
        if (!(await blob.exists({abortSignal:AbortSignal.timeout(30000)}))) {
            if (v.status === 'superseded' || (v.status === 'failed' && v.error_code === 'UPLOAD_EXPIRED')) { missingInactive++; continue; }
            throw new Error('A required Azurite PDF is missing');
        }
        const properties = await blob.getProperties({abortSignal:AbortSignal.timeout(30000)});
        if (properties.contentLength !== Number(v.byte_size)) throw new Error('Azurite length mismatch');
        const bytes = await blob.downloadToBuffer(0,undefined,{abortSignal:AbortSignal.timeout(120000)});
        verifyBytes(bytes,v);
        await cloud.put(v.storage_key,bytes);
        verifyBytes(await cloud.read(v.storage_key),v);
        copied++; verified++;
        console.log(JSON.stringify({check:'pdf_cutover_progress',verified,total:rows.length,missingInactive}));
    }
    const {rows: [after]} = await client.query("SELECT count(*)::int AS count FROM docground.jobs WHERE status IN ('queued','running')");
    const {rows: [versionCount]} = await client.query('SELECT count(*)::int AS count FROM docground.versions');
    if (after?.count !== 0 || versionCount?.count !== rows.length) throw new Error('Database changed during cutover; stop all local writers and rerun');
    console.log(JSON.stringify({check:'pdf_cutover',status:'passed',copied,verified,missingInactive}));
    stage = 'create allowlisted Render environment';
    const output: Record<string,string> = {
        DATABASE_URL:env.DATABASE_URL!, BETTER_AUTH_SECRET:env.BETTER_AUTH_SECRET!, AI_PROVIDER:'cloudflare',
        CLOUDFLARE_ACCOUNT_ID:env.CLOUDFLARE_ACCOUNT_ID!, CLOUDFLARE_API_TOKEN:env.CLOUDFLARE_API_TOKEN!, STORAGE_PROVIDER:'supabase',
        SUPABASE_URL:env.SUPABASE_URL!, SUPABASE_SECRET_KEY:env.SUPABASE_SECRET_KEY!, SUPABASE_BUCKET:'documents',
        DOCGROUND_FREE_HOSTING:'1', DOCGROUND_TRACE_CONTENT:'0',
    };
    const contents = Object.entries(output).map(([key,value])=>{
        if (!value || /[\r\n\0]/.test(value)) throw new Error('Invalid environment value');
        return `${key}=${JSON.stringify(value)}`;
    }).join('\n')+'\n';
    await writeFile(new URL('.env.render.upload',root),contents,{mode:0o600});
    console.log(JSON.stringify({check:'render_environment',status:'passed',file:'.env.render.upload'}));
} catch (error) {
    // Output only safe, actionable stage/class; not a connection URL, key, filename or SQL trace.
    const code = error instanceof AppError ? error.code : error instanceof Error && 'code' in error && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'CUTOVER_FAILED';
    const detail = error instanceof AppError ? 'Check private storage access and configured file limits.' : code==='CUTOVER_FAILED' && error instanceof Error && /^(Unexpected|Wrong|Migration|Original|Finish|Explicit|Incomplete|Invalid|Expected|A required|Azurite|Database changed|A required)/.test(error.message) ? error.message : 'Review the configuration or connectivity for the reported stage.';
    console.error(JSON.stringify({status:'failed',stage,code,detail,copied,verified,missingInactive}));
    process.exitCode=1;
} finally { if(client) await client.end().catch(()=>{}); }
