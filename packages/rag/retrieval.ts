import type { Tx } from '../database/db.ts';
import { policy } from '../core/policy.ts';
import { lexicalQuery, reciprocalRank, selectEvidence } from './evidence.ts';
import type { Evidence } from './evidence.ts';
type Hit = Omit<Evidence, 'id'> & {
    id: string;
    ordinal: number;
};
const source = `SELECT c.id,c.id AS "chunkId",d.id AS "documentId",v.id AS "versionId",d.name AS "documentName",c.page_number AS "pageNumber",c.content,c.kind,c.ordinal,c.source->>'method' AS "extractionMethod" FROM docground.chunks c JOIN docground.versions v ON v.workspace_id=c.workspace_id AND v.id=c.version_id JOIN docground.documents d ON d.workspace_id=v.workspace_id AND d.id=v.document_id AND d.active_version_id=v.id WHERE c.workspace_id=$1 AND d.status IN ('ready','partial') AND v.status IN ('ready','partial') AND v.embedding_model=$3 AND c.embedding IS NOT NULL AND ($2::uuid[] IS NULL OR d.id=ANY($2))`;
export async function retrieve(tx: Tx, workspaceId: string, scope: string[] | null, query: string, vector: number[]): Promise<Evidence[]> {
    const args = [workspaceId, scope, policy.embeddingModel];
    const semantic = await tx.query<Hit>(`${source} ORDER BY c.embedding <=> $4::vector,c.id LIMIT $5`, [...args, `[${vector.join(',')}]`, policy.candidatesPerSearch]);
    const lexical = lexicalQuery(query);
    const keywords = lexical ? await tx.query<Hit>(`${source} AND c.search_vector @@ websearch_to_tsquery('simple',$4) ORDER BY ts_rank_cd(c.search_vector,websearch_to_tsquery('simple',$4)) DESC,c.id LIMIT $5`, [...args, lexical, policy.candidatesPerSearch]) : { rows: [] as Hit[] };
    const ranked = reciprocalRank<Hit>([semantic.rows, keywords.rows]);
    // Expand nearby text only after ranking. All expansion uses the identical eligibility predicate.
    const seeds = ranked.slice(0, 8);
    const neighbors = seeds.length ? await tx.query<Hit>(`${source} AND EXISTS(SELECT 1 FROM jsonb_to_recordset($4::jsonb) AS s(version_id uuid,ordinal int) WHERE c.version_id=s.version_id AND abs(c.ordinal-s.ordinal)<=1) ORDER BY c.version_id,c.ordinal LIMIT 24`, [...args, JSON.stringify(seeds.map(s => ({ version_id: s.versionId, ordinal: s.ordinal })))]) : { rows: [] as Hit[] };
    const ordered: Hit[] = [];
    const seen = new Set<string>();
    for (const hit of ranked) {
        if (!seen.has(hit.id)) {
            seen.add(hit.id);
            ordered.push(hit);
        }
        if (seeds.some(s => s.id === hit.id)) {
            for (const near of neighbors.rows.filter(n => n.versionId === hit.versionId && Math.abs(n.ordinal - hit.ordinal) <= 1)) {
                if (!seen.has(near.id)) {
                    seen.add(near.id);
                    ordered.push(near);
                }
            }
        }
    }
    return selectEvidence(ordered, policy.evidenceChars);
}
