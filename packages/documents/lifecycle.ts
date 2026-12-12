import { createHash, randomUUID } from 'node:crypto';
import { forUser, lockWorkspace, bumpRevision } from '../database/db.ts';
import { invalidateHistory } from '../rag/history.ts';
import { trace, traced, traceContent } from '../core/trace.ts';
import { consume } from '../database/usage.ts';
import { policy } from '../core/policy.ts';
import { AppError, conflict, invalid, notFound } from '../core/errors.ts';
import { storageKey, putFile } from '../providers/storage.ts';
import { config,embeddingProvider } from '../core/config.ts';
import { selectedModels } from '../providers/ai-models.ts';
import { indexWarnings } from './health.ts';
const activeModels=selectedModels(config.AI_PROVIDER,embeddingProvider);
export interface DocumentRow {
    id: string;
    name: string;
    status: string;
    activeVersionId: string | null;
    pendingVersionId: string | null;
    versionId: string | null;
    versionNumber: number | null;
    versionStatus: string | null;
    pageCount: number | null;
    byteSize: string | null;
    warnings: string[];
    errorCode: string | null;
    readablePages: number;
    chunkCount: number;
    indexedChunks: number;
    canRetryIndex: boolean;
    canPreview: boolean;
    jobStatus: string | null;
    retryAt: string | null;
    createdAt: string;
    updatedAt: string;
}
const libraryQuery = `SELECT d.id,d.name,CASE WHEN d.status='ready' AND v.id=d.active_version_id AND v.embedding_model IS DISTINCT FROM $MODEL$ THEN 'partial' ELSE d.status END AS status,d.active_version_id AS "activeVersionId",d.pending_version_id AS "pendingVersionId",v.id AS "versionId",v.number AS "versionNumber",v.status AS "versionStatus",v.page_count AS "pageCount",v.byte_size AS "byteSize",CASE WHEN d.status IN ('ready','partial') AND v.id=d.active_version_id AND v.embedding_model IS DISTINCT FROM $MODEL$ THEN coalesce(v.warnings,'[]') || CASE WHEN EXISTS(SELECT 1 FROM jsonb_array_elements_text(v.warnings) w(value) WHERE w.value LIKE 'Semantic indexing is incomplete.%') THEN '[]'::jsonb ELSE jsonb_build_array('Semantic indexing is incomplete. This document uses a previous embedding model; retry AI indexing to use the current model.') END ELSE coalesce(v.warnings,'[]') END AS warnings,v.error_code AS "errorCode",coalesce(stats.pages,0)::int AS "readablePages",coalesce(stats.total,0)::int AS "chunkCount",CASE WHEN v.embedding_model=$MODEL$ THEN coalesce(stats.indexed,0)::int ELSE 0 END AS "indexedChunks",(d.status IN ('ready','partial') AND d.pending_version_id IS NULL AND v.status IN ('ready','partial') AND stats.total>0 AND (v.embedding_model IS DISTINCT FROM $MODEL$ OR stats.missing>0 OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(v.warnings) w(value) WHERE w.value LIKE 'Semantic indexing is incomplete.%'))) IS TRUE AS "canRetryIndex",((d.status IN ('ready','partial') AND v.id=d.active_version_id AND v.status IN ('ready','partial')) OR (d.status IN ('processing','updating','failed') AND v.id=d.pending_version_id AND v.status IN ('queued','extracting','embedding','indexing','failed') AND latest.status IS NOT NULL)) IS TRUE AS "canPreview",latest.status AS "jobStatus",CASE WHEN latest.status='queued' AND latest.last_error IS NOT NULL THEN latest.available_at ELSE NULL END AS "retryAt",d.created_at AS "createdAt",d.updated_at AS "updatedAt" FROM docground.documents d LEFT JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.id=coalesce(d.pending_version_id,d.active_version_id)
    LEFT JOIN LATERAL (SELECT count(*)::int AS total,count(DISTINCT page_number)::int AS pages,count(*) FILTER (WHERE embedding IS NOT NULL AND vector_dims(embedding)=$DIM$)::int AS indexed,count(*) FILTER (WHERE embedding IS NULL)::int AS missing FROM docground.chunks c WHERE c.workspace_id=d.workspace_id AND c.version_id=v.id) stats ON true
    LEFT JOIN LATERAL (SELECT status,last_error,available_at FROM docground.jobs j WHERE j.workspace_id=d.workspace_id AND j.version_id=v.id AND j.kind='ingest' ORDER BY j.created_at DESC,j.id DESC LIMIT 1) latest ON true`;
export async function listDocuments(userId: string) { return forUser(userId, async (tx) => { const { rows } = await tx.query<DocumentRow>(`${libraryQuery.replaceAll('$MODEL} ORDER BY d.created_at DESC,d.id LIMIT $1`, [policy.maxDocuments,activeModels.embedding,activeModels.dimensions]); return rows; }); }
export async function getDocument(userId: string, id: string) { return forUser(userId, async (tx) => { const { rows: [doc] } = await tx.query<DocumentRow>(`${libraryQuery.replaceAll('$MODEL} WHERE d.id=$1`, [id,activeModels.embedding,activeModels.dimensions]); if (!doc)
    throw notFound(); return doc; }); }
export async function listVersions(userId: string, id: string) { return forUser(userId, async (tx) => { const { rowCount } = await tx.query('SELECT id FROM docground.documents WHERE id=$1 AND status<>\'deleting\'', [id]); if (!rowCount)
    throw notFound(); const { rows } = await tx.query('SELECT id,number,status,page_count AS "pageCount",warnings,created_at AS "createdAt" FROM docground.versions WHERE document_id=$1 ORDER BY number DESC', [id]); return rows; }); }
export function validPdf(bytes: Buffer, name: string) { if (bytes.length === 0 || bytes.length > policy.uploadBytes)
    throw new AppError(413, 'FILE_SIZE', `Upload a PDF between 1 byte and ${policy.uploadBytes / 1024 / 1024} MB.`); if (!/\.pdf$/i.test(name) || !bytes.subarray(0, 1024).includes(Buffer.from('%PDF-')))
    throw new AppError(415, 'UNSUPPORTED_FILE', 'Only valid PDF files are supported.'); }
function safeName(name: string) { return name.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069/\\]/g, '_').trim().slice(0, 255) || 'Document.pdf'; }
export async function uploadDocument(userId: string, file: {
    originalname: string;
    buffer: Buffer;
}, replaceId: string | undefined, requestId: string) {
    const name = safeName(file.originalname);
    trace('upload.received', { filename: traceContent(name), bytes: file.buffer.length, replacement: Boolean(replaceId), targetDocumentId: replaceId });
    validPdf(file.buffer, name);
    trace('upload.validated', { bytes: file.buffer.length });
    const checksum = createHash('sha256').update(file.buffer).digest('hex');
    const reservation = await forUser(userId, async (tx, workspaceId) => {
        await lockWorkspace(tx, workspaceId);
        const { rows: [existing] } = await tx.query<{
            id: string;
            document_id: string;
            checksum: string;
            status: string;
        }>(`SELECT id,document_id,checksum,status FROM docground.versions WHERE upload_request_id=$1`, [requestId]);
        if (existing) {
            if (existing.checksum !== checksum || (replaceId && existing.document_id !== replaceId))
                throw conflict('This request ID is already used for a different upload.');
            if (existing.status === 'uploading')
                throw conflict('This upload is already in progress.');
            return { workspaceId, documentId: existing.document_id, versionId: existing.id, key: '', existing: true };
        }
        await consume(tx, workspaceId, 'upload', policy.uploadRequestsPerHour);
        const { rows: [usage] } = await tx.query<{
            bytes: string;
            documents: string;
        }>(`SELECT (SELECT coalesce(sum(byte_size),0) FROM docground.versions)::text AS bytes,(SELECT count(*) FROM docground.documents)::text AS documents`);
        if (Number(usage?.bytes ?? 0) + file.buffer.length > policy.workspaceBytes)
            throw new AppError(429, 'STORAGE_LIMIT', 'Workspace storage limit reached. Delete unused documents.');
        const documentId = replaceId ?? randomUUID();
        const versionId = randomUUID();
        let number = 1;
        if (replaceId) {
            const { rows: [doc] } = await tx.query<{
                status: string;
                pending_version_id: string | null;
            }>(`SELECT status,pending_version_id FROM docground.documents WHERE id=$1`, [replaceId]);
            if (!doc || doc.status === 'deleting')
                throw notFound();
            if (doc.pending_version_id || !['ready', 'partial'].includes(doc.status))
                throw conflict('Finish or restore the current document update before replacing it.');
            const { rows: [v] } = await tx.query<{
                number: number;
            }>(`SELECT coalesce(max(number),0)+1 AS number FROM docground.versions WHERE document_id=$1`, [documentId]);
            number = v?.number ?? 1;
        }
        else {
            if (Number(usage?.documents ?? 0) >= policy.maxDocuments)
                throw new AppError(429, 'DOCUMENT_LIMIT', 'Workspace document limit reached.');
            await tx.query(`INSERT INTO docground.documents(id,workspace_id,name,status) VALUES($1,$2,$3,'uploading')`, [documentId, workspaceId, name]);
        }
        const key = storageKey(workspaceId, documentId, versionId);
        await tx.query(`INSERT INTO docground.versions(id,workspace_id,document_id,number,storage_key,checksum,byte_size,status,upload_request_id) VALUES($1,$2,$3,$4,$5,$6,$7,'uploading',$8)`, [versionId, workspaceId, documentId, number, key, checksum, file.buffer.length, requestId]);
        await tx.query(`UPDATE docground.documents SET pending_version_id=$2,updated_at=now() WHERE id=$1`, [documentId, versionId]);
        // Reservation and expiry job are atomic. If the upload process crashes, the worker removes any orphan.
        await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind,available_at) VALUES($1,$2,$3,'expire_upload',now()+($4*interval '1 minute'))`, [workspaceId, documentId, versionId, policy.uploadExpiryMinutes]);
        return { workspaceId, documentId, versionId, key, existing: false };
    });
    trace('upload.reserved', { documentId: reservation.documentId, versionId: reservation.versionId, idempotent: reservation.existing });
    if (reservation.existing)
        return { documentId: reservation.documentId, versionId: reservation.versionId, status: 'accepted' };
    try {
        await traced('upload.storage_write', { documentId: reservation.documentId, versionId: reservation.versionId, bytes: file.buffer.length }, () => putFile(reservation.key, file.buffer));
    }
    catch {
        // Do not delete the reservation here: a timed-out remote write may still exist. Expiry will reconcile it.
        throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Upload could not be confirmed. Try again with a new upload; incomplete files are cleaned automatically.', true);
    }
    const accepted = await forUser(userId, async (tx, workspaceId) => {
        await lockWorkspace(tx, workspaceId);
        const { rows: [doc] } = await tx.query<{
            active_version_id: string | null;
            pending_version_id: string | null;
            status: string;
        }>(`SELECT active_version_id,pending_version_id,status FROM docground.documents WHERE id=$1`, [reservation.documentId]);
        const { rows: [version] } = await tx.query<{
            status: string;
        }>(`SELECT status FROM docground.versions WHERE id=$1`, [reservation.versionId]);
        if (!doc || doc.status === 'deleting' || doc.pending_version_id !== reservation.versionId || version?.status !== 'uploading')
            return false;
        if (doc.active_version_id) {
            // Cancel a same-version indexing repair before suspending the old source.
            await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE version_id=$1 AND kind='ingest' AND status IN ('queued','running')`,[doc.active_version_id]);
            await tx.query(`UPDATE docground.versions SET status='suspended' WHERE id=$1`, [doc.active_version_id]);
            await invalidateHistory(tx, workspaceId, reservation.documentId, 'replaced');
            await bumpRevision(tx, workspaceId);
        }
        await tx.query(`UPDATE docground.versions SET status='queued' WHERE id=$1`, [reservation.versionId]);
        await tx.query(`UPDATE docground.documents SET status=$2,updated_at=now() WHERE id=$1`, [reservation.documentId, doc.active_version_id ? 'updating' : 'processing']);
        await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest')`, [workspaceId, reservation.documentId, reservation.versionId]);
        return true;
    });
    if (!accepted)
        throw conflict('The document changed during upload. The incomplete upload will be removed.');
    trace('upload.queued', { documentId: reservation.documentId, versionId: reservation.versionId, replacement: Boolean(replaceId) });
    return { documentId: reservation.documentId, versionId: reservation.versionId, status: 'queued' };
}
/** Queue only missing vectors for the current partially indexed version.
 * Keep it searchable, preserve the file and chunk IDs, and coalesce retries. */
export async function retryIndex(userId:string,id:string){
    return forUser(userId,async(tx,ws)=>{
        await lockWorkspace(tx,ws);
        const {rows:[row]}=await tx.query<{versionId:string;missing:number;total:number;model:string|null;warnings:string[];hasWarning:boolean}>(`SELECT v.id AS "versionId",v.embedding_model AS model,v.warnings,(SELECT count(*)::int FROM docground.chunks c WHERE c.version_id=v.id AND c.embedding IS NULL) AS missing,(SELECT count(*)::int FROM docground.chunks c WHERE c.version_id=v.id) AS total,EXISTS(SELECT 1 FROM jsonb_array_elements_text(v.warnings) w(value) WHERE w.value LIKE 'Semantic indexing is incomplete.%') AS "hasWarning" FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.id=d.active_version_id WHERE d.id=$1 AND d.status IN ('ready','partial') AND d.pending_version_id IS NULL AND v.status IN ('ready','partial')`,[id]);
        if(!row||!row.total||(row.model===activeModels.embedding&&row.missing<1&&!row.hasWarning))throw conflict('No missing AI index is available to retry. Check the document details.');
        // Explicit, authorized reindex of a different vector space. Keep the
        // original file, version, extracted text and citations; invalidate
        // caches with the workspace revision. No mixed-model vectors survive.
        if(row.model!==activeModels.embedding){
            await tx.query('UPDATE docground.chunks SET embedding=NULL WHERE version_id=$1',[row.versionId]);
            await tx.query("UPDATE docground.versions SET embedding_model=$2,status='partial',warnings=$3,error_code=NULL WHERE id=$1",[row.versionId,activeModels.embedding,JSON.stringify(indexWarnings(row.warnings,row.total))]);
            await tx.query("UPDATE docground.documents SET status='partial',updated_at=now() WHERE id=$1",[id]);
            await bumpRevision(tx,ws);
        }
        const {rowCount}=await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest') ON CONFLICT DO NOTHING`,[ws,id,row.versionId]);
        if(rowCount)await tx.query('UPDATE docground.versions SET error_code=NULL WHERE id=$1',[row.versionId]);
        return {status:'partial',indexing:true};
    });
}
export async function retryDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    pending_version_id: string | null;
    active_version_id: string | null;
    status: string;
}>(`SELECT pending_version_id,active_version_id,status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status === 'deleting') {
    await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,kind) VALUES($1,$2,'purge') ON CONFLICT DO NOTHING`, [workspaceId, id]);
    return { status: 'deleting' };
} if (doc.status !== 'failed' || !doc.pending_version_id)
    throw conflict('Only a failed document can be retried.'); await tx.query(`UPDATE docground.versions SET status='queued',error_code=NULL WHERE id=$1 AND status='failed'`, [doc.pending_version_id]); await tx.query(`UPDATE docground.documents SET status=$2,updated_at=now() WHERE id=$1`, [id, doc.active_version_id ? 'updating' : 'processing']); await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest') ON CONFLICT DO NOTHING`, [workspaceId, id, doc.pending_version_id]); return { status: 'queued' }; }); }
export async function restoreDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    active_version_id: string | null;
    pending_version_id: string | null;
    status: string;
}>(`SELECT active_version_id,pending_version_id,status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status !== 'failed' || !doc.active_version_id || !doc.pending_version_id)
    throw conflict('No previous version can be restored.'); const { rows: [old] } = await tx.query<{
    status: string;
}>(`UPDATE docground.versions SET status=CASE WHEN jsonb_array_length(warnings)>0 THEN 'partial' ELSE 'ready' END WHERE id=$1 AND status='suspended' RETURNING status`, [doc.active_version_id]); if (!old)
    throw conflict('The previous version is unavailable.'); await tx.query(`UPDATE docground.documents SET pending_version_id=NULL,status=$2,updated_at=now() WHERE id=$1`, [id, old.status]); await bumpRevision(tx, workspaceId); return { status: old.status }; }); }
export async function deleteDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    status: string;
}>(`SELECT status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status !== 'deleting') {
    await invalidateHistory(tx, workspaceId, id, 'deleted');
    await tx.query(`UPDATE docground.documents SET status='deleting',active_version_id=NULL,pending_version_id=NULL,updated_at=now() WHERE id=$1`, [id]);
    await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE document_id=$1 AND kind='ingest' AND status IN ('queued','running')`, [id]);
    await bumpRevision(tx, workspaceId);
} await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,kind) VALUES($1,$2,'purge') ON CONFLICT DO NOTHING`, [workspaceId, id]); return { status: 'deleting' }; }); }
export async function authorizedFile(userId: string, id: string, versionId?: string) { return forUser(userId, async (tx) => { const { rows: [file] } = await tx.query<{
    name: string;
    key: string;
    size: string;
    versionId: string;
}>(`SELECT d.name,v.storage_key AS key,v.byte_size AS size,v.id AS "versionId" FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.document_id=d.id WHERE d.id=$1 AND ($2::uuid IS NULL OR v.id=$2) AND ((d.status IN ('ready','partial') AND v.id=d.active_version_id AND v.status IN ('ready','partial')) OR ($2::uuid IS NOT NULL AND d.status IN ('processing','updating','failed') AND v.id=d.pending_version_id AND v.status IN ('queued','extracting','embedding','indexing','failed') AND EXISTS(SELECT 1 FROM docground.jobs j WHERE j.workspace_id=d.workspace_id AND j.version_id=v.id AND j.kind='ingest')))`, [id, versionId ?? null]); if (!file)
    throw notFound(); return file; }); }
,'$2').replace('$DIM} ORDER BY d.created_at DESC,d.id LIMIT $1`, [policy.maxDocuments,activeModels.embedding,activeModels.dimensions]); return rows; }); }
export async function getDocument(userId: string, id: string) { return forUser(userId, async (tx) => { const { rows: [doc] } = await tx.query<DocumentRow>(`${libraryQuery.replace('$MODEL$','$2').replace('$DIM$','$3')} WHERE d.id=$1`, [id,activeModels.embedding,activeModels.dimensions]); if (!doc)
    throw notFound(); return doc; }); }
export async function listVersions(userId: string, id: string) { return forUser(userId, async (tx) => { const { rowCount } = await tx.query('SELECT id FROM docground.documents WHERE id=$1 AND status<>\'deleting\'', [id]); if (!rowCount)
    throw notFound(); const { rows } = await tx.query('SELECT id,number,status,page_count AS "pageCount",warnings,created_at AS "createdAt" FROM docground.versions WHERE document_id=$1 ORDER BY number DESC', [id]); return rows; }); }
export function validPdf(bytes: Buffer, name: string) { if (bytes.length === 0 || bytes.length > policy.uploadBytes)
    throw new AppError(413, 'FILE_SIZE', `Upload a PDF between 1 byte and ${policy.uploadBytes / 1024 / 1024} MB.`); if (!/\.pdf$/i.test(name) || !bytes.subarray(0, 1024).includes(Buffer.from('%PDF-')))
    throw new AppError(415, 'UNSUPPORTED_FILE', 'Only valid PDF files are supported.'); }
function safeName(name: string) { return name.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069/\\]/g, '_').trim().slice(0, 255) || 'Document.pdf'; }
export async function uploadDocument(userId: string, file: {
    originalname: string;
    buffer: Buffer;
}, replaceId: string | undefined, requestId: string) {
    const name = safeName(file.originalname);
    trace('upload.received', { filename: traceContent(name), bytes: file.buffer.length, replacement: Boolean(replaceId), targetDocumentId: replaceId });
    validPdf(file.buffer, name);
    trace('upload.validated', { bytes: file.buffer.length });
    const checksum = createHash('sha256').update(file.buffer).digest('hex');
    const reservation = await forUser(userId, async (tx, workspaceId) => {
        await lockWorkspace(tx, workspaceId);
        const { rows: [existing] } = await tx.query<{
            id: string;
            document_id: string;
            checksum: string;
            status: string;
        }>(`SELECT id,document_id,checksum,status FROM docground.versions WHERE upload_request_id=$1`, [requestId]);
        if (existing) {
            if (existing.checksum !== checksum || (replaceId && existing.document_id !== replaceId))
                throw conflict('This request ID is already used for a different upload.');
            if (existing.status === 'uploading')
                throw conflict('This upload is already in progress.');
            return { workspaceId, documentId: existing.document_id, versionId: existing.id, key: '', existing: true };
        }
        await consume(tx, workspaceId, 'upload', policy.uploadRequestsPerHour);
        const { rows: [usage] } = await tx.query<{
            bytes: string;
            documents: string;
        }>(`SELECT (SELECT coalesce(sum(byte_size),0) FROM docground.versions)::text AS bytes,(SELECT count(*) FROM docground.documents)::text AS documents`);
        if (Number(usage?.bytes ?? 0) + file.buffer.length > policy.workspaceBytes)
            throw new AppError(429, 'STORAGE_LIMIT', 'Workspace storage limit reached. Delete unused documents.');
        const documentId = replaceId ?? randomUUID();
        const versionId = randomUUID();
        let number = 1;
        if (replaceId) {
            const { rows: [doc] } = await tx.query<{
                status: string;
                pending_version_id: string | null;
            }>(`SELECT status,pending_version_id FROM docground.documents WHERE id=$1`, [replaceId]);
            if (!doc || doc.status === 'deleting')
                throw notFound();
            if (doc.pending_version_id || !['ready', 'partial'].includes(doc.status))
                throw conflict('Finish or restore the current document update before replacing it.');
            const { rows: [v] } = await tx.query<{
                number: number;
            }>(`SELECT coalesce(max(number),0)+1 AS number FROM docground.versions WHERE document_id=$1`, [documentId]);
            number = v?.number ?? 1;
        }
        else {
            if (Number(usage?.documents ?? 0) >= policy.maxDocuments)
                throw new AppError(429, 'DOCUMENT_LIMIT', 'Workspace document limit reached.');
            await tx.query(`INSERT INTO docground.documents(id,workspace_id,name,status) VALUES($1,$2,$3,'uploading')`, [documentId, workspaceId, name]);
        }
        const key = storageKey(workspaceId, documentId, versionId);
        await tx.query(`INSERT INTO docground.versions(id,workspace_id,document_id,number,storage_key,checksum,byte_size,status,upload_request_id) VALUES($1,$2,$3,$4,$5,$6,$7,'uploading',$8)`, [versionId, workspaceId, documentId, number, key, checksum, file.buffer.length, requestId]);
        await tx.query(`UPDATE docground.documents SET pending_version_id=$2,updated_at=now() WHERE id=$1`, [documentId, versionId]);
        // Reservation and expiry job are atomic. If the upload process crashes, the worker removes any orphan.
        await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind,available_at) VALUES($1,$2,$3,'expire_upload',now()+($4*interval '1 minute'))`, [workspaceId, documentId, versionId, policy.uploadExpiryMinutes]);
        return { workspaceId, documentId, versionId, key, existing: false };
    });
    trace('upload.reserved', { documentId: reservation.documentId, versionId: reservation.versionId, idempotent: reservation.existing });
    if (reservation.existing)
        return { documentId: reservation.documentId, versionId: reservation.versionId, status: 'accepted' };
    try {
        await traced('upload.storage_write', { documentId: reservation.documentId, versionId: reservation.versionId, bytes: file.buffer.length }, () => putFile(reservation.key, file.buffer));
    }
    catch {
        // Do not delete the reservation here: a timed-out remote write may still exist. Expiry will reconcile it.
        throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Upload could not be confirmed. Try again with a new upload; incomplete files are cleaned automatically.', true);
    }
    const accepted = await forUser(userId, async (tx, workspaceId) => {
        await lockWorkspace(tx, workspaceId);
        const { rows: [doc] } = await tx.query<{
            active_version_id: string | null;
            pending_version_id: string | null;
            status: string;
        }>(`SELECT active_version_id,pending_version_id,status FROM docground.documents WHERE id=$1`, [reservation.documentId]);
        const { rows: [version] } = await tx.query<{
            status: string;
        }>(`SELECT status FROM docground.versions WHERE id=$1`, [reservation.versionId]);
        if (!doc || doc.status === 'deleting' || doc.pending_version_id !== reservation.versionId || version?.status !== 'uploading')
            return false;
        if (doc.active_version_id) {
            // Cancel a same-version indexing repair before suspending the old source.
            await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE version_id=$1 AND kind='ingest' AND status IN ('queued','running')`,[doc.active_version_id]);
            await tx.query(`UPDATE docground.versions SET status='suspended' WHERE id=$1`, [doc.active_version_id]);
            await invalidateHistory(tx, workspaceId, reservation.documentId, 'replaced');
            await bumpRevision(tx, workspaceId);
        }
        await tx.query(`UPDATE docground.versions SET status='queued' WHERE id=$1`, [reservation.versionId]);
        await tx.query(`UPDATE docground.documents SET status=$2,updated_at=now() WHERE id=$1`, [reservation.documentId, doc.active_version_id ? 'updating' : 'processing']);
        await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest')`, [workspaceId, reservation.documentId, reservation.versionId]);
        return true;
    });
    if (!accepted)
        throw conflict('The document changed during upload. The incomplete upload will be removed.');
    trace('upload.queued', { documentId: reservation.documentId, versionId: reservation.versionId, replacement: Boolean(replaceId) });
    return { documentId: reservation.documentId, versionId: reservation.versionId, status: 'queued' };
}
/** Queue only missing vectors for the current partially indexed version.
 * Keep it searchable, preserve the file and chunk IDs, and coalesce retries. */
export async function retryIndex(userId:string,id:string){
    return forUser(userId,async(tx,ws)=>{
        await lockWorkspace(tx,ws);
        const {rows:[row]}=await tx.query<{versionId:string;missing:number;hasWarning:boolean}>(`SELECT v.id AS "versionId",(SELECT count(*)::int FROM docground.chunks c WHERE c.version_id=v.id AND c.embedding IS NULL) AS missing,EXISTS(SELECT 1 FROM jsonb_array_elements_text(v.warnings) w(value) WHERE w.value LIKE 'Semantic indexing is incomplete.%') AS "hasWarning" FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.id=d.active_version_id WHERE d.id=$1 AND d.status='partial' AND d.pending_version_id IS NULL AND v.status='partial' AND v.embedding_model=$2`,[id,activeModels.embedding]);
        if(!row||(row.missing<1&&!row.hasWarning))throw conflict('No missing AI index is available to retry. Check the document details.');
        const {rowCount}=await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest') ON CONFLICT DO NOTHING`,[ws,id,row.versionId]);
        if(rowCount)await tx.query('UPDATE docground.versions SET error_code=NULL WHERE id=$1',[row.versionId]);
        return {status:'partial',indexing:true};
    });
}
export async function retryDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    pending_version_id: string | null;
    active_version_id: string | null;
    status: string;
}>(`SELECT pending_version_id,active_version_id,status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status === 'deleting') {
    await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,kind) VALUES($1,$2,'purge') ON CONFLICT DO NOTHING`, [workspaceId, id]);
    return { status: 'deleting' };
} if (doc.status !== 'failed' || !doc.pending_version_id)
    throw conflict('Only a failed document can be retried.'); await tx.query(`UPDATE docground.versions SET status='queued',error_code=NULL WHERE id=$1 AND status='failed'`, [doc.pending_version_id]); await tx.query(`UPDATE docground.documents SET status=$2,updated_at=now() WHERE id=$1`, [id, doc.active_version_id ? 'updating' : 'processing']); await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest') ON CONFLICT DO NOTHING`, [workspaceId, id, doc.pending_version_id]); return { status: 'queued' }; }); }
export async function restoreDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    active_version_id: string | null;
    pending_version_id: string | null;
    status: string;
}>(`SELECT active_version_id,pending_version_id,status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status !== 'failed' || !doc.active_version_id || !doc.pending_version_id)
    throw conflict('No previous version can be restored.'); const { rows: [old] } = await tx.query<{
    status: string;
}>(`UPDATE docground.versions SET status=CASE WHEN jsonb_array_length(warnings)>0 THEN 'partial' ELSE 'ready' END WHERE id=$1 AND status='suspended' RETURNING status`, [doc.active_version_id]); if (!old)
    throw conflict('The previous version is unavailable.'); await tx.query(`UPDATE docground.documents SET pending_version_id=NULL,status=$2,updated_at=now() WHERE id=$1`, [id, old.status]); await bumpRevision(tx, workspaceId); return { status: old.status }; }); }
export async function deleteDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    status: string;
}>(`SELECT status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status !== 'deleting') {
    await invalidateHistory(tx, workspaceId, id, 'deleted');
    await tx.query(`UPDATE docground.documents SET status='deleting',active_version_id=NULL,pending_version_id=NULL,updated_at=now() WHERE id=$1`, [id]);
    await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE document_id=$1 AND kind='ingest' AND status IN ('queued','running')`, [id]);
    await bumpRevision(tx, workspaceId);
} await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,kind) VALUES($1,$2,'purge') ON CONFLICT DO NOTHING`, [workspaceId, id]); return { status: 'deleting' }; }); }
export async function authorizedFile(userId: string, id: string, versionId?: string) { return forUser(userId, async (tx) => { const { rows: [file] } = await tx.query<{
    name: string;
    key: string;
    size: string;
    versionId: string;
}>(`SELECT d.name,v.storage_key AS key,v.byte_size AS size,v.id AS "versionId" FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.document_id=d.id WHERE d.id=$1 AND ($2::uuid IS NULL OR v.id=$2) AND ((d.status IN ('ready','partial') AND v.id=d.active_version_id AND v.status IN ('ready','partial')) OR ($2::uuid IS NOT NULL AND d.status IN ('processing','updating','failed') AND v.id=d.pending_version_id AND v.status IN ('queued','extracting','embedding','indexing','failed') AND EXISTS(SELECT 1 FROM docground.jobs j WHERE j.workspace_id=d.workspace_id AND j.version_id=v.id AND j.kind='ingest')))`, [id, versionId ?? null]); if (!file)
    throw notFound(); return file; }); }
,'$3')} ORDER BY d.created_at DESC,d.id LIMIT $1`, [policy.maxDocuments,activeModels.embedding,activeModels.dimensions]); return rows; }); }
export async function getDocument(userId: string, id: string) { return forUser(userId, async (tx) => { const { rows: [doc] } = await tx.query<DocumentRow>(`${libraryQuery.replace('$MODEL$','$2').replace('$DIM$','$3')} WHERE d.id=$1`, [id,activeModels.embedding,activeModels.dimensions]); if (!doc)
    throw notFound(); return doc; }); }
export async function listVersions(userId: string, id: string) { return forUser(userId, async (tx) => { const { rowCount } = await tx.query('SELECT id FROM docground.documents WHERE id=$1 AND status<>\'deleting\'', [id]); if (!rowCount)
    throw notFound(); const { rows } = await tx.query('SELECT id,number,status,page_count AS "pageCount",warnings,created_at AS "createdAt" FROM docground.versions WHERE document_id=$1 ORDER BY number DESC', [id]); return rows; }); }
export function validPdf(bytes: Buffer, name: string) { if (bytes.length === 0 || bytes.length > policy.uploadBytes)
    throw new AppError(413, 'FILE_SIZE', `Upload a PDF between 1 byte and ${policy.uploadBytes / 1024 / 1024} MB.`); if (!/\.pdf$/i.test(name) || !bytes.subarray(0, 1024).includes(Buffer.from('%PDF-')))
    throw new AppError(415, 'UNSUPPORTED_FILE', 'Only valid PDF files are supported.'); }
function safeName(name: string) { return name.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069/\\]/g, '_').trim().slice(0, 255) || 'Document.pdf'; }
export async function uploadDocument(userId: string, file: {
    originalname: string;
    buffer: Buffer;
}, replaceId: string | undefined, requestId: string) {
    const name = safeName(file.originalname);
    trace('upload.received', { filename: traceContent(name), bytes: file.buffer.length, replacement: Boolean(replaceId), targetDocumentId: replaceId });
    validPdf(file.buffer, name);
    trace('upload.validated', { bytes: file.buffer.length });
    const checksum = createHash('sha256').update(file.buffer).digest('hex');
    const reservation = await forUser(userId, async (tx, workspaceId) => {
        await lockWorkspace(tx, workspaceId);
        const { rows: [existing] } = await tx.query<{
            id: string;
            document_id: string;
            checksum: string;
            status: string;
        }>(`SELECT id,document_id,checksum,status FROM docground.versions WHERE upload_request_id=$1`, [requestId]);
        if (existing) {
            if (existing.checksum !== checksum || (replaceId && existing.document_id !== replaceId))
                throw conflict('This request ID is already used for a different upload.');
            if (existing.status === 'uploading')
                throw conflict('This upload is already in progress.');
            return { workspaceId, documentId: existing.document_id, versionId: existing.id, key: '', existing: true };
        }
        await consume(tx, workspaceId, 'upload', policy.uploadRequestsPerHour);
        const { rows: [usage] } = await tx.query<{
            bytes: string;
            documents: string;
        }>(`SELECT (SELECT coalesce(sum(byte_size),0) FROM docground.versions)::text AS bytes,(SELECT count(*) FROM docground.documents)::text AS documents`);
        if (Number(usage?.bytes ?? 0) + file.buffer.length > policy.workspaceBytes)
            throw new AppError(429, 'STORAGE_LIMIT', 'Workspace storage limit reached. Delete unused documents.');
        const documentId = replaceId ?? randomUUID();
        const versionId = randomUUID();
        let number = 1;
        if (replaceId) {
            const { rows: [doc] } = await tx.query<{
                status: string;
                pending_version_id: string | null;
            }>(`SELECT status,pending_version_id FROM docground.documents WHERE id=$1`, [replaceId]);
            if (!doc || doc.status === 'deleting')
                throw notFound();
            if (doc.pending_version_id || !['ready', 'partial'].includes(doc.status))
                throw conflict('Finish or restore the current document update before replacing it.');
            const { rows: [v] } = await tx.query<{
                number: number;
            }>(`SELECT coalesce(max(number),0)+1 AS number FROM docground.versions WHERE document_id=$1`, [documentId]);
            number = v?.number ?? 1;
        }
        else {
            if (Number(usage?.documents ?? 0) >= policy.maxDocuments)
                throw new AppError(429, 'DOCUMENT_LIMIT', 'Workspace document limit reached.');
            await tx.query(`INSERT INTO docground.documents(id,workspace_id,name,status) VALUES($1,$2,$3,'uploading')`, [documentId, workspaceId, name]);
        }
        const key = storageKey(workspaceId, documentId, versionId);
        await tx.query(`INSERT INTO docground.versions(id,workspace_id,document_id,number,storage_key,checksum,byte_size,status,upload_request_id) VALUES($1,$2,$3,$4,$5,$6,$7,'uploading',$8)`, [versionId, workspaceId, documentId, number, key, checksum, file.buffer.length, requestId]);
        await tx.query(`UPDATE docground.documents SET pending_version_id=$2,updated_at=now() WHERE id=$1`, [documentId, versionId]);
        // Reservation and expiry job are atomic. If the upload process crashes, the worker removes any orphan.
        await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind,available_at) VALUES($1,$2,$3,'expire_upload',now()+($4*interval '1 minute'))`, [workspaceId, documentId, versionId, policy.uploadExpiryMinutes]);
        return { workspaceId, documentId, versionId, key, existing: false };
    });
    trace('upload.reserved', { documentId: reservation.documentId, versionId: reservation.versionId, idempotent: reservation.existing });
    if (reservation.existing)
        return { documentId: reservation.documentId, versionId: reservation.versionId, status: 'accepted' };
    try {
        await traced('upload.storage_write', { documentId: reservation.documentId, versionId: reservation.versionId, bytes: file.buffer.length }, () => putFile(reservation.key, file.buffer));
    }
    catch {
        // Do not delete the reservation here: a timed-out remote write may still exist. Expiry will reconcile it.
        throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Upload could not be confirmed. Try again with a new upload; incomplete files are cleaned automatically.', true);
    }
    const accepted = await forUser(userId, async (tx, workspaceId) => {
        await lockWorkspace(tx, workspaceId);
        const { rows: [doc] } = await tx.query<{
            active_version_id: string | null;
            pending_version_id: string | null;
            status: string;
        }>(`SELECT active_version_id,pending_version_id,status FROM docground.documents WHERE id=$1`, [reservation.documentId]);
        const { rows: [version] } = await tx.query<{
            status: string;
        }>(`SELECT status FROM docground.versions WHERE id=$1`, [reservation.versionId]);
        if (!doc || doc.status === 'deleting' || doc.pending_version_id !== reservation.versionId || version?.status !== 'uploading')
            return false;
        if (doc.active_version_id) {
            // Cancel a same-version indexing repair before suspending the old source.
            await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE version_id=$1 AND kind='ingest' AND status IN ('queued','running')`,[doc.active_version_id]);
            await tx.query(`UPDATE docground.versions SET status='suspended' WHERE id=$1`, [doc.active_version_id]);
            await invalidateHistory(tx, workspaceId, reservation.documentId, 'replaced');
            await bumpRevision(tx, workspaceId);
        }
        await tx.query(`UPDATE docground.versions SET status='queued' WHERE id=$1`, [reservation.versionId]);
        await tx.query(`UPDATE docground.documents SET status=$2,updated_at=now() WHERE id=$1`, [reservation.documentId, doc.active_version_id ? 'updating' : 'processing']);
        await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest')`, [workspaceId, reservation.documentId, reservation.versionId]);
        return true;
    });
    if (!accepted)
        throw conflict('The document changed during upload. The incomplete upload will be removed.');
    trace('upload.queued', { documentId: reservation.documentId, versionId: reservation.versionId, replacement: Boolean(replaceId) });
    return { documentId: reservation.documentId, versionId: reservation.versionId, status: 'queued' };
}
/** Queue only missing vectors for the current partially indexed version.
 * Keep it searchable, preserve the file and chunk IDs, and coalesce retries. */
export async function retryIndex(userId:string,id:string){
    return forUser(userId,async(tx,ws)=>{
        await lockWorkspace(tx,ws);
        const {rows:[row]}=await tx.query<{versionId:string;missing:number;hasWarning:boolean}>(`SELECT v.id AS "versionId",(SELECT count(*)::int FROM docground.chunks c WHERE c.version_id=v.id AND c.embedding IS NULL) AS missing,EXISTS(SELECT 1 FROM jsonb_array_elements_text(v.warnings) w(value) WHERE w.value LIKE 'Semantic indexing is incomplete.%') AS "hasWarning" FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.id=d.active_version_id WHERE d.id=$1 AND d.status='partial' AND d.pending_version_id IS NULL AND v.status='partial' AND v.embedding_model=$2`,[id,activeModels.embedding]);
        if(!row||(row.missing<1&&!row.hasWarning))throw conflict('No missing AI index is available to retry. Check the document details.');
        const {rowCount}=await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest') ON CONFLICT DO NOTHING`,[ws,id,row.versionId]);
        if(rowCount)await tx.query('UPDATE docground.versions SET error_code=NULL WHERE id=$1',[row.versionId]);
        return {status:'partial',indexing:true};
    });
}
export async function retryDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    pending_version_id: string | null;
    active_version_id: string | null;
    status: string;
}>(`SELECT pending_version_id,active_version_id,status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status === 'deleting') {
    await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,kind) VALUES($1,$2,'purge') ON CONFLICT DO NOTHING`, [workspaceId, id]);
    return { status: 'deleting' };
} if (doc.status !== 'failed' || !doc.pending_version_id)
    throw conflict('Only a failed document can be retried.'); await tx.query(`UPDATE docground.versions SET status='queued',error_code=NULL WHERE id=$1 AND status='failed'`, [doc.pending_version_id]); await tx.query(`UPDATE docground.documents SET status=$2,updated_at=now() WHERE id=$1`, [id, doc.active_version_id ? 'updating' : 'processing']); await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest') ON CONFLICT DO NOTHING`, [workspaceId, id, doc.pending_version_id]); return { status: 'queued' }; }); }
export async function restoreDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    active_version_id: string | null;
    pending_version_id: string | null;
    status: string;
}>(`SELECT active_version_id,pending_version_id,status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status !== 'failed' || !doc.active_version_id || !doc.pending_version_id)
    throw conflict('No previous version can be restored.'); const { rows: [old] } = await tx.query<{
    status: string;
}>(`UPDATE docground.versions SET status=CASE WHEN jsonb_array_length(warnings)>0 THEN 'partial' ELSE 'ready' END WHERE id=$1 AND status='suspended' RETURNING status`, [doc.active_version_id]); if (!old)
    throw conflict('The previous version is unavailable.'); await tx.query(`UPDATE docground.documents SET pending_version_id=NULL,status=$2,updated_at=now() WHERE id=$1`, [id, old.status]); await bumpRevision(tx, workspaceId); return { status: old.status }; }); }
export async function deleteDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    status: string;
}>(`SELECT status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status !== 'deleting') {
    await invalidateHistory(tx, workspaceId, id, 'deleted');
    await tx.query(`UPDATE docground.documents SET status='deleting',active_version_id=NULL,pending_version_id=NULL,updated_at=now() WHERE id=$1`, [id]);
    await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE document_id=$1 AND kind='ingest' AND status IN ('queued','running')`, [id]);
    await bumpRevision(tx, workspaceId);
} await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,kind) VALUES($1,$2,'purge') ON CONFLICT DO NOTHING`, [workspaceId, id]); return { status: 'deleting' }; }); }
export async function authorizedFile(userId: string, id: string, versionId?: string) { return forUser(userId, async (tx) => { const { rows: [file] } = await tx.query<{
    name: string;
    key: string;
    size: string;
    versionId: string;
}>(`SELECT d.name,v.storage_key AS key,v.byte_size AS size,v.id AS "versionId" FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.document_id=d.id WHERE d.id=$1 AND ($2::uuid IS NULL OR v.id=$2) AND ((d.status IN ('ready','partial') AND v.id=d.active_version_id AND v.status IN ('ready','partial')) OR ($2::uuid IS NOT NULL AND d.status IN ('processing','updating','failed') AND v.id=d.pending_version_id AND v.status IN ('queued','extracting','embedding','indexing','failed') AND EXISTS(SELECT 1 FROM docground.jobs j WHERE j.workspace_id=d.workspace_id AND j.version_id=v.id AND j.kind='ingest')))`, [id, versionId ?? null]); if (!file)
    throw notFound(); return file; }); }
,'$2').replace('$DIM} WHERE d.id=$1`, [id,activeModels.embedding,activeModels.dimensions]); if (!doc)
    throw notFound(); return doc; }); }
export async function listVersions(userId: string, id: string) { return forUser(userId, async (tx) => { const { rowCount } = await tx.query('SELECT id FROM docground.documents WHERE id=$1 AND status<>\'deleting\'', [id]); if (!rowCount)
    throw notFound(); const { rows } = await tx.query('SELECT id,number,status,page_count AS "pageCount",warnings,created_at AS "createdAt" FROM docground.versions WHERE document_id=$1 ORDER BY number DESC', [id]); return rows; }); }
export function validPdf(bytes: Buffer, name: string) { if (bytes.length === 0 || bytes.length > policy.uploadBytes)
    throw new AppError(413, 'FILE_SIZE', `Upload a PDF between 1 byte and ${policy.uploadBytes / 1024 / 1024} MB.`); if (!/\.pdf$/i.test(name) || !bytes.subarray(0, 1024).includes(Buffer.from('%PDF-')))
    throw new AppError(415, 'UNSUPPORTED_FILE', 'Only valid PDF files are supported.'); }
function safeName(name: string) { return name.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069/\\]/g, '_').trim().slice(0, 255) || 'Document.pdf'; }
export async function uploadDocument(userId: string, file: {
    originalname: string;
    buffer: Buffer;
}, replaceId: string | undefined, requestId: string) {
    const name = safeName(file.originalname);
    trace('upload.received', { filename: traceContent(name), bytes: file.buffer.length, replacement: Boolean(replaceId), targetDocumentId: replaceId });
    validPdf(file.buffer, name);
    trace('upload.validated', { bytes: file.buffer.length });
    const checksum = createHash('sha256').update(file.buffer).digest('hex');
    const reservation = await forUser(userId, async (tx, workspaceId) => {
        await lockWorkspace(tx, workspaceId);
        const { rows: [existing] } = await tx.query<{
            id: string;
            document_id: string;
            checksum: string;
            status: string;
        }>(`SELECT id,document_id,checksum,status FROM docground.versions WHERE upload_request_id=$1`, [requestId]);
        if (existing) {
            if (existing.checksum !== checksum || (replaceId && existing.document_id !== replaceId))
                throw conflict('This request ID is already used for a different upload.');
            if (existing.status === 'uploading')
                throw conflict('This upload is already in progress.');
            return { workspaceId, documentId: existing.document_id, versionId: existing.id, key: '', existing: true };
        }
        await consume(tx, workspaceId, 'upload', policy.uploadRequestsPerHour);
        const { rows: [usage] } = await tx.query<{
            bytes: string;
            documents: string;
        }>(`SELECT (SELECT coalesce(sum(byte_size),0) FROM docground.versions)::text AS bytes,(SELECT count(*) FROM docground.documents)::text AS documents`);
        if (Number(usage?.bytes ?? 0) + file.buffer.length > policy.workspaceBytes)
            throw new AppError(429, 'STORAGE_LIMIT', 'Workspace storage limit reached. Delete unused documents.');
        const documentId = replaceId ?? randomUUID();
        const versionId = randomUUID();
        let number = 1;
        if (replaceId) {
            const { rows: [doc] } = await tx.query<{
                status: string;
                pending_version_id: string | null;
            }>(`SELECT status,pending_version_id FROM docground.documents WHERE id=$1`, [replaceId]);
            if (!doc || doc.status === 'deleting')
                throw notFound();
            if (doc.pending_version_id || !['ready', 'partial'].includes(doc.status))
                throw conflict('Finish or restore the current document update before replacing it.');
            const { rows: [v] } = await tx.query<{
                number: number;
            }>(`SELECT coalesce(max(number),0)+1 AS number FROM docground.versions WHERE document_id=$1`, [documentId]);
            number = v?.number ?? 1;
        }
        else {
            if (Number(usage?.documents ?? 0) >= policy.maxDocuments)
                throw new AppError(429, 'DOCUMENT_LIMIT', 'Workspace document limit reached.');
            await tx.query(`INSERT INTO docground.documents(id,workspace_id,name,status) VALUES($1,$2,$3,'uploading')`, [documentId, workspaceId, name]);
        }
        const key = storageKey(workspaceId, documentId, versionId);
        await tx.query(`INSERT INTO docground.versions(id,workspace_id,document_id,number,storage_key,checksum,byte_size,status,upload_request_id) VALUES($1,$2,$3,$4,$5,$6,$7,'uploading',$8)`, [versionId, workspaceId, documentId, number, key, checksum, file.buffer.length, requestId]);
        await tx.query(`UPDATE docground.documents SET pending_version_id=$2,updated_at=now() WHERE id=$1`, [documentId, versionId]);
        // Reservation and expiry job are atomic. If the upload process crashes, the worker removes any orphan.
        await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind,available_at) VALUES($1,$2,$3,'expire_upload',now()+($4*interval '1 minute'))`, [workspaceId, documentId, versionId, policy.uploadExpiryMinutes]);
        return { workspaceId, documentId, versionId, key, existing: false };
    });
    trace('upload.reserved', { documentId: reservation.documentId, versionId: reservation.versionId, idempotent: reservation.existing });
    if (reservation.existing)
        return { documentId: reservation.documentId, versionId: reservation.versionId, status: 'accepted' };
    try {
        await traced('upload.storage_write', { documentId: reservation.documentId, versionId: reservation.versionId, bytes: file.buffer.length }, () => putFile(reservation.key, file.buffer));
    }
    catch {
        // Do not delete the reservation here: a timed-out remote write may still exist. Expiry will reconcile it.
        throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Upload could not be confirmed. Try again with a new upload; incomplete files are cleaned automatically.', true);
    }
    const accepted = await forUser(userId, async (tx, workspaceId) => {
        await lockWorkspace(tx, workspaceId);
        const { rows: [doc] } = await tx.query<{
            active_version_id: string | null;
            pending_version_id: string | null;
            status: string;
        }>(`SELECT active_version_id,pending_version_id,status FROM docground.documents WHERE id=$1`, [reservation.documentId]);
        const { rows: [version] } = await tx.query<{
            status: string;
        }>(`SELECT status FROM docground.versions WHERE id=$1`, [reservation.versionId]);
        if (!doc || doc.status === 'deleting' || doc.pending_version_id !== reservation.versionId || version?.status !== 'uploading')
            return false;
        if (doc.active_version_id) {
            // Cancel a same-version indexing repair before suspending the old source.
            await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE version_id=$1 AND kind='ingest' AND status IN ('queued','running')`,[doc.active_version_id]);
            await tx.query(`UPDATE docground.versions SET status='suspended' WHERE id=$1`, [doc.active_version_id]);
            await invalidateHistory(tx, workspaceId, reservation.documentId, 'replaced');
            await bumpRevision(tx, workspaceId);
        }
        await tx.query(`UPDATE docground.versions SET status='queued' WHERE id=$1`, [reservation.versionId]);
        await tx.query(`UPDATE docground.documents SET status=$2,updated_at=now() WHERE id=$1`, [reservation.documentId, doc.active_version_id ? 'updating' : 'processing']);
        await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest')`, [workspaceId, reservation.documentId, reservation.versionId]);
        return true;
    });
    if (!accepted)
        throw conflict('The document changed during upload. The incomplete upload will be removed.');
    trace('upload.queued', { documentId: reservation.documentId, versionId: reservation.versionId, replacement: Boolean(replaceId) });
    return { documentId: reservation.documentId, versionId: reservation.versionId, status: 'queued' };
}
/** Queue only missing vectors for the current partially indexed version.
 * Keep it searchable, preserve the file and chunk IDs, and coalesce retries. */
export async function retryIndex(userId:string,id:string){
    return forUser(userId,async(tx,ws)=>{
        await lockWorkspace(tx,ws);
        const {rows:[row]}=await tx.query<{versionId:string;missing:number;hasWarning:boolean}>(`SELECT v.id AS "versionId",(SELECT count(*)::int FROM docground.chunks c WHERE c.version_id=v.id AND c.embedding IS NULL) AS missing,EXISTS(SELECT 1 FROM jsonb_array_elements_text(v.warnings) w(value) WHERE w.value LIKE 'Semantic indexing is incomplete.%') AS "hasWarning" FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.id=d.active_version_id WHERE d.id=$1 AND d.status='partial' AND d.pending_version_id IS NULL AND v.status='partial' AND v.embedding_model=$2`,[id,activeModels.embedding]);
        if(!row||(row.missing<1&&!row.hasWarning))throw conflict('No missing AI index is available to retry. Check the document details.');
        const {rowCount}=await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest') ON CONFLICT DO NOTHING`,[ws,id,row.versionId]);
        if(rowCount)await tx.query('UPDATE docground.versions SET error_code=NULL WHERE id=$1',[row.versionId]);
        return {status:'partial',indexing:true};
    });
}
export async function retryDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    pending_version_id: string | null;
    active_version_id: string | null;
    status: string;
}>(`SELECT pending_version_id,active_version_id,status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status === 'deleting') {
    await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,kind) VALUES($1,$2,'purge') ON CONFLICT DO NOTHING`, [workspaceId, id]);
    return { status: 'deleting' };
} if (doc.status !== 'failed' || !doc.pending_version_id)
    throw conflict('Only a failed document can be retried.'); await tx.query(`UPDATE docground.versions SET status='queued',error_code=NULL WHERE id=$1 AND status='failed'`, [doc.pending_version_id]); await tx.query(`UPDATE docground.documents SET status=$2,updated_at=now() WHERE id=$1`, [id, doc.active_version_id ? 'updating' : 'processing']); await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest') ON CONFLICT DO NOTHING`, [workspaceId, id, doc.pending_version_id]); return { status: 'queued' }; }); }
export async function restoreDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    active_version_id: string | null;
    pending_version_id: string | null;
    status: string;
}>(`SELECT active_version_id,pending_version_id,status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status !== 'failed' || !doc.active_version_id || !doc.pending_version_id)
    throw conflict('No previous version can be restored.'); const { rows: [old] } = await tx.query<{
    status: string;
}>(`UPDATE docground.versions SET status=CASE WHEN jsonb_array_length(warnings)>0 THEN 'partial' ELSE 'ready' END WHERE id=$1 AND status='suspended' RETURNING status`, [doc.active_version_id]); if (!old)
    throw conflict('The previous version is unavailable.'); await tx.query(`UPDATE docground.documents SET pending_version_id=NULL,status=$2,updated_at=now() WHERE id=$1`, [id, old.status]); await bumpRevision(tx, workspaceId); return { status: old.status }; }); }
export async function deleteDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    status: string;
}>(`SELECT status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status !== 'deleting') {
    await invalidateHistory(tx, workspaceId, id, 'deleted');
    await tx.query(`UPDATE docground.documents SET status='deleting',active_version_id=NULL,pending_version_id=NULL,updated_at=now() WHERE id=$1`, [id]);
    await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE document_id=$1 AND kind='ingest' AND status IN ('queued','running')`, [id]);
    await bumpRevision(tx, workspaceId);
} await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,kind) VALUES($1,$2,'purge') ON CONFLICT DO NOTHING`, [workspaceId, id]); return { status: 'deleting' }; }); }
export async function authorizedFile(userId: string, id: string, versionId?: string) { return forUser(userId, async (tx) => { const { rows: [file] } = await tx.query<{
    name: string;
    key: string;
    size: string;
    versionId: string;
}>(`SELECT d.name,v.storage_key AS key,v.byte_size AS size,v.id AS "versionId" FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.document_id=d.id WHERE d.id=$1 AND ($2::uuid IS NULL OR v.id=$2) AND ((d.status IN ('ready','partial') AND v.id=d.active_version_id AND v.status IN ('ready','partial')) OR ($2::uuid IS NOT NULL AND d.status IN ('processing','updating','failed') AND v.id=d.pending_version_id AND v.status IN ('queued','extracting','embedding','indexing','failed') AND EXISTS(SELECT 1 FROM docground.jobs j WHERE j.workspace_id=d.workspace_id AND j.version_id=v.id AND j.kind='ingest')))`, [id, versionId ?? null]); if (!file)
    throw notFound(); return file; }); }
,'$2').replace('$DIM} ORDER BY d.created_at DESC,d.id LIMIT $1`, [policy.maxDocuments,activeModels.embedding,activeModels.dimensions]); return rows; }); }
export async function getDocument(userId: string, id: string) { return forUser(userId, async (tx) => { const { rows: [doc] } = await tx.query<DocumentRow>(`${libraryQuery.replace('$MODEL$','$2').replace('$DIM$','$3')} WHERE d.id=$1`, [id,activeModels.embedding,activeModels.dimensions]); if (!doc)
    throw notFound(); return doc; }); }
export async function listVersions(userId: string, id: string) { return forUser(userId, async (tx) => { const { rowCount } = await tx.query('SELECT id FROM docground.documents WHERE id=$1 AND status<>\'deleting\'', [id]); if (!rowCount)
    throw notFound(); const { rows } = await tx.query('SELECT id,number,status,page_count AS "pageCount",warnings,created_at AS "createdAt" FROM docground.versions WHERE document_id=$1 ORDER BY number DESC', [id]); return rows; }); }
export function validPdf(bytes: Buffer, name: string) { if (bytes.length === 0 || bytes.length > policy.uploadBytes)
    throw new AppError(413, 'FILE_SIZE', `Upload a PDF between 1 byte and ${policy.uploadBytes / 1024 / 1024} MB.`); if (!/\.pdf$/i.test(name) || !bytes.subarray(0, 1024).includes(Buffer.from('%PDF-')))
    throw new AppError(415, 'UNSUPPORTED_FILE', 'Only valid PDF files are supported.'); }
function safeName(name: string) { return name.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069/\\]/g, '_').trim().slice(0, 255) || 'Document.pdf'; }
export async function uploadDocument(userId: string, file: {
    originalname: string;
    buffer: Buffer;
}, replaceId: string | undefined, requestId: string) {
    const name = safeName(file.originalname);
    trace('upload.received', { filename: traceContent(name), bytes: file.buffer.length, replacement: Boolean(replaceId), targetDocumentId: replaceId });
    validPdf(file.buffer, name);
    trace('upload.validated', { bytes: file.buffer.length });
    const checksum = createHash('sha256').update(file.buffer).digest('hex');
    const reservation = await forUser(userId, async (tx, workspaceId) => {
        await lockWorkspace(tx, workspaceId);
        const { rows: [existing] } = await tx.query<{
            id: string;
            document_id: string;
            checksum: string;
            status: string;
        }>(`SELECT id,document_id,checksum,status FROM docground.versions WHERE upload_request_id=$1`, [requestId]);
        if (existing) {
            if (existing.checksum !== checksum || (replaceId && existing.document_id !== replaceId))
                throw conflict('This request ID is already used for a different upload.');
            if (existing.status === 'uploading')
                throw conflict('This upload is already in progress.');
            return { workspaceId, documentId: existing.document_id, versionId: existing.id, key: '', existing: true };
        }
        await consume(tx, workspaceId, 'upload', policy.uploadRequestsPerHour);
        const { rows: [usage] } = await tx.query<{
            bytes: string;
            documents: string;
        }>(`SELECT (SELECT coalesce(sum(byte_size),0) FROM docground.versions)::text AS bytes,(SELECT count(*) FROM docground.documents)::text AS documents`);
        if (Number(usage?.bytes ?? 0) + file.buffer.length > policy.workspaceBytes)
            throw new AppError(429, 'STORAGE_LIMIT', 'Workspace storage limit reached. Delete unused documents.');
        const documentId = replaceId ?? randomUUID();
        const versionId = randomUUID();
        let number = 1;
        if (replaceId) {
            const { rows: [doc] } = await tx.query<{
                status: string;
                pending_version_id: string | null;
            }>(`SELECT status,pending_version_id FROM docground.documents WHERE id=$1`, [replaceId]);
            if (!doc || doc.status === 'deleting')
                throw notFound();
            if (doc.pending_version_id || !['ready', 'partial'].includes(doc.status))
                throw conflict('Finish or restore the current document update before replacing it.');
            const { rows: [v] } = await tx.query<{
                number: number;
            }>(`SELECT coalesce(max(number),0)+1 AS number FROM docground.versions WHERE document_id=$1`, [documentId]);
            number = v?.number ?? 1;
        }
        else {
            if (Number(usage?.documents ?? 0) >= policy.maxDocuments)
                throw new AppError(429, 'DOCUMENT_LIMIT', 'Workspace document limit reached.');
            await tx.query(`INSERT INTO docground.documents(id,workspace_id,name,status) VALUES($1,$2,$3,'uploading')`, [documentId, workspaceId, name]);
        }
        const key = storageKey(workspaceId, documentId, versionId);
        await tx.query(`INSERT INTO docground.versions(id,workspace_id,document_id,number,storage_key,checksum,byte_size,status,upload_request_id) VALUES($1,$2,$3,$4,$5,$6,$7,'uploading',$8)`, [versionId, workspaceId, documentId, number, key, checksum, file.buffer.length, requestId]);
        await tx.query(`UPDATE docground.documents SET pending_version_id=$2,updated_at=now() WHERE id=$1`, [documentId, versionId]);
        // Reservation and expiry job are atomic. If the upload process crashes, the worker removes any orphan.
        await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind,available_at) VALUES($1,$2,$3,'expire_upload',now()+($4*interval '1 minute'))`, [workspaceId, documentId, versionId, policy.uploadExpiryMinutes]);
        return { workspaceId, documentId, versionId, key, existing: false };
    });
    trace('upload.reserved', { documentId: reservation.documentId, versionId: reservation.versionId, idempotent: reservation.existing });
    if (reservation.existing)
        return { documentId: reservation.documentId, versionId: reservation.versionId, status: 'accepted' };
    try {
        await traced('upload.storage_write', { documentId: reservation.documentId, versionId: reservation.versionId, bytes: file.buffer.length }, () => putFile(reservation.key, file.buffer));
    }
    catch {
        // Do not delete the reservation here: a timed-out remote write may still exist. Expiry will reconcile it.
        throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Upload could not be confirmed. Try again with a new upload; incomplete files are cleaned automatically.', true);
    }
    const accepted = await forUser(userId, async (tx, workspaceId) => {
        await lockWorkspace(tx, workspaceId);
        const { rows: [doc] } = await tx.query<{
            active_version_id: string | null;
            pending_version_id: string | null;
            status: string;
        }>(`SELECT active_version_id,pending_version_id,status FROM docground.documents WHERE id=$1`, [reservation.documentId]);
        const { rows: [version] } = await tx.query<{
            status: string;
        }>(`SELECT status FROM docground.versions WHERE id=$1`, [reservation.versionId]);
        if (!doc || doc.status === 'deleting' || doc.pending_version_id !== reservation.versionId || version?.status !== 'uploading')
            return false;
        if (doc.active_version_id) {
            // Cancel a same-version indexing repair before suspending the old source.
            await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE version_id=$1 AND kind='ingest' AND status IN ('queued','running')`,[doc.active_version_id]);
            await tx.query(`UPDATE docground.versions SET status='suspended' WHERE id=$1`, [doc.active_version_id]);
            await invalidateHistory(tx, workspaceId, reservation.documentId, 'replaced');
            await bumpRevision(tx, workspaceId);
        }
        await tx.query(`UPDATE docground.versions SET status='queued' WHERE id=$1`, [reservation.versionId]);
        await tx.query(`UPDATE docground.documents SET status=$2,updated_at=now() WHERE id=$1`, [reservation.documentId, doc.active_version_id ? 'updating' : 'processing']);
        await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest')`, [workspaceId, reservation.documentId, reservation.versionId]);
        return true;
    });
    if (!accepted)
        throw conflict('The document changed during upload. The incomplete upload will be removed.');
    trace('upload.queued', { documentId: reservation.documentId, versionId: reservation.versionId, replacement: Boolean(replaceId) });
    return { documentId: reservation.documentId, versionId: reservation.versionId, status: 'queued' };
}
/** Queue only missing vectors for the current partially indexed version.
 * Keep it searchable, preserve the file and chunk IDs, and coalesce retries. */
export async function retryIndex(userId:string,id:string){
    return forUser(userId,async(tx,ws)=>{
        await lockWorkspace(tx,ws);
        const {rows:[row]}=await tx.query<{versionId:string;missing:number;hasWarning:boolean}>(`SELECT v.id AS "versionId",(SELECT count(*)::int FROM docground.chunks c WHERE c.version_id=v.id AND c.embedding IS NULL) AS missing,EXISTS(SELECT 1 FROM jsonb_array_elements_text(v.warnings) w(value) WHERE w.value LIKE 'Semantic indexing is incomplete.%') AS "hasWarning" FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.id=d.active_version_id WHERE d.id=$1 AND d.status='partial' AND d.pending_version_id IS NULL AND v.status='partial' AND v.embedding_model=$2`,[id,activeModels.embedding]);
        if(!row||(row.missing<1&&!row.hasWarning))throw conflict('No missing AI index is available to retry. Check the document details.');
        const {rowCount}=await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest') ON CONFLICT DO NOTHING`,[ws,id,row.versionId]);
        if(rowCount)await tx.query('UPDATE docground.versions SET error_code=NULL WHERE id=$1',[row.versionId]);
        return {status:'partial',indexing:true};
    });
}
export async function retryDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    pending_version_id: string | null;
    active_version_id: string | null;
    status: string;
}>(`SELECT pending_version_id,active_version_id,status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status === 'deleting') {
    await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,kind) VALUES($1,$2,'purge') ON CONFLICT DO NOTHING`, [workspaceId, id]);
    return { status: 'deleting' };
} if (doc.status !== 'failed' || !doc.pending_version_id)
    throw conflict('Only a failed document can be retried.'); await tx.query(`UPDATE docground.versions SET status='queued',error_code=NULL WHERE id=$1 AND status='failed'`, [doc.pending_version_id]); await tx.query(`UPDATE docground.documents SET status=$2,updated_at=now() WHERE id=$1`, [id, doc.active_version_id ? 'updating' : 'processing']); await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest') ON CONFLICT DO NOTHING`, [workspaceId, id, doc.pending_version_id]); return { status: 'queued' }; }); }
export async function restoreDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    active_version_id: string | null;
    pending_version_id: string | null;
    status: string;
}>(`SELECT active_version_id,pending_version_id,status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status !== 'failed' || !doc.active_version_id || !doc.pending_version_id)
    throw conflict('No previous version can be restored.'); const { rows: [old] } = await tx.query<{
    status: string;
}>(`UPDATE docground.versions SET status=CASE WHEN jsonb_array_length(warnings)>0 THEN 'partial' ELSE 'ready' END WHERE id=$1 AND status='suspended' RETURNING status`, [doc.active_version_id]); if (!old)
    throw conflict('The previous version is unavailable.'); await tx.query(`UPDATE docground.documents SET pending_version_id=NULL,status=$2,updated_at=now() WHERE id=$1`, [id, old.status]); await bumpRevision(tx, workspaceId); return { status: old.status }; }); }
export async function deleteDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    status: string;
}>(`SELECT status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status !== 'deleting') {
    await invalidateHistory(tx, workspaceId, id, 'deleted');
    await tx.query(`UPDATE docground.documents SET status='deleting',active_version_id=NULL,pending_version_id=NULL,updated_at=now() WHERE id=$1`, [id]);
    await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE document_id=$1 AND kind='ingest' AND status IN ('queued','running')`, [id]);
    await bumpRevision(tx, workspaceId);
} await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,kind) VALUES($1,$2,'purge') ON CONFLICT DO NOTHING`, [workspaceId, id]); return { status: 'deleting' }; }); }
export async function authorizedFile(userId: string, id: string, versionId?: string) { return forUser(userId, async (tx) => { const { rows: [file] } = await tx.query<{
    name: string;
    key: string;
    size: string;
    versionId: string;
}>(`SELECT d.name,v.storage_key AS key,v.byte_size AS size,v.id AS "versionId" FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.document_id=d.id WHERE d.id=$1 AND ($2::uuid IS NULL OR v.id=$2) AND ((d.status IN ('ready','partial') AND v.id=d.active_version_id AND v.status IN ('ready','partial')) OR ($2::uuid IS NOT NULL AND d.status IN ('processing','updating','failed') AND v.id=d.pending_version_id AND v.status IN ('queued','extracting','embedding','indexing','failed') AND EXISTS(SELECT 1 FROM docground.jobs j WHERE j.workspace_id=d.workspace_id AND j.version_id=v.id AND j.kind='ingest')))`, [id, versionId ?? null]); if (!file)
    throw notFound(); return file; }); }
,'$3')} ORDER BY d.created_at DESC,d.id LIMIT $1`, [policy.maxDocuments,activeModels.embedding,activeModels.dimensions]); return rows; }); }
export async function getDocument(userId: string, id: string) { return forUser(userId, async (tx) => { const { rows: [doc] } = await tx.query<DocumentRow>(`${libraryQuery.replace('$MODEL$','$2').replace('$DIM$','$3')} WHERE d.id=$1`, [id,activeModels.embedding,activeModels.dimensions]); if (!doc)
    throw notFound(); return doc; }); }
export async function listVersions(userId: string, id: string) { return forUser(userId, async (tx) => { const { rowCount } = await tx.query('SELECT id FROM docground.documents WHERE id=$1 AND status<>\'deleting\'', [id]); if (!rowCount)
    throw notFound(); const { rows } = await tx.query('SELECT id,number,status,page_count AS "pageCount",warnings,created_at AS "createdAt" FROM docground.versions WHERE document_id=$1 ORDER BY number DESC', [id]); return rows; }); }
export function validPdf(bytes: Buffer, name: string) { if (bytes.length === 0 || bytes.length > policy.uploadBytes)
    throw new AppError(413, 'FILE_SIZE', `Upload a PDF between 1 byte and ${policy.uploadBytes / 1024 / 1024} MB.`); if (!/\.pdf$/i.test(name) || !bytes.subarray(0, 1024).includes(Buffer.from('%PDF-')))
    throw new AppError(415, 'UNSUPPORTED_FILE', 'Only valid PDF files are supported.'); }
function safeName(name: string) { return name.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069/\\]/g, '_').trim().slice(0, 255) || 'Document.pdf'; }
export async function uploadDocument(userId: string, file: {
    originalname: string;
    buffer: Buffer;
}, replaceId: string | undefined, requestId: string) {
    const name = safeName(file.originalname);
    trace('upload.received', { filename: traceContent(name), bytes: file.buffer.length, replacement: Boolean(replaceId), targetDocumentId: replaceId });
    validPdf(file.buffer, name);
    trace('upload.validated', { bytes: file.buffer.length });
    const checksum = createHash('sha256').update(file.buffer).digest('hex');
    const reservation = await forUser(userId, async (tx, workspaceId) => {
        await lockWorkspace(tx, workspaceId);
        const { rows: [existing] } = await tx.query<{
            id: string;
            document_id: string;
            checksum: string;
            status: string;
        }>(`SELECT id,document_id,checksum,status FROM docground.versions WHERE upload_request_id=$1`, [requestId]);
        if (existing) {
            if (existing.checksum !== checksum || (replaceId && existing.document_id !== replaceId))
                throw conflict('This request ID is already used for a different upload.');
            if (existing.status === 'uploading')
                throw conflict('This upload is already in progress.');
            return { workspaceId, documentId: existing.document_id, versionId: existing.id, key: '', existing: true };
        }
        await consume(tx, workspaceId, 'upload', policy.uploadRequestsPerHour);
        const { rows: [usage] } = await tx.query<{
            bytes: string;
            documents: string;
        }>(`SELECT (SELECT coalesce(sum(byte_size),0) FROM docground.versions)::text AS bytes,(SELECT count(*) FROM docground.documents)::text AS documents`);
        if (Number(usage?.bytes ?? 0) + file.buffer.length > policy.workspaceBytes)
            throw new AppError(429, 'STORAGE_LIMIT', 'Workspace storage limit reached. Delete unused documents.');
        const documentId = replaceId ?? randomUUID();
        const versionId = randomUUID();
        let number = 1;
        if (replaceId) {
            const { rows: [doc] } = await tx.query<{
                status: string;
                pending_version_id: string | null;
            }>(`SELECT status,pending_version_id FROM docground.documents WHERE id=$1`, [replaceId]);
            if (!doc || doc.status === 'deleting')
                throw notFound();
            if (doc.pending_version_id || !['ready', 'partial'].includes(doc.status))
                throw conflict('Finish or restore the current document update before replacing it.');
            const { rows: [v] } = await tx.query<{
                number: number;
            }>(`SELECT coalesce(max(number),0)+1 AS number FROM docground.versions WHERE document_id=$1`, [documentId]);
            number = v?.number ?? 1;
        }
        else {
            if (Number(usage?.documents ?? 0) >= policy.maxDocuments)
                throw new AppError(429, 'DOCUMENT_LIMIT', 'Workspace document limit reached.');
            await tx.query(`INSERT INTO docground.documents(id,workspace_id,name,status) VALUES($1,$2,$3,'uploading')`, [documentId, workspaceId, name]);
        }
        const key = storageKey(workspaceId, documentId, versionId);
        await tx.query(`INSERT INTO docground.versions(id,workspace_id,document_id,number,storage_key,checksum,byte_size,status,upload_request_id) VALUES($1,$2,$3,$4,$5,$6,$7,'uploading',$8)`, [versionId, workspaceId, documentId, number, key, checksum, file.buffer.length, requestId]);
        await tx.query(`UPDATE docground.documents SET pending_version_id=$2,updated_at=now() WHERE id=$1`, [documentId, versionId]);
        // Reservation and expiry job are atomic. If the upload process crashes, the worker removes any orphan.
        await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind,available_at) VALUES($1,$2,$3,'expire_upload',now()+($4*interval '1 minute'))`, [workspaceId, documentId, versionId, policy.uploadExpiryMinutes]);
        return { workspaceId, documentId, versionId, key, existing: false };
    });
    trace('upload.reserved', { documentId: reservation.documentId, versionId: reservation.versionId, idempotent: reservation.existing });
    if (reservation.existing)
        return { documentId: reservation.documentId, versionId: reservation.versionId, status: 'accepted' };
    try {
        await traced('upload.storage_write', { documentId: reservation.documentId, versionId: reservation.versionId, bytes: file.buffer.length }, () => putFile(reservation.key, file.buffer));
    }
    catch {
        // Do not delete the reservation here: a timed-out remote write may still exist. Expiry will reconcile it.
        throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Upload could not be confirmed. Try again with a new upload; incomplete files are cleaned automatically.', true);
    }
    const accepted = await forUser(userId, async (tx, workspaceId) => {
        await lockWorkspace(tx, workspaceId);
        const { rows: [doc] } = await tx.query<{
            active_version_id: string | null;
            pending_version_id: string | null;
            status: string;
        }>(`SELECT active_version_id,pending_version_id,status FROM docground.documents WHERE id=$1`, [reservation.documentId]);
        const { rows: [version] } = await tx.query<{
            status: string;
        }>(`SELECT status FROM docground.versions WHERE id=$1`, [reservation.versionId]);
        if (!doc || doc.status === 'deleting' || doc.pending_version_id !== reservation.versionId || version?.status !== 'uploading')
            return false;
        if (doc.active_version_id) {
            // Cancel a same-version indexing repair before suspending the old source.
            await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE version_id=$1 AND kind='ingest' AND status IN ('queued','running')`,[doc.active_version_id]);
            await tx.query(`UPDATE docground.versions SET status='suspended' WHERE id=$1`, [doc.active_version_id]);
            await invalidateHistory(tx, workspaceId, reservation.documentId, 'replaced');
            await bumpRevision(tx, workspaceId);
        }
        await tx.query(`UPDATE docground.versions SET status='queued' WHERE id=$1`, [reservation.versionId]);
        await tx.query(`UPDATE docground.documents SET status=$2,updated_at=now() WHERE id=$1`, [reservation.documentId, doc.active_version_id ? 'updating' : 'processing']);
        await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest')`, [workspaceId, reservation.documentId, reservation.versionId]);
        return true;
    });
    if (!accepted)
        throw conflict('The document changed during upload. The incomplete upload will be removed.');
    trace('upload.queued', { documentId: reservation.documentId, versionId: reservation.versionId, replacement: Boolean(replaceId) });
    return { documentId: reservation.documentId, versionId: reservation.versionId, status: 'queued' };
}
/** Queue only missing vectors for the current partially indexed version.
 * Keep it searchable, preserve the file and chunk IDs, and coalesce retries. */
export async function retryIndex(userId:string,id:string){
    return forUser(userId,async(tx,ws)=>{
        await lockWorkspace(tx,ws);
        const {rows:[row]}=await tx.query<{versionId:string;missing:number;hasWarning:boolean}>(`SELECT v.id AS "versionId",(SELECT count(*)::int FROM docground.chunks c WHERE c.version_id=v.id AND c.embedding IS NULL) AS missing,EXISTS(SELECT 1 FROM jsonb_array_elements_text(v.warnings) w(value) WHERE w.value LIKE 'Semantic indexing is incomplete.%') AS "hasWarning" FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.id=d.active_version_id WHERE d.id=$1 AND d.status='partial' AND d.pending_version_id IS NULL AND v.status='partial' AND v.embedding_model=$2`,[id,activeModels.embedding]);
        if(!row||(row.missing<1&&!row.hasWarning))throw conflict('No missing AI index is available to retry. Check the document details.');
        const {rowCount}=await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest') ON CONFLICT DO NOTHING`,[ws,id,row.versionId]);
        if(rowCount)await tx.query('UPDATE docground.versions SET error_code=NULL WHERE id=$1',[row.versionId]);
        return {status:'partial',indexing:true};
    });
}
export async function retryDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    pending_version_id: string | null;
    active_version_id: string | null;
    status: string;
}>(`SELECT pending_version_id,active_version_id,status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status === 'deleting') {
    await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,kind) VALUES($1,$2,'purge') ON CONFLICT DO NOTHING`, [workspaceId, id]);
    return { status: 'deleting' };
} if (doc.status !== 'failed' || !doc.pending_version_id)
    throw conflict('Only a failed document can be retried.'); await tx.query(`UPDATE docground.versions SET status='queued',error_code=NULL WHERE id=$1 AND status='failed'`, [doc.pending_version_id]); await tx.query(`UPDATE docground.documents SET status=$2,updated_at=now() WHERE id=$1`, [id, doc.active_version_id ? 'updating' : 'processing']); await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest') ON CONFLICT DO NOTHING`, [workspaceId, id, doc.pending_version_id]); return { status: 'queued' }; }); }
export async function restoreDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    active_version_id: string | null;
    pending_version_id: string | null;
    status: string;
}>(`SELECT active_version_id,pending_version_id,status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status !== 'failed' || !doc.active_version_id || !doc.pending_version_id)
    throw conflict('No previous version can be restored.'); const { rows: [old] } = await tx.query<{
    status: string;
}>(`UPDATE docground.versions SET status=CASE WHEN jsonb_array_length(warnings)>0 THEN 'partial' ELSE 'ready' END WHERE id=$1 AND status='suspended' RETURNING status`, [doc.active_version_id]); if (!old)
    throw conflict('The previous version is unavailable.'); await tx.query(`UPDATE docground.documents SET pending_version_id=NULL,status=$2,updated_at=now() WHERE id=$1`, [id, old.status]); await bumpRevision(tx, workspaceId); return { status: old.status }; }); }
export async function deleteDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    status: string;
}>(`SELECT status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status !== 'deleting') {
    await invalidateHistory(tx, workspaceId, id, 'deleted');
    await tx.query(`UPDATE docground.documents SET status='deleting',active_version_id=NULL,pending_version_id=NULL,updated_at=now() WHERE id=$1`, [id]);
    await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE document_id=$1 AND kind='ingest' AND status IN ('queued','running')`, [id]);
    await bumpRevision(tx, workspaceId);
} await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,kind) VALUES($1,$2,'purge') ON CONFLICT DO NOTHING`, [workspaceId, id]); return { status: 'deleting' }; }); }
export async function authorizedFile(userId: string, id: string, versionId?: string) { return forUser(userId, async (tx) => { const { rows: [file] } = await tx.query<{
    name: string;
    key: string;
    size: string;
    versionId: string;
}>(`SELECT d.name,v.storage_key AS key,v.byte_size AS size,v.id AS "versionId" FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.document_id=d.id WHERE d.id=$1 AND ($2::uuid IS NULL OR v.id=$2) AND ((d.status IN ('ready','partial') AND v.id=d.active_version_id AND v.status IN ('ready','partial')) OR ($2::uuid IS NOT NULL AND d.status IN ('processing','updating','failed') AND v.id=d.pending_version_id AND v.status IN ('queued','extracting','embedding','indexing','failed') AND EXISTS(SELECT 1 FROM docground.jobs j WHERE j.workspace_id=d.workspace_id AND j.version_id=v.id AND j.kind='ingest')))`, [id, versionId ?? null]); if (!file)
    throw notFound(); return file; }); }
,'$3')} WHERE d.id=$1`, [id,activeModels.embedding,activeModels.dimensions]); if (!doc)
    throw notFound(); return doc; }); }
export async function listVersions(userId: string, id: string) { return forUser(userId, async (tx) => { const { rowCount } = await tx.query('SELECT id FROM docground.documents WHERE id=$1 AND status<>\'deleting\'', [id]); if (!rowCount)
    throw notFound(); const { rows } = await tx.query('SELECT id,number,status,page_count AS "pageCount",warnings,created_at AS "createdAt" FROM docground.versions WHERE document_id=$1 ORDER BY number DESC', [id]); return rows; }); }
export function validPdf(bytes: Buffer, name: string) { if (bytes.length === 0 || bytes.length > policy.uploadBytes)
    throw new AppError(413, 'FILE_SIZE', `Upload a PDF between 1 byte and ${policy.uploadBytes / 1024 / 1024} MB.`); if (!/\.pdf$/i.test(name) || !bytes.subarray(0, 1024).includes(Buffer.from('%PDF-')))
    throw new AppError(415, 'UNSUPPORTED_FILE', 'Only valid PDF files are supported.'); }
function safeName(name: string) { return name.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069/\\]/g, '_').trim().slice(0, 255) || 'Document.pdf'; }
export async function uploadDocument(userId: string, file: {
    originalname: string;
    buffer: Buffer;
}, replaceId: string | undefined, requestId: string) {
    const name = safeName(file.originalname);
    trace('upload.received', { filename: traceContent(name), bytes: file.buffer.length, replacement: Boolean(replaceId), targetDocumentId: replaceId });
    validPdf(file.buffer, name);
    trace('upload.validated', { bytes: file.buffer.length });
    const checksum = createHash('sha256').update(file.buffer).digest('hex');
    const reservation = await forUser(userId, async (tx, workspaceId) => {
        await lockWorkspace(tx, workspaceId);
        const { rows: [existing] } = await tx.query<{
            id: string;
            document_id: string;
            checksum: string;
            status: string;
        }>(`SELECT id,document_id,checksum,status FROM docground.versions WHERE upload_request_id=$1`, [requestId]);
        if (existing) {
            if (existing.checksum !== checksum || (replaceId && existing.document_id !== replaceId))
                throw conflict('This request ID is already used for a different upload.');
            if (existing.status === 'uploading')
                throw conflict('This upload is already in progress.');
            return { workspaceId, documentId: existing.document_id, versionId: existing.id, key: '', existing: true };
        }
        await consume(tx, workspaceId, 'upload', policy.uploadRequestsPerHour);
        const { rows: [usage] } = await tx.query<{
            bytes: string;
            documents: string;
        }>(`SELECT (SELECT coalesce(sum(byte_size),0) FROM docground.versions)::text AS bytes,(SELECT count(*) FROM docground.documents)::text AS documents`);
        if (Number(usage?.bytes ?? 0) + file.buffer.length > policy.workspaceBytes)
            throw new AppError(429, 'STORAGE_LIMIT', 'Workspace storage limit reached. Delete unused documents.');
        const documentId = replaceId ?? randomUUID();
        const versionId = randomUUID();
        let number = 1;
        if (replaceId) {
            const { rows: [doc] } = await tx.query<{
                status: string;
                pending_version_id: string | null;
            }>(`SELECT status,pending_version_id FROM docground.documents WHERE id=$1`, [replaceId]);
            if (!doc || doc.status === 'deleting')
                throw notFound();
            if (doc.pending_version_id || !['ready', 'partial'].includes(doc.status))
                throw conflict('Finish or restore the current document update before replacing it.');
            const { rows: [v] } = await tx.query<{
                number: number;
            }>(`SELECT coalesce(max(number),0)+1 AS number FROM docground.versions WHERE document_id=$1`, [documentId]);
            number = v?.number ?? 1;
        }
        else {
            if (Number(usage?.documents ?? 0) >= policy.maxDocuments)
                throw new AppError(429, 'DOCUMENT_LIMIT', 'Workspace document limit reached.');
            await tx.query(`INSERT INTO docground.documents(id,workspace_id,name,status) VALUES($1,$2,$3,'uploading')`, [documentId, workspaceId, name]);
        }
        const key = storageKey(workspaceId, documentId, versionId);
        await tx.query(`INSERT INTO docground.versions(id,workspace_id,document_id,number,storage_key,checksum,byte_size,status,upload_request_id) VALUES($1,$2,$3,$4,$5,$6,$7,'uploading',$8)`, [versionId, workspaceId, documentId, number, key, checksum, file.buffer.length, requestId]);
        await tx.query(`UPDATE docground.documents SET pending_version_id=$2,updated_at=now() WHERE id=$1`, [documentId, versionId]);
        // Reservation and expiry job are atomic. If the upload process crashes, the worker removes any orphan.
        await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind,available_at) VALUES($1,$2,$3,'expire_upload',now()+($4*interval '1 minute'))`, [workspaceId, documentId, versionId, policy.uploadExpiryMinutes]);
        return { workspaceId, documentId, versionId, key, existing: false };
    });
    trace('upload.reserved', { documentId: reservation.documentId, versionId: reservation.versionId, idempotent: reservation.existing });
    if (reservation.existing)
        return { documentId: reservation.documentId, versionId: reservation.versionId, status: 'accepted' };
    try {
        await traced('upload.storage_write', { documentId: reservation.documentId, versionId: reservation.versionId, bytes: file.buffer.length }, () => putFile(reservation.key, file.buffer));
    }
    catch {
        // Do not delete the reservation here: a timed-out remote write may still exist. Expiry will reconcile it.
        throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Upload could not be confirmed. Try again with a new upload; incomplete files are cleaned automatically.', true);
    }
    const accepted = await forUser(userId, async (tx, workspaceId) => {
        await lockWorkspace(tx, workspaceId);
        const { rows: [doc] } = await tx.query<{
            active_version_id: string | null;
            pending_version_id: string | null;
            status: string;
        }>(`SELECT active_version_id,pending_version_id,status FROM docground.documents WHERE id=$1`, [reservation.documentId]);
        const { rows: [version] } = await tx.query<{
            status: string;
        }>(`SELECT status FROM docground.versions WHERE id=$1`, [reservation.versionId]);
        if (!doc || doc.status === 'deleting' || doc.pending_version_id !== reservation.versionId || version?.status !== 'uploading')
            return false;
        if (doc.active_version_id) {
            // Cancel a same-version indexing repair before suspending the old source.
            await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE version_id=$1 AND kind='ingest' AND status IN ('queued','running')`,[doc.active_version_id]);
            await tx.query(`UPDATE docground.versions SET status='suspended' WHERE id=$1`, [doc.active_version_id]);
            await invalidateHistory(tx, workspaceId, reservation.documentId, 'replaced');
            await bumpRevision(tx, workspaceId);
        }
        await tx.query(`UPDATE docground.versions SET status='queued' WHERE id=$1`, [reservation.versionId]);
        await tx.query(`UPDATE docground.documents SET status=$2,updated_at=now() WHERE id=$1`, [reservation.documentId, doc.active_version_id ? 'updating' : 'processing']);
        await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest')`, [workspaceId, reservation.documentId, reservation.versionId]);
        return true;
    });
    if (!accepted)
        throw conflict('The document changed during upload. The incomplete upload will be removed.');
    trace('upload.queued', { documentId: reservation.documentId, versionId: reservation.versionId, replacement: Boolean(replaceId) });
    return { documentId: reservation.documentId, versionId: reservation.versionId, status: 'queued' };
}
/** Queue only missing vectors for the current partially indexed version.
 * Keep it searchable, preserve the file and chunk IDs, and coalesce retries. */
export async function retryIndex(userId:string,id:string){
    return forUser(userId,async(tx,ws)=>{
        await lockWorkspace(tx,ws);
        const {rows:[row]}=await tx.query<{versionId:string;missing:number;hasWarning:boolean}>(`SELECT v.id AS "versionId",(SELECT count(*)::int FROM docground.chunks c WHERE c.version_id=v.id AND c.embedding IS NULL) AS missing,EXISTS(SELECT 1 FROM jsonb_array_elements_text(v.warnings) w(value) WHERE w.value LIKE 'Semantic indexing is incomplete.%') AS "hasWarning" FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.id=d.active_version_id WHERE d.id=$1 AND d.status='partial' AND d.pending_version_id IS NULL AND v.status='partial' AND v.embedding_model=$2`,[id,activeModels.embedding]);
        if(!row||(row.missing<1&&!row.hasWarning))throw conflict('No missing AI index is available to retry. Check the document details.');
        const {rowCount}=await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest') ON CONFLICT DO NOTHING`,[ws,id,row.versionId]);
        if(rowCount)await tx.query('UPDATE docground.versions SET error_code=NULL WHERE id=$1',[row.versionId]);
        return {status:'partial',indexing:true};
    });
}
export async function retryDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    pending_version_id: string | null;
    active_version_id: string | null;
    status: string;
}>(`SELECT pending_version_id,active_version_id,status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status === 'deleting') {
    await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,kind) VALUES($1,$2,'purge') ON CONFLICT DO NOTHING`, [workspaceId, id]);
    return { status: 'deleting' };
} if (doc.status !== 'failed' || !doc.pending_version_id)
    throw conflict('Only a failed document can be retried.'); await tx.query(`UPDATE docground.versions SET status='queued',error_code=NULL WHERE id=$1 AND status='failed'`, [doc.pending_version_id]); await tx.query(`UPDATE docground.documents SET status=$2,updated_at=now() WHERE id=$1`, [id, doc.active_version_id ? 'updating' : 'processing']); await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest') ON CONFLICT DO NOTHING`, [workspaceId, id, doc.pending_version_id]); return { status: 'queued' }; }); }
export async function restoreDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    active_version_id: string | null;
    pending_version_id: string | null;
    status: string;
}>(`SELECT active_version_id,pending_version_id,status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status !== 'failed' || !doc.active_version_id || !doc.pending_version_id)
    throw conflict('No previous version can be restored.'); const { rows: [old] } = await tx.query<{
    status: string;
}>(`UPDATE docground.versions SET status=CASE WHEN jsonb_array_length(warnings)>0 THEN 'partial' ELSE 'ready' END WHERE id=$1 AND status='suspended' RETURNING status`, [doc.active_version_id]); if (!old)
    throw conflict('The previous version is unavailable.'); await tx.query(`UPDATE docground.documents SET pending_version_id=NULL,status=$2,updated_at=now() WHERE id=$1`, [id, old.status]); await bumpRevision(tx, workspaceId); return { status: old.status }; }); }
export async function deleteDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    status: string;
}>(`SELECT status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status !== 'deleting') {
    await invalidateHistory(tx, workspaceId, id, 'deleted');
    await tx.query(`UPDATE docground.documents SET status='deleting',active_version_id=NULL,pending_version_id=NULL,updated_at=now() WHERE id=$1`, [id]);
    await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE document_id=$1 AND kind='ingest' AND status IN ('queued','running')`, [id]);
    await bumpRevision(tx, workspaceId);
} await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,kind) VALUES($1,$2,'purge') ON CONFLICT DO NOTHING`, [workspaceId, id]); return { status: 'deleting' }; }); }
export async function authorizedFile(userId: string, id: string, versionId?: string) { return forUser(userId, async (tx) => { const { rows: [file] } = await tx.query<{
    name: string;
    key: string;
    size: string;
    versionId: string;
}>(`SELECT d.name,v.storage_key AS key,v.byte_size AS size,v.id AS "versionId" FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.document_id=d.id WHERE d.id=$1 AND ($2::uuid IS NULL OR v.id=$2) AND ((d.status IN ('ready','partial') AND v.id=d.active_version_id AND v.status IN ('ready','partial')) OR ($2::uuid IS NOT NULL AND d.status IN ('processing','updating','failed') AND v.id=d.pending_version_id AND v.status IN ('queued','extracting','embedding','indexing','failed') AND EXISTS(SELECT 1 FROM docground.jobs j WHERE j.workspace_id=d.workspace_id AND j.version_id=v.id AND j.kind='ingest')))`, [id, versionId ?? null]); if (!file)
    throw notFound(); return file; }); }
,'$2').replace('$DIM} ORDER BY d.created_at DESC,d.id LIMIT $1`, [policy.maxDocuments,activeModels.embedding,activeModels.dimensions]); return rows; }); }
export async function getDocument(userId: string, id: string) { return forUser(userId, async (tx) => { const { rows: [doc] } = await tx.query<DocumentRow>(`${libraryQuery.replace('$MODEL$','$2').replace('$DIM$','$3')} WHERE d.id=$1`, [id,activeModels.embedding,activeModels.dimensions]); if (!doc)
    throw notFound(); return doc; }); }
export async function listVersions(userId: string, id: string) { return forUser(userId, async (tx) => { const { rowCount } = await tx.query('SELECT id FROM docground.documents WHERE id=$1 AND status<>\'deleting\'', [id]); if (!rowCount)
    throw notFound(); const { rows } = await tx.query('SELECT id,number,status,page_count AS "pageCount",warnings,created_at AS "createdAt" FROM docground.versions WHERE document_id=$1 ORDER BY number DESC', [id]); return rows; }); }
export function validPdf(bytes: Buffer, name: string) { if (bytes.length === 0 || bytes.length > policy.uploadBytes)
    throw new AppError(413, 'FILE_SIZE', `Upload a PDF between 1 byte and ${policy.uploadBytes / 1024 / 1024} MB.`); if (!/\.pdf$/i.test(name) || !bytes.subarray(0, 1024).includes(Buffer.from('%PDF-')))
    throw new AppError(415, 'UNSUPPORTED_FILE', 'Only valid PDF files are supported.'); }
function safeName(name: string) { return name.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069/\\]/g, '_').trim().slice(0, 255) || 'Document.pdf'; }
export async function uploadDocument(userId: string, file: {
    originalname: string;
    buffer: Buffer;
}, replaceId: string | undefined, requestId: string) {
    const name = safeName(file.originalname);
    trace('upload.received', { filename: traceContent(name), bytes: file.buffer.length, replacement: Boolean(replaceId), targetDocumentId: replaceId });
    validPdf(file.buffer, name);
    trace('upload.validated', { bytes: file.buffer.length });
    const checksum = createHash('sha256').update(file.buffer).digest('hex');
    const reservation = await forUser(userId, async (tx, workspaceId) => {
        await lockWorkspace(tx, workspaceId);
        const { rows: [existing] } = await tx.query<{
            id: string;
            document_id: string;
            checksum: string;
            status: string;
        }>(`SELECT id,document_id,checksum,status FROM docground.versions WHERE upload_request_id=$1`, [requestId]);
        if (existing) {
            if (existing.checksum !== checksum || (replaceId && existing.document_id !== replaceId))
                throw conflict('This request ID is already used for a different upload.');
            if (existing.status === 'uploading')
                throw conflict('This upload is already in progress.');
            return { workspaceId, documentId: existing.document_id, versionId: existing.id, key: '', existing: true };
        }
        await consume(tx, workspaceId, 'upload', policy.uploadRequestsPerHour);
        const { rows: [usage] } = await tx.query<{
            bytes: string;
            documents: string;
        }>(`SELECT (SELECT coalesce(sum(byte_size),0) FROM docground.versions)::text AS bytes,(SELECT count(*) FROM docground.documents)::text AS documents`);
        if (Number(usage?.bytes ?? 0) + file.buffer.length > policy.workspaceBytes)
            throw new AppError(429, 'STORAGE_LIMIT', 'Workspace storage limit reached. Delete unused documents.');
        const documentId = replaceId ?? randomUUID();
        const versionId = randomUUID();
        let number = 1;
        if (replaceId) {
            const { rows: [doc] } = await tx.query<{
                status: string;
                pending_version_id: string | null;
            }>(`SELECT status,pending_version_id FROM docground.documents WHERE id=$1`, [replaceId]);
            if (!doc || doc.status === 'deleting')
                throw notFound();
            if (doc.pending_version_id || !['ready', 'partial'].includes(doc.status))
                throw conflict('Finish or restore the current document update before replacing it.');
            const { rows: [v] } = await tx.query<{
                number: number;
            }>(`SELECT coalesce(max(number),0)+1 AS number FROM docground.versions WHERE document_id=$1`, [documentId]);
            number = v?.number ?? 1;
        }
        else {
            if (Number(usage?.documents ?? 0) >= policy.maxDocuments)
                throw new AppError(429, 'DOCUMENT_LIMIT', 'Workspace document limit reached.');
            await tx.query(`INSERT INTO docground.documents(id,workspace_id,name,status) VALUES($1,$2,$3,'uploading')`, [documentId, workspaceId, name]);
        }
        const key = storageKey(workspaceId, documentId, versionId);
        await tx.query(`INSERT INTO docground.versions(id,workspace_id,document_id,number,storage_key,checksum,byte_size,status,upload_request_id) VALUES($1,$2,$3,$4,$5,$6,$7,'uploading',$8)`, [versionId, workspaceId, documentId, number, key, checksum, file.buffer.length, requestId]);
        await tx.query(`UPDATE docground.documents SET pending_version_id=$2,updated_at=now() WHERE id=$1`, [documentId, versionId]);
        // Reservation and expiry job are atomic. If the upload process crashes, the worker removes any orphan.
        await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind,available_at) VALUES($1,$2,$3,'expire_upload',now()+($4*interval '1 minute'))`, [workspaceId, documentId, versionId, policy.uploadExpiryMinutes]);
        return { workspaceId, documentId, versionId, key, existing: false };
    });
    trace('upload.reserved', { documentId: reservation.documentId, versionId: reservation.versionId, idempotent: reservation.existing });
    if (reservation.existing)
        return { documentId: reservation.documentId, versionId: reservation.versionId, status: 'accepted' };
    try {
        await traced('upload.storage_write', { documentId: reservation.documentId, versionId: reservation.versionId, bytes: file.buffer.length }, () => putFile(reservation.key, file.buffer));
    }
    catch {
        // Do not delete the reservation here: a timed-out remote write may still exist. Expiry will reconcile it.
        throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Upload could not be confirmed. Try again with a new upload; incomplete files are cleaned automatically.', true);
    }
    const accepted = await forUser(userId, async (tx, workspaceId) => {
        await lockWorkspace(tx, workspaceId);
        const { rows: [doc] } = await tx.query<{
            active_version_id: string | null;
            pending_version_id: string | null;
            status: string;
        }>(`SELECT active_version_id,pending_version_id,status FROM docground.documents WHERE id=$1`, [reservation.documentId]);
        const { rows: [version] } = await tx.query<{
            status: string;
        }>(`SELECT status FROM docground.versions WHERE id=$1`, [reservation.versionId]);
        if (!doc || doc.status === 'deleting' || doc.pending_version_id !== reservation.versionId || version?.status !== 'uploading')
            return false;
        if (doc.active_version_id) {
            // Cancel a same-version indexing repair before suspending the old source.
            await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE version_id=$1 AND kind='ingest' AND status IN ('queued','running')`,[doc.active_version_id]);
            await tx.query(`UPDATE docground.versions SET status='suspended' WHERE id=$1`, [doc.active_version_id]);
            await invalidateHistory(tx, workspaceId, reservation.documentId, 'replaced');
            await bumpRevision(tx, workspaceId);
        }
        await tx.query(`UPDATE docground.versions SET status='queued' WHERE id=$1`, [reservation.versionId]);
        await tx.query(`UPDATE docground.documents SET status=$2,updated_at=now() WHERE id=$1`, [reservation.documentId, doc.active_version_id ? 'updating' : 'processing']);
        await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest')`, [workspaceId, reservation.documentId, reservation.versionId]);
        return true;
    });
    if (!accepted)
        throw conflict('The document changed during upload. The incomplete upload will be removed.');
    trace('upload.queued', { documentId: reservation.documentId, versionId: reservation.versionId, replacement: Boolean(replaceId) });
    return { documentId: reservation.documentId, versionId: reservation.versionId, status: 'queued' };
}
/** Queue only missing vectors for the current partially indexed version.
 * Keep it searchable, preserve the file and chunk IDs, and coalesce retries. */
export async function retryIndex(userId:string,id:string){
    return forUser(userId,async(tx,ws)=>{
        await lockWorkspace(tx,ws);
        const {rows:[row]}=await tx.query<{versionId:string;missing:number;hasWarning:boolean}>(`SELECT v.id AS "versionId",(SELECT count(*)::int FROM docground.chunks c WHERE c.version_id=v.id AND c.embedding IS NULL) AS missing,EXISTS(SELECT 1 FROM jsonb_array_elements_text(v.warnings) w(value) WHERE w.value LIKE 'Semantic indexing is incomplete.%') AS "hasWarning" FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.id=d.active_version_id WHERE d.id=$1 AND d.status='partial' AND d.pending_version_id IS NULL AND v.status='partial' AND v.embedding_model=$2`,[id,activeModels.embedding]);
        if(!row||(row.missing<1&&!row.hasWarning))throw conflict('No missing AI index is available to retry. Check the document details.');
        const {rowCount}=await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest') ON CONFLICT DO NOTHING`,[ws,id,row.versionId]);
        if(rowCount)await tx.query('UPDATE docground.versions SET error_code=NULL WHERE id=$1',[row.versionId]);
        return {status:'partial',indexing:true};
    });
}
export async function retryDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    pending_version_id: string | null;
    active_version_id: string | null;
    status: string;
}>(`SELECT pending_version_id,active_version_id,status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status === 'deleting') {
    await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,kind) VALUES($1,$2,'purge') ON CONFLICT DO NOTHING`, [workspaceId, id]);
    return { status: 'deleting' };
} if (doc.status !== 'failed' || !doc.pending_version_id)
    throw conflict('Only a failed document can be retried.'); await tx.query(`UPDATE docground.versions SET status='queued',error_code=NULL WHERE id=$1 AND status='failed'`, [doc.pending_version_id]); await tx.query(`UPDATE docground.documents SET status=$2,updated_at=now() WHERE id=$1`, [id, doc.active_version_id ? 'updating' : 'processing']); await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest') ON CONFLICT DO NOTHING`, [workspaceId, id, doc.pending_version_id]); return { status: 'queued' }; }); }
export async function restoreDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    active_version_id: string | null;
    pending_version_id: string | null;
    status: string;
}>(`SELECT active_version_id,pending_version_id,status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status !== 'failed' || !doc.active_version_id || !doc.pending_version_id)
    throw conflict('No previous version can be restored.'); const { rows: [old] } = await tx.query<{
    status: string;
}>(`UPDATE docground.versions SET status=CASE WHEN jsonb_array_length(warnings)>0 THEN 'partial' ELSE 'ready' END WHERE id=$1 AND status='suspended' RETURNING status`, [doc.active_version_id]); if (!old)
    throw conflict('The previous version is unavailable.'); await tx.query(`UPDATE docground.documents SET pending_version_id=NULL,status=$2,updated_at=now() WHERE id=$1`, [id, old.status]); await bumpRevision(tx, workspaceId); return { status: old.status }; }); }
export async function deleteDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    status: string;
}>(`SELECT status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status !== 'deleting') {
    await invalidateHistory(tx, workspaceId, id, 'deleted');
    await tx.query(`UPDATE docground.documents SET status='deleting',active_version_id=NULL,pending_version_id=NULL,updated_at=now() WHERE id=$1`, [id]);
    await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE document_id=$1 AND kind='ingest' AND status IN ('queued','running')`, [id]);
    await bumpRevision(tx, workspaceId);
} await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,kind) VALUES($1,$2,'purge') ON CONFLICT DO NOTHING`, [workspaceId, id]); return { status: 'deleting' }; }); }
export async function authorizedFile(userId: string, id: string, versionId?: string) { return forUser(userId, async (tx) => { const { rows: [file] } = await tx.query<{
    name: string;
    key: string;
    size: string;
    versionId: string;
}>(`SELECT d.name,v.storage_key AS key,v.byte_size AS size,v.id AS "versionId" FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.document_id=d.id WHERE d.id=$1 AND ($2::uuid IS NULL OR v.id=$2) AND ((d.status IN ('ready','partial') AND v.id=d.active_version_id AND v.status IN ('ready','partial')) OR ($2::uuid IS NOT NULL AND d.status IN ('processing','updating','failed') AND v.id=d.pending_version_id AND v.status IN ('queued','extracting','embedding','indexing','failed') AND EXISTS(SELECT 1 FROM docground.jobs j WHERE j.workspace_id=d.workspace_id AND j.version_id=v.id AND j.kind='ingest')))`, [id, versionId ?? null]); if (!file)
    throw notFound(); return file; }); }
,'$3')} ORDER BY d.created_at DESC,d.id LIMIT $1`, [policy.maxDocuments,activeModels.embedding,activeModels.dimensions]); return rows; }); }
export async function getDocument(userId: string, id: string) { return forUser(userId, async (tx) => { const { rows: [doc] } = await tx.query<DocumentRow>(`${libraryQuery.replace('$MODEL$','$2').replace('$DIM$','$3')} WHERE d.id=$1`, [id,activeModels.embedding,activeModels.dimensions]); if (!doc)
    throw notFound(); return doc; }); }
export async function listVersions(userId: string, id: string) { return forUser(userId, async (tx) => { const { rowCount } = await tx.query('SELECT id FROM docground.documents WHERE id=$1 AND status<>\'deleting\'', [id]); if (!rowCount)
    throw notFound(); const { rows } = await tx.query('SELECT id,number,status,page_count AS "pageCount",warnings,created_at AS "createdAt" FROM docground.versions WHERE document_id=$1 ORDER BY number DESC', [id]); return rows; }); }
export function validPdf(bytes: Buffer, name: string) { if (bytes.length === 0 || bytes.length > policy.uploadBytes)
    throw new AppError(413, 'FILE_SIZE', `Upload a PDF between 1 byte and ${policy.uploadBytes / 1024 / 1024} MB.`); if (!/\.pdf$/i.test(name) || !bytes.subarray(0, 1024).includes(Buffer.from('%PDF-')))
    throw new AppError(415, 'UNSUPPORTED_FILE', 'Only valid PDF files are supported.'); }
function safeName(name: string) { return name.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069/\\]/g, '_').trim().slice(0, 255) || 'Document.pdf'; }
export async function uploadDocument(userId: string, file: {
    originalname: string;
    buffer: Buffer;
}, replaceId: string | undefined, requestId: string) {
    const name = safeName(file.originalname);
    trace('upload.received', { filename: traceContent(name), bytes: file.buffer.length, replacement: Boolean(replaceId), targetDocumentId: replaceId });
    validPdf(file.buffer, name);
    trace('upload.validated', { bytes: file.buffer.length });
    const checksum = createHash('sha256').update(file.buffer).digest('hex');
    const reservation = await forUser(userId, async (tx, workspaceId) => {
        await lockWorkspace(tx, workspaceId);
        const { rows: [existing] } = await tx.query<{
            id: string;
            document_id: string;
            checksum: string;
            status: string;
        }>(`SELECT id,document_id,checksum,status FROM docground.versions WHERE upload_request_id=$1`, [requestId]);
        if (existing) {
            if (existing.checksum !== checksum || (replaceId && existing.document_id !== replaceId))
                throw conflict('This request ID is already used for a different upload.');
            if (existing.status === 'uploading')
                throw conflict('This upload is already in progress.');
            return { workspaceId, documentId: existing.document_id, versionId: existing.id, key: '', existing: true };
        }
        await consume(tx, workspaceId, 'upload', policy.uploadRequestsPerHour);
        const { rows: [usage] } = await tx.query<{
            bytes: string;
            documents: string;
        }>(`SELECT (SELECT coalesce(sum(byte_size),0) FROM docground.versions)::text AS bytes,(SELECT count(*) FROM docground.documents)::text AS documents`);
        if (Number(usage?.bytes ?? 0) + file.buffer.length > policy.workspaceBytes)
            throw new AppError(429, 'STORAGE_LIMIT', 'Workspace storage limit reached. Delete unused documents.');
        const documentId = replaceId ?? randomUUID();
        const versionId = randomUUID();
        let number = 1;
        if (replaceId) {
            const { rows: [doc] } = await tx.query<{
                status: string;
                pending_version_id: string | null;
            }>(`SELECT status,pending_version_id FROM docground.documents WHERE id=$1`, [replaceId]);
            if (!doc || doc.status === 'deleting')
                throw notFound();
            if (doc.pending_version_id || !['ready', 'partial'].includes(doc.status))
                throw conflict('Finish or restore the current document update before replacing it.');
            const { rows: [v] } = await tx.query<{
                number: number;
            }>(`SELECT coalesce(max(number),0)+1 AS number FROM docground.versions WHERE document_id=$1`, [documentId]);
            number = v?.number ?? 1;
        }
        else {
            if (Number(usage?.documents ?? 0) >= policy.maxDocuments)
                throw new AppError(429, 'DOCUMENT_LIMIT', 'Workspace document limit reached.');
            await tx.query(`INSERT INTO docground.documents(id,workspace_id,name,status) VALUES($1,$2,$3,'uploading')`, [documentId, workspaceId, name]);
        }
        const key = storageKey(workspaceId, documentId, versionId);
        await tx.query(`INSERT INTO docground.versions(id,workspace_id,document_id,number,storage_key,checksum,byte_size,status,upload_request_id) VALUES($1,$2,$3,$4,$5,$6,$7,'uploading',$8)`, [versionId, workspaceId, documentId, number, key, checksum, file.buffer.length, requestId]);
        await tx.query(`UPDATE docground.documents SET pending_version_id=$2,updated_at=now() WHERE id=$1`, [documentId, versionId]);
        // Reservation and expiry job are atomic. If the upload process crashes, the worker removes any orphan.
        await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind,available_at) VALUES($1,$2,$3,'expire_upload',now()+($4*interval '1 minute'))`, [workspaceId, documentId, versionId, policy.uploadExpiryMinutes]);
        return { workspaceId, documentId, versionId, key, existing: false };
    });
    trace('upload.reserved', { documentId: reservation.documentId, versionId: reservation.versionId, idempotent: reservation.existing });
    if (reservation.existing)
        return { documentId: reservation.documentId, versionId: reservation.versionId, status: 'accepted' };
    try {
        await traced('upload.storage_write', { documentId: reservation.documentId, versionId: reservation.versionId, bytes: file.buffer.length }, () => putFile(reservation.key, file.buffer));
    }
    catch {
        // Do not delete the reservation here: a timed-out remote write may still exist. Expiry will reconcile it.
        throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Upload could not be confirmed. Try again with a new upload; incomplete files are cleaned automatically.', true);
    }
    const accepted = await forUser(userId, async (tx, workspaceId) => {
        await lockWorkspace(tx, workspaceId);
        const { rows: [doc] } = await tx.query<{
            active_version_id: string | null;
            pending_version_id: string | null;
            status: string;
        }>(`SELECT active_version_id,pending_version_id,status FROM docground.documents WHERE id=$1`, [reservation.documentId]);
        const { rows: [version] } = await tx.query<{
            status: string;
        }>(`SELECT status FROM docground.versions WHERE id=$1`, [reservation.versionId]);
        if (!doc || doc.status === 'deleting' || doc.pending_version_id !== reservation.versionId || version?.status !== 'uploading')
            return false;
        if (doc.active_version_id) {
            // Cancel a same-version indexing repair before suspending the old source.
            await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE version_id=$1 AND kind='ingest' AND status IN ('queued','running')`,[doc.active_version_id]);
            await tx.query(`UPDATE docground.versions SET status='suspended' WHERE id=$1`, [doc.active_version_id]);
            await invalidateHistory(tx, workspaceId, reservation.documentId, 'replaced');
            await bumpRevision(tx, workspaceId);
        }
        await tx.query(`UPDATE docground.versions SET status='queued' WHERE id=$1`, [reservation.versionId]);
        await tx.query(`UPDATE docground.documents SET status=$2,updated_at=now() WHERE id=$1`, [reservation.documentId, doc.active_version_id ? 'updating' : 'processing']);
        await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest')`, [workspaceId, reservation.documentId, reservation.versionId]);
        return true;
    });
    if (!accepted)
        throw conflict('The document changed during upload. The incomplete upload will be removed.');
    trace('upload.queued', { documentId: reservation.documentId, versionId: reservation.versionId, replacement: Boolean(replaceId) });
    return { documentId: reservation.documentId, versionId: reservation.versionId, status: 'queued' };
}
/** Queue only missing vectors for the current partially indexed version.
 * Keep it searchable, preserve the file and chunk IDs, and coalesce retries. */
export async function retryIndex(userId:string,id:string){
    return forUser(userId,async(tx,ws)=>{
        await lockWorkspace(tx,ws);
        const {rows:[row]}=await tx.query<{versionId:string;missing:number;hasWarning:boolean}>(`SELECT v.id AS "versionId",(SELECT count(*)::int FROM docground.chunks c WHERE c.version_id=v.id AND c.embedding IS NULL) AS missing,EXISTS(SELECT 1 FROM jsonb_array_elements_text(v.warnings) w(value) WHERE w.value LIKE 'Semantic indexing is incomplete.%') AS "hasWarning" FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.id=d.active_version_id WHERE d.id=$1 AND d.status='partial' AND d.pending_version_id IS NULL AND v.status='partial' AND v.embedding_model=$2`,[id,activeModels.embedding]);
        if(!row||(row.missing<1&&!row.hasWarning))throw conflict('No missing AI index is available to retry. Check the document details.');
        const {rowCount}=await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest') ON CONFLICT DO NOTHING`,[ws,id,row.versionId]);
        if(rowCount)await tx.query('UPDATE docground.versions SET error_code=NULL WHERE id=$1',[row.versionId]);
        return {status:'partial',indexing:true};
    });
}
export async function retryDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    pending_version_id: string | null;
    active_version_id: string | null;
    status: string;
}>(`SELECT pending_version_id,active_version_id,status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status === 'deleting') {
    await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,kind) VALUES($1,$2,'purge') ON CONFLICT DO NOTHING`, [workspaceId, id]);
    return { status: 'deleting' };
} if (doc.status !== 'failed' || !doc.pending_version_id)
    throw conflict('Only a failed document can be retried.'); await tx.query(`UPDATE docground.versions SET status='queued',error_code=NULL WHERE id=$1 AND status='failed'`, [doc.pending_version_id]); await tx.query(`UPDATE docground.documents SET status=$2,updated_at=now() WHERE id=$1`, [id, doc.active_version_id ? 'updating' : 'processing']); await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind) VALUES($1,$2,$3,'ingest') ON CONFLICT DO NOTHING`, [workspaceId, id, doc.pending_version_id]); return { status: 'queued' }; }); }
export async function restoreDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    active_version_id: string | null;
    pending_version_id: string | null;
    status: string;
}>(`SELECT active_version_id,pending_version_id,status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status !== 'failed' || !doc.active_version_id || !doc.pending_version_id)
    throw conflict('No previous version can be restored.'); const { rows: [old] } = await tx.query<{
    status: string;
}>(`UPDATE docground.versions SET status=CASE WHEN jsonb_array_length(warnings)>0 THEN 'partial' ELSE 'ready' END WHERE id=$1 AND status='suspended' RETURNING status`, [doc.active_version_id]); if (!old)
    throw conflict('The previous version is unavailable.'); await tx.query(`UPDATE docground.documents SET pending_version_id=NULL,status=$2,updated_at=now() WHERE id=$1`, [id, old.status]); await bumpRevision(tx, workspaceId); return { status: old.status }; }); }
export async function deleteDocument(userId: string, id: string) { return forUser(userId, async (tx, workspaceId) => { await lockWorkspace(tx, workspaceId); const { rows: [doc] } = await tx.query<{
    status: string;
}>(`SELECT status FROM docground.documents WHERE id=$1`, [id]); if (!doc)
    throw notFound(); if (doc.status !== 'deleting') {
    await invalidateHistory(tx, workspaceId, id, 'deleted');
    await tx.query(`UPDATE docground.documents SET status='deleting',active_version_id=NULL,pending_version_id=NULL,updated_at=now() WHERE id=$1`, [id]);
    await tx.query(`UPDATE docground.jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE document_id=$1 AND kind='ingest' AND status IN ('queued','running')`, [id]);
    await bumpRevision(tx, workspaceId);
} await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,kind) VALUES($1,$2,'purge') ON CONFLICT DO NOTHING`, [workspaceId, id]); return { status: 'deleting' }; }); }
export async function authorizedFile(userId: string, id: string, versionId?: string) { return forUser(userId, async (tx) => { const { rows: [file] } = await tx.query<{
    name: string;
    key: string;
    size: string;
    versionId: string;
}>(`SELECT d.name,v.storage_key AS key,v.byte_size AS size,v.id AS "versionId" FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.document_id=d.id WHERE d.id=$1 AND ($2::uuid IS NULL OR v.id=$2) AND ((d.status IN ('ready','partial') AND v.id=d.active_version_id AND v.status IN ('ready','partial')) OR ($2::uuid IS NOT NULL AND d.status IN ('processing','updating','failed') AND v.id=d.pending_version_id AND v.status IN ('queued','extracting','embedding','indexing','failed') AND EXISTS(SELECT 1 FROM docground.jobs j WHERE j.workspace_id=d.workspace_id AND j.version_id=v.id AND j.kind='ingest')))`, [id, versionId ?? null]); if (!file)
    throw notFound(); return file; }); }
