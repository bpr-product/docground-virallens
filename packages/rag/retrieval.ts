import type { Tx } from '../database/db.ts';
import { policy } from '../core/policy.ts';
import { activeModels } from '../providers/ai.ts';
import { lexicalQuery, reciprocalRank, selectEvidence, prioritizeHits, identifierPatterns, prioritizeExact, selectDiscoveryEvidence, coverageMode, prioritizeCoverage, libraryWideQuestion, independentLibraryOverview } from './evidence.ts';
import { trace, traced, traceContent } from '../core/trace.ts';
import type { Evidence } from './evidence.ts';
import { rankRelevantEvidence } from './evidence-ranking.ts';
import {sourceStrings,tablePolicy,type TableCatalog,type TableDescriptor,type TableRow} from './structured-tables.ts';
type Hit = Omit<Evidence, 'id'> & {
    id: string;
    ordinal: number;
    distance?: number;
    lexicalRank?: number;
};
const source = `SELECT c.id,c.id AS "chunkId",d.id AS "documentId",v.id AS "versionId",d.name AS "documentName",c.page_number AS "pageNumber",c.content,c.kind,c.ordinal,c.source->>'method' AS "extractionMethod" FROM docground.chunks c JOIN docground.versions v ON v.workspace_id=c.workspace_id AND v.id=c.version_id JOIN docground.documents d ON d.workspace_id=v.workspace_id AND d.id=v.document_id AND d.active_version_id=v.id WHERE c.workspace_id=$1 AND d.status IN ('ready','partial') AND v.status IN ('ready','partial') AND (v.embedding_model IS DISTINCT FROM $3::text OR c.embedding IS NULL OR vector_dims(c.embedding)=$4) AND ($2::uuid[] IS NULL OR d.id=ANY($2))`;
const structuralSource = `SELECT c.id,c.id AS "chunkId",d.id AS "documentId",v.id AS "versionId",d.name AS "documentName",c.page_number AS "pageNumber",c.content,c.kind,c.ordinal,c.source AS structure,c.source->>'method' AS "extractionMethod" FROM docground.chunks c JOIN docground.versions v ON v.workspace_id=c.workspace_id AND v.id=c.version_id JOIN docground.documents d ON d.workspace_id=v.workspace_id AND d.id=v.document_id AND d.active_version_id=v.id WHERE c.workspace_id=$1 AND d.status IN ('ready','partial') AND v.status IN ('ready','partial') AND ($2::uuid[] IS NULL OR d.id=ANY($2))`;
/** Read parent table descriptors from existing parser metadata, bounded by
 * groups rather than nearest-neighbor rows. Both catalog and row reads are
 * restricted by workspace, current version and authorized scope. */
export async function readTableCatalog(tx:Tx,workspaceId:string,scope:string[]|null):Promise<TableCatalog>{
    type Raw={documentId:string;versionId:string;documentName:string;pageNumber:number;tableIndex:unknown;rowCount:number;headers:unknown;sample:unknown;heading:string};
    const sql=`WITH eligible AS (${structuralSource} AND c.kind='table'),
    numbered AS (
        SELECT *,row_number() OVER(PARTITION BY "documentId","versionId","pageNumber",structure->'table' ORDER BY ordinal,id) AS pos FROM eligible
    ), groups AS (
        SELECT "documentId","versionId","documentName","pageNumber",structure->'table' AS "tableIndex",
            count(*)::int AS "rowCount",min(ordinal) AS first_ordinal,
            (jsonb_agg(structure->'headers') FILTER(WHERE pos=1))->0 AS headers,
            jsonb_agg(left(content,320) ORDER BY ordinal) FILTER(WHERE pos<=2) AS sample
        FROM numbered GROUP BY "documentId","versionId","documentName","pageNumber",structure->'table'
    )
    SELECT g.*,coalesce((SELECT string_agg(h.content,E'\\n' ORDER BY h.ordinal) FROM (
        SELECT left(c.content,180) AS content,c.ordinal FROM docground.chunks c
        WHERE c.workspace_id=$1 AND c.version_id=g."versionId" AND c.page_number=g."pageNumber"
          AND c.ordinal<g.first_ordinal AND c.kind='text' ORDER BY c.ordinal DESC LIMIT 4
    ) h),'') AS heading
    FROM groups g ORDER BY g."documentName",g."pageNumber",g.first_ordinal LIMIT $3`;
    const result=await tx.query<Raw>(sql,[workspaceId,scope,tablePolicy.maxTables+1]);
    const tables:TableDescriptor[]=[];
    let complete=result.rows.length<=tablePolicy.maxTables;
    for(const row of result.rows.slice(0,tablePolicy.maxTables)){
        const headers=sourceStrings(row.headers,tablePolicy.maxHeaderChars);
        const sample=sourceStrings(row.sample,320);
        if(typeof row.tableIndex!=='number'||!Number.isSafeInteger(row.tableIndex)||row.tableIndex<0||!headers||!sample||row.rowCount<1){complete=false;continue;}
        tables.push({key:'T'+(tables.length+1),documentId:row.documentId,versionId:row.versionId,documentName:row.documentName,pageNumber:row.pageNumber,
            table:row.tableIndex,rowCount:row.rowCount,headers,heading:row.heading,sample});
    }
    return {tables,complete};
}
export async function readTableRows(tx:Tx,workspaceId:string,scope:string[]|null,tables:TableDescriptor[]):Promise<TableRow[]>{
    if(!tables.length||tables.length>tablePolicy.maxTables||tables.reduce((n,t)=>n+t.rowCount,0)>tablePolicy.maxRows)return [];
    const keys=tables.map(t=>({document_id:t.documentId,version_id:t.versionId,page_number:t.pageNumber,table_index:t.table}));
    const result=await tx.query<Omit<TableRow,'id'>&{id:string}>(
        structuralSource+` AND c.kind='table' AND EXISTS(SELECT 1 FROM jsonb_to_recordset($3::jsonb) AS s(document_id uuid,version_id uuid,page_number int,table_index int)
        WHERE d.id=s.document_id AND v.id=s.version_id AND c.page_number=s.page_number AND c.source->'table'=to_jsonb(s.table_index))
        ORDER BY d.id,c.ordinal,c.id LIMIT $4`,[workspaceId,scope,JSON.stringify(keys),tablePolicy.maxRows+1]);
    return result.rows.map((r,i)=>({...r,id:'E'+(i+1)}));
}
/** Read all exact matching chunks in the resolved current document, not a
 * vector top-k. If the bound is exceeded do not hide possible conflicts. */
export async function retrieveStructuredRateEvidence(tx:Tx,workspaceId:string,scope:string[]|null,versionId:string|null,item:string):Promise<Evidence[]|null>{
    if(!/^[A-Za-z0-9][A-Za-z0-9_-]{1,39}$/.test(item)||!/[a-z]/i.test(item)||!/\d/.test(item))return null;
    const pattern='\\m'+item.replace(/-/g,'[-‐‑‒–—−]')+'\\M';
    const result=await tx.query<Hit>(source+' AND ($5::uuid IS NULL OR v.id=$5) AND c.content ~* $6 ORDER BY d.id,c.ordinal,c.id LIMIT 65',[workspaceId,scope,activeModels.embedding,activeModels.dimensions,versionId,pattern]);
    if(result.rows.length>64)return null;
    return result.rows.map((row,i)=>({...row,id:'E'+(i+1)}));
}
/** Literal document search does not need embeddings or a generation call.
 * All candidates use the same current-version and workspace eligibility
 * predicate as normal retrieval. Require all query words, not a broad OR. */
export async function retrieveDocumentSearch(tx:Tx,workspaceId:string,scope:string[]|null,topic:string):Promise<Evidence[]>{
    const sql=`WITH matching AS (${source} AND (
        c.search_vector @@ plainto_tsquery('simple',$5) OR
        to_tsvector('english',c.content) @@ plainto_tsquery('english',$5)
    )), ranked AS (
        SELECT *,row_number() OVER(PARTITION BY "documentId" ORDER BY (length(content)>=40) DESC,
        GREATEST(ts_rank_cd(to_tsvector('simple',content),plainto_tsquery('simple',$5)),ts_rank_cd(to_tsvector('english',content),plainto_tsquery('english',$5))) DESC,ordinal,id) AS pos FROM matching
    ) SELECT * FROM ranked WHERE pos<=6 ORDER BY pos,"documentId",ordinal,id LIMIT 120`;
    const result=await tx.query<Hit>(sql,[workspaceId,scope,activeModels.embedding,activeModels.dimensions,topic]);
    return result.rows.map((r,i)=>({...r,id:'E'+(i+1)}));
}
export async function retrieve(tx: Tx, workspaceId: string, scope: string[] | null, query: string, vector: number[]|null, originalQuery = query, searchableCount: number | null = scope?.length ?? null, pinnedChunkIds: string[] = [], plannedMode:'document'|'page'|null=null): Promise<Evidence[]> {
    const args = [workspaceId, scope, activeModels.embedding, activeModels.dimensions];
    const requestedMode=coverageMode(originalQuery,searchableCount)??plannedMode;
    const topicOverview=requestedMode==='document'&&!libraryWideQuestion(originalQuery);
    const mode=topicOverview?null:requestedMode;
    const semanticSource=source.replace(' FROM docground.chunks', ',CASE WHEN v.embedding_model=$3 AND vector_dims(c.embedding)=$4 THEN c.embedding <=> $5::vector END AS distance FROM docground.chunks')+' AND v.embedding_model=$3 AND c.embedding IS NOT NULL AND vector_dims(c.embedding)=$4';
    // One bounded result set, not one provider request per document. The partition
    // keys below are fixed constants, never user-provided SQL.
    const partition=mode==='page'?'"documentId","pageNumber"':'"documentId"';
    const semanticOrder='(CASE WHEN length(content)<24 THEN 0.16 WHEN length(content)<55 THEN 0.06 ELSE 0 END)+distance NULLS LAST,id';
    const uniqueSemantic=`WITH scored AS (${semanticSource}), duplicates AS (
        SELECT *,row_number() OVER(PARTITION BY "versionId",content ORDER BY ordinal,id) AS duplicate_pos FROM scored
    ), unique_rows AS (SELECT * FROM duplicates WHERE duplicate_pos=1)`;
    const semanticSql=mode?`${uniqueSemantic}, ranked AS (SELECT *,row_number() OVER(PARTITION BY ${partition} ORDER BY ${semanticOrder}) AS coverage_pos FROM unique_rows) SELECT * FROM ranked ORDER BY coverage_pos,${semanticOrder} LIMIT $6`:`${uniqueSemantic} SELECT * FROM unique_rows ORDER BY ${semanticOrder} LIMIT $6`;
    const semantic = vector?await traced('search.semantic', { model: activeModels.embedding, dimensions: vector.length, coverageMode:mode }, () => tx.query<Hit>(semanticSql, [...args, `[${vector.join(',')}]`, policy.candidatesPerSearch])):{rows:[] as Hit[]};
    const lexical = lexicalQuery(originalQuery === query ? query : `${originalQuery} ${query}`);
    const nameVector = `to_tsvector('simple',regexp_replace(d.name,'[^[:alnum:]]+',' ','g'))`;
    const keywords = lexical ? await traced('search.keyword', { query: traceContent(lexical) }, () => tx.query<Hit>(`${source} AND (c.search_vector @@ websearch_to_tsquery('simple',$5) OR to_tsvector('english',c.content) @@ websearch_to_tsquery('english',$5) OR ${nameVector} @@ websearch_to_tsquery('simple',$5)) ORDER BY GREATEST(ts_rank_cd(c.search_vector,websearch_to_tsquery('simple',$5)),ts_rank_cd(to_tsvector('english',c.content),websearch_to_tsquery('english',$5))) DESC,ts_rank_cd(${nameVector},websearch_to_tsquery('simple',$5)) DESC,c.ordinal,c.id LIMIT $6`, [...args, lexical, policy.candidatesPerSearch])) : { rows: [] as Hit[] };
    const patterns = identifierPatterns(`${originalQuery} ${query}`);
    const exact = patterns.length ? await traced('search.exact_identifier', { identifiers: patterns.length }, () => tx.query<Hit>(`${source} AND c.content ~* ANY($5::text[]) ORDER BY (c.kind='table') DESC,c.ordinal,c.id LIMIT $6`, [...args, patterns, policy.candidatesPerSearch])) : { rows: [] as Hit[] };
    // Re-read prior cited chunks through the SAME workspace/current-version
    // predicate. Browser IDs and prior answer text are never source evidence.
    const pinned = pinnedChunkIds.length ? await tx.query<Hit>(`${source} AND c.id=ANY($5::uuid[]) ORDER BY array_position($5::uuid[],c.id) LIMIT 8`, [...args,pinnedChunkIds.slice(0,8)]) : {rows:[] as Hit[]};
    // Representative page/document coverage when vector search is unavailable.
    const opening=mode?await tx.query<Hit>(`WITH eligible AS (${source}), duplicates AS (
        SELECT *,row_number() OVER(PARTITION BY "versionId",content ORDER BY ordinal,id) AS duplicate_pos FROM eligible
    ), page_ranked AS (
        SELECT *,row_number() OVER(PARTITION BY "documentId","pageNumber" ORDER BY (length(content)>=80) DESC,(kind='table') DESC,least(length(content),800) DESC,ordinal,id) AS page_pos FROM duplicates WHERE duplicate_pos=1
    ), ranked AS (
        SELECT *,row_number() OVER(PARTITION BY ${partition} ORDER BY page_pos,"pageNumber",ordinal,id) AS pos FROM page_ranked
    ) SELECT * FROM ranked ORDER BY pos,page_pos,"pageNumber",ordinal,id LIMIT $5`,[...args,policy.candidatesPerSearch]):{rows:[] as Hit[]};
    const fused=reciprocalRank<Hit>([semantic.rows,keywords.rows,opening.rows]);
    const reranked=rankRelevantEvidence(query,fused,!!mode);
    const direct=prioritizeExact<Hit>([...pinned.rows,...exact.rows],reranked);
    // Cross-library and whole-document operations retain deliberate coverage.
    // Topic requests no longer force unrelated documents/pages into early slots.
    const coverageCandidates=mode?prioritizeExact<Hit>(opening.rows,direct):direct;
    const ranked=mode?prioritizeExact<Hit>([...pinned.rows,...exact.rows],prioritizeCoverage(coverageCandidates,mode,Math.min(24,policy.candidatesPerSearch))):direct;
    const summarize = (rows: Hit[]) => rows.map((r, index) => ({ rank: index + 1, distance: r.distance, chunkId: r.chunkId, page: r.pageNumber, ordinal: r.ordinal, kind: r.kind, documentId: r.documentId, chars: r.content.length, preview: traceContent(r.content) }));
    trace('search.candidates', { semantic: semantic.rows.length, keyword: keywords.rows.length, exact: exact.rows.length, merged: ranked.length, semanticHits: summarize(semantic.rows.slice(0, 10)), keywordHits: summarize(keywords.rows.slice(0, 10)), exactHits: summarize(exact.rows) });
    // Expand nearby text only after ranking. All expansion uses the identical eligibility predicate.
    const seeds = ranked.slice(0, requestedMode?12:8);
    const neighbors = seeds.length ? await tx.query<Hit>(`${source} AND EXISTS(SELECT 1 FROM jsonb_to_recordset($5::jsonb) AS s(version_id uuid,ordinal int,page_number int) WHERE c.version_id=s.version_id AND c.page_number=s.page_number AND abs(c.ordinal-s.ordinal)<=1) ORDER BY c.version_id,c.ordinal LIMIT 24`, [...args, JSON.stringify(seeds.map(s => ({ version_id: s.versionId, ordinal: s.ordinal, page_number:s.pageNumber })))]) : { rows: [] as Hit[] };
    const anchorNeighbors=neighbors.rows.filter(n=>[...pinned.rows,...exact.rows].some(a=>a.versionId===n.versionId&&a.pageNumber===n.pageNumber&&Math.abs(a.ordinal-n.ordinal)<=1));
    const ordered=prioritizeExact<Hit>([...pinned.rows,...exact.rows,...anchorNeighbors],prioritizeHits<Hit>(ranked,neighbors.rows,requestedMode?12:8));
    const evidence = selectEvidence(ordered, policy.evidenceChars);
    trace('search.evidence', { neighborCount: neighbors.rows.length, count: evidence.length, characters: evidence.reduce((n,e) => n + e.content.length, 0), pages: [...new Set(evidence.map(e => e.pageNumber))], sources: evidence.map(e => ({ id: e.id, chunkId: e.chunkId, documentId: e.documentId, versionId: e.versionId, page: e.pageNumber, kind: e.kind, chars: e.content.length, preview: traceContent(e.content) })) });
    return evidence;
}

/** Bounded, per-document search prevents one verbose PDF from monopolizing discovery.
 * This is sampled semantic discovery, not a persisted document classifier or exhaustive count.
 */
export async function retrieveDiscovery(tx: Tx, workspaceId: string, scope: string[] | null, topic: string, vector: number[]|null): Promise<Evidence[]> {
    const args = [workspaceId, scope, activeModels.embedding, activeModels.dimensions, vector?`[${vector.join(',')}]`:null, lexicalQuery(topic), 12];
    // Discovery can stem plural words without changing exact-identifier retrieval.
    // This adds CPU cost on large libraries; a persisted document summary index is
    // the planned scaling path. The existing workspace and model guards still apply.
    const scored = source.replace(' FROM docground.chunks', `,CASE WHEN v.embedding_model=$3 AND vector_dims(c.embedding)=$4 THEN c.embedding <=> $5::vector END AS distance,GREATEST(ts_rank_cd(c.search_vector,websearch_to_tsquery('simple',$6)),ts_rank_cd(to_tsvector('english',c.content),websearch_to_tsquery('english',$6))) AS "lexicalRank" FROM docground.chunks`);
    const result = await traced('discovery.candidates', { candidateDocumentLimit: 12, topic: traceContent(topic) }, () => tx.query<Hit>(`WITH scored AS (${scored}), duplicates AS (
        SELECT *,row_number() OVER(PARTITION BY "documentId",content ORDER BY ordinal,id) AS duplicate_pos FROM scored
    ), ranked AS (
        SELECT *,row_number() OVER(PARTITION BY "documentId" ORDER BY (CASE WHEN length(content)<24 THEN 0.18 WHEN length(content)<55 THEN 0.08 ELSE 0 END)+distance NULLS LAST,"lexicalRank" DESC,"pageNumber",ordinal,id) AS semantic_pos,
        row_number() OVER(PARTITION BY "documentId" ORDER BY "lexicalRank" DESC,(length(content)>=40) DESC,distance NULLS LAST,id) AS lexical_pos,
        row_number() OVER(PARTITION BY "documentId" ORDER BY (length(content)>=80) DESC,"pageNumber",least(length(content),650) DESC,ordinal,id) AS opening_pos FROM duplicates WHERE duplicate_pos=1
    ), chosen AS (SELECT "documentId",min(distance) AS best_distance,max("lexicalRank") AS best_keyword FROM ranked GROUP BY "documentId" ORDER BY best_distance NULLS LAST,best_keyword DESC,"documentId" LIMIT $7)
    SELECT r.* FROM ranked r JOIN chosen d USING ("documentId") WHERE semantic_pos<=5 OR (lexical_pos<=3 AND "lexicalRank">0) OR opening_pos<=3
    ORDER BY d.best_distance,d."documentId",CASE WHEN lexical_pos=1 AND "lexicalRank">0 THEN 0 WHEN semantic_pos=1 THEN 1 WHEN opening_pos=1 THEN 2 WHEN lexical_pos<=3 AND "lexicalRank">0 THEN 3 WHEN semantic_pos<=5 THEN 4 ELSE 5 END,r.semantic_pos,r.id`, args));
    const evidence = selectDiscoveryEvidence(result.rows,policy.evidenceChars);
    trace('discovery.evidence', { documents: new Set(evidence.map(e => e.documentId)).size, chunks: evidence.length, sources: evidence.map(e => ({ id: e.id, documentId: e.documentId, versionId: e.versionId, page: e.pageNumber, preview: traceContent(e.content) })) });
    return evidence;
}
