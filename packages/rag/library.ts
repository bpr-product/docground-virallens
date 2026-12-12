import type { Tx } from '../database/db.ts';
import type { LibraryRow } from './routing.ts';
import { config,embeddingProvider } from '../core/config.ts';
import { selectedModels } from '../providers/ai-models.ts';
const currentEmbedding=selectedModels(config.AI_PROVIDER,embeddingProvider).embedding;
/** Accepted uploads only, including failed or processing documents; reservations are not uploads.
 * The first ingest job is created atomically after storage accepts the file. Its timestamp is
 * distinct from the document's reservation timestamp and from a date printed inside a PDF. */
export async function libraryRecords(tx: Tx, workspaceId: string, scope: string[] | null): Promise<LibraryRow[]> {
    const { rows } = await tx.query<LibraryRow>(`SELECT d.id,d.name,CASE WHEN d.status='ready' AND v.id=d.active_version_id AND v.embedding_model IS DISTINCT FROM $3 THEN 'partial' ELSE d.status END AS status,v.id AS "versionId",v.number AS "versionNumber",v.page_count AS "pageCount",v.byte_size::text AS "byteSize",first_job.uploaded_at::text AS "firstUploadedAt",version_job.uploaded_at::text AS "versionUploadedAt"
      FROM docground.documents d JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.id=coalesce((SELECT p.id FROM docground.versions p WHERE p.workspace_id=d.workspace_id AND p.id=d.pending_version_id AND p.status<>'uploading' AND EXISTS(SELECT 1 FROM docground.jobs j WHERE j.workspace_id=p.workspace_id AND j.version_id=p.id AND j.kind='ingest')),d.active_version_id)
      JOIN LATERAL (SELECT min(j.created_at) AS uploaded_at FROM docground.jobs j WHERE j.workspace_id=d.workspace_id AND j.document_id=d.id AND j.kind='ingest') first_job ON first_job.uploaded_at IS NOT NULL
      LEFT JOIN LATERAL (SELECT min(j.created_at) AS uploaded_at FROM docground.jobs j WHERE j.workspace_id=d.workspace_id AND j.version_id=v.id AND j.kind='ingest') version_job ON true
      WHERE d.workspace_id=$1 AND d.status NOT IN ('deleting','uploading') AND ($2::uuid[] IS NULL OR d.id=ANY($2))
      ORDER BY d.name,d.id`, [workspaceId, scope,currentEmbedding]);
    return rows;
}
