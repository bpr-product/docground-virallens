import { randomUUID } from 'node:crypto';
import { queueTransaction, forJob, lockWorkspace, bumpRevision } from '../database/db.ts';
import type { Tx } from '../database/db.ts';
import { policy } from '../core/policy.ts';
import { AppError } from '../core/errors.ts';
import { readFile, removeFile } from '../providers/storage.ts';
import { parsePdf } from '../providers/parser.ts';
import { buildChunks } from './content.ts';
import { embedTexts } from '../providers/ai.ts';
export interface Job {
    id: string;
    workspace_id: string;
    document_id: string;
    version_id: string | null;
    kind: 'ingest' | 'purge' | 'expire_upload';
    attempts: number;
    lease_token: string;
}
class LeaseLost extends Error {
}
class Deferred extends Error {
    constructor(public seconds: number) { super('Deferred cleanup'); }
}
export async function claimJob(): Promise<Job | null> { return queueTransaction(async (tx) => { const { rows: [job] } = await tx.query<Job>(`WITH candidate AS (SELECT id FROM docground.jobs WHERE (status='queued' AND available_at<=now()) OR (status='running' AND lease_until<now()) ORDER BY available_at,created_at FOR UPDATE SKIP LOCKED LIMIT 1) UPDATE docground.jobs j SET status='running',attempts=j.attempts+1,lease_token=$1,lease_until=now()+($2*interval '1 second') FROM candidate WHERE j.id=candidate.id RETURNING j.id,j.workspace_id,j.document_id,j.version_id,j.kind,j.attempts,j.lease_token`, [randomUUID(), policy.leaseSeconds]); return job ?? null; }); }
export async function heartbeat(job: Job) { return queueTransaction(async (tx) => { const r = await tx.query(`UPDATE docground.jobs SET lease_until=now()+($3*interval '1 second') WHERE id=$1 AND lease_token=$2 AND status='running' AND lease_until>now()`, [job.id, job.lease_token, policy.leaseSeconds]); return r.rowCount === 1; }); }
async function fence(tx: Tx, job: Job) { const { rowCount } = await tx.query(`SELECT id FROM docground.jobs WHERE id=$1 AND lease_token=$2 AND status='running' AND lease_until>now() FOR UPDATE`, [job.id, job.lease_token]); if (!rowCount)
    throw new LeaseLost(); }
async function scoped<T>(job: Job, fn: (tx: Tx) => Promise<T>) { return forJob(job.workspace_id, async (tx) => { await lockWorkspace(tx, job.workspace_id); await fence(tx, job); return fn(tx); }); }
async function ensurePending(tx: Tx, job: Job) { const { rows: [v] } = await tx.query<{
    storage_key: string;
    page_count: number | null;
    embedding_model: string | null;
    status: string;
    warnings: string[];
    active_version_id: string | null;
}>(`SELECT v.storage_key,v.page_count,v.embedding_model,v.status,v.warnings,d.active_version_id FROM docground.versions v JOIN docground.documents d ON d.workspace_id=v.workspace_id AND d.id=v.document_id WHERE v.id=$1 AND d.id=$2 AND d.pending_version_id=v.id AND d.status IN ('processing','updating') AND v.status IN ('queued','extracting','embedding','indexing')`, [job.version_id, job.document_id]); if (!v)
    throw new LeaseLost(); return v; }
async function complete(tx: Tx, job: Job) { await tx.query(`UPDATE docground.jobs SET status='completed',lease_token=NULL,lease_until=NULL,last_error=NULL WHERE id=$1 AND lease_token=$2`, [job.id, job.lease_token]); }
async function ingest(job: Job, signal: AbortSignal) {
    const initial = await scoped(job, async (tx) => { const v = await ensurePending(tx, job); const { rows: [r] } = await tx.query<{
        count: string;
    }>(`SELECT count(*)::text AS count FROM docground.chunks WHERE version_id=$1`, [job.version_id]); if (Number(r?.count ?? 0) > 0 && v.page_count && v.embedding_model === policy.embeddingModel) {
        await tx.query(`UPDATE docground.versions SET status='embedding' WHERE id=$1`, [job.version_id]);
        return { ...v, resume: true };
    } await tx.query(`UPDATE docground.versions SET status='extracting' WHERE id=$1`, [job.version_id]); return { ...v, resume: false }; });
    if (!initial.resume) {
        const bytes = await readFile(initial.storage_key);
        signal.throwIfAborted();
        const parsed = await parsePdf(bytes, AbortSignal.any([signal, AbortSignal.timeout(policy.parserTimeoutMs)]));
        signal.throwIfAborted();
        const chunks = buildChunks(parsed);
        await scoped(job, async (tx) => {
            await ensurePending(tx, job);
            await tx.query('DELETE FROM docground.chunks WHERE version_id=$1', [job.version_id]);
            for (let start = 0; start < chunks.length; start += 100) {
                const batch = chunks.slice(start, start + 100).map(c => ({ ordinal: c.ordinal, page_number: c.pageNumber, kind: c.kind, content: c.text, source: c.source ?? {} }));
                await tx.query(`INSERT INTO docground.chunks(workspace_id,version_id,ordinal,page_number,kind,content,source) SELECT $1,$2,x.ordinal,x.page_number,x.kind,x.content,x.source FROM jsonb_to_recordset($3::jsonb) AS x(ordinal int,page_number int,kind text,content text,source jsonb)`, [job.workspace_id, job.version_id, JSON.stringify(batch)]);
            }
            await tx.query(`UPDATE docground.versions SET status='embedding',page_count=$2,parser=$3,embedding_model=$4,warnings=$5 WHERE id=$1`, [job.version_id, parsed.pageCount, parsed.parser, policy.embeddingModel, JSON.stringify(parsed.warnings)]);
        });
    }
    while (true) {
        signal.throwIfAborted();
        const rows = await scoped(job, async (tx) => { await ensurePending(tx, job); return (await tx.query<{
            id: string;
            content: string;
        }>(`SELECT id,content FROM docground.chunks WHERE version_id=$1 AND embedding IS NULL ORDER BY ordinal LIMIT 48`, [job.version_id])).rows; });
        if (!rows.length)
            break;
        const vectors = await embedTexts(rows.map(r => r.content), signal);
        signal.throwIfAborted();
        await scoped(job, async (tx) => { await ensurePending(tx, job); const data = rows.map((row, i) => ({ id: row.id, embedding: `[${vectors[i]!.join(',')}]` })); await tx.query(`UPDATE docground.chunks c SET embedding=x.embedding::vector FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,embedding text) WHERE c.id=x.id AND c.version_id=$2 AND c.embedding IS NULL`, [JSON.stringify(data), job.version_id]); });
    }
    await scoped(job, async (tx) => { const v = await ensurePending(tx, job); const { rows: [check] } = await tx.query<{
        total: string;
        missing: string;
    }>(`SELECT count(*)::text AS total,count(*) FILTER (WHERE embedding IS NULL)::text AS missing FROM docground.chunks WHERE version_id=$1`, [job.version_id]); if (!check || Number(check.total) === 0 || Number(check.missing) !== 0)
        throw new Error('Incomplete index'); const status = v.warnings.length ? 'partial' : 'ready'; if (v.active_version_id)
        await tx.query(`UPDATE docground.versions SET status='superseded' WHERE id=$1`, [v.active_version_id]); await tx.query(`UPDATE docground.versions SET status=$2,error_code=NULL WHERE id=$1`, [job.version_id, status]); await tx.query(`UPDATE docground.documents SET active_version_id=$2,pending_version_id=NULL,status=$3,updated_at=now() WHERE id=$1`, [job.document_id, job.version_id, status]); await bumpRevision(tx, job.workspace_id); await complete(tx, job); });
}
async function expireUpload(job: Job) {
    // Fence the reservation before touching external storage. A delayed upload must not
    // be accepted after the expiry worker has decided to remove its blob.
    const reservation = await scoped(job, async (tx) => {
        const { rows: [row] } = await tx.query<{
            storage_key: string;
            status: string;
            error_code: string | null;
        }>(`SELECT storage_key,status,error_code FROM docground.versions WHERE id=$1`, [job.version_id]);
        if (!row || (row.status !== 'uploading' && row.error_code !== 'UPLOAD_EXPIRED')) {
            await complete(tx, job);
            return null;
        }
        if (row.status === 'uploading')
            await tx.query(`UPDATE docground.versions SET status='failed',error_code='UPLOAD_EXPIRED' WHERE id=$1`, [job.version_id]);
        return row;
    });
    if (!reservation)
        return;
    await removeFile(reservation.storage_key);
    await scoped(job, async (tx) => {
        const { rows: [current] } = await tx.query<{
            error_code: string | null;
        }>(`SELECT error_code FROM docground.versions WHERE id=$1`, [job.version_id]);
        if (current?.error_code === 'UPLOAD_EXPIRED') {
            await tx.query(`UPDATE docground.documents SET pending_version_id=NULL,updated_at=now() WHERE id=$1 AND pending_version_id=$2`, [job.document_id, job.version_id]);
            await tx.query(`DELETE FROM docground.versions WHERE id=$1 AND error_code='UPLOAD_EXPIRED'`, [job.version_id]);
            await tx.query(`DELETE FROM docground.documents WHERE id=$1 AND active_version_id IS NULL AND pending_version_id IS NULL AND status='uploading'`, [job.document_id]);
        }
        await complete(tx, job);
    });
}
async function purge(job: Job) {
    const keys = await scoped(job, async (tx) => { const { rows: [doc] } = await tx.query<{
        status: string;
    }>(`SELECT status FROM docground.documents WHERE id=$1`, [job.document_id]); if (!doc) {
        await complete(tx, job);
        return null;
    } if (doc.status !== 'deleting')
        throw new LeaseLost(); const { rows } = await tx.query<{
        storage_key: string;
        uploading: boolean;
    }>(`SELECT storage_key,(status='uploading' AND created_at>now()-($2*interval '1 minute')) AS uploading FROM docground.versions WHERE document_id=$1`, [job.document_id, policy.uploadExpiryMinutes]); if (rows.some(r => r.uploading))
        throw new Deferred(60); return rows.map(r => r.storage_key); });
    if (!keys)
        return;
    for (const key of keys)
        await removeFile(key);
    await scoped(job, async (tx) => { await tx.query(`DELETE FROM docground.documents WHERE id=$1 AND status='deleting'`, [job.document_id]); await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_until=NULL,lease_token=NULL WHERE document_id=$1 AND id<>$2 AND status IN ('queued','running')`, [job.document_id, job.id]); await complete(tx, job); });
}
export async function runJob(job: Job, signal: AbortSignal) {
    try {
        if (job.attempts > policy.maxAttempts)
            throw new AppError(503, 'ATTEMPTS_EXHAUSTED', 'Processing attempts exhausted.');
        if (job.kind === 'ingest')
            await ingest(job, signal);
        else if (job.kind === 'expire_upload')
            await expireUpload(job);
        else
            await purge(job);
    }
    catch (e) {
        if (e instanceof LeaseLost)
            return;
        const deferred = e instanceof Deferred;
        const retry = deferred || ((!(e instanceof AppError) || e.retryable) && job.attempts < policy.maxAttempts);
        const code = deferred ? 'DEFERRED' : e instanceof AppError ? e.code : 'PROCESSING_FAILED';
        try {
            await scoped(job, async (tx) => {
                if (retry) {
                    const delay = deferred ? e.seconds : Math.min(300, 2 ** job.attempts * 5) + Math.floor(Math.random() * 5);
                    await tx.query(`UPDATE docground.jobs SET status='queued',available_at=now()+($3*interval '1 second'),lease_until=NULL,lease_token=NULL,last_error=$4,attempts=attempts-($5::int) WHERE id=$1 AND lease_token=$2`, [job.id, job.lease_token, delay, code, deferred ? 1 : 0]);
                    if (job.kind === 'ingest')
                        await tx.query(`UPDATE docground.versions SET status='queued' WHERE id=$1`, [job.version_id]);
                }
                else {
                    await tx.query(`UPDATE docground.jobs SET status='failed',lease_until=NULL,lease_token=NULL,last_error=$3 WHERE id=$1 AND lease_token=$2`, [job.id, job.lease_token, code]);
                    if (job.kind === 'ingest') {
                        await tx.query(`UPDATE docground.versions SET status='failed',error_code=$2 WHERE id=$1`, [job.version_id, code]);
                        await tx.query(`UPDATE docground.documents SET status='failed',updated_at=now() WHERE id=$1 AND pending_version_id=$2 AND status<>'deleting'`, [job.document_id, job.version_id]);
                    }
                }
            });
        }
        catch (err) {
            if (!(err instanceof LeaseLost))
                throw err;
        }
    }
}
