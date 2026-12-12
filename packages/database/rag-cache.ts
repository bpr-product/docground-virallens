import type { Tx } from './db.ts';
import type { Answer } from '../core/contracts.ts';
import { aiPolicy } from '../core/ai-budget.ts';
import { copyCachedAnswer, reusableAnswer, validVector, type CacheKeys } from '../rag/cache-keys.ts';

// All functions run inside the caller's authenticated workspace transaction
// and revision lock. No global role or external provider call is used here.
export async function readCachedAnswer(tx:Tx,workspaceId:string,revision:string,keys:CacheKeys):Promise<{answer:Answer;dependencies:string[];hit:'exact'|'semantic'}|null>{
    const {rows}=await tx.query<{cache_key:string;answer:Answer;dependencies:string[];dependency_count:number}>(`SELECT a.cache_key,a.dependency_count,m.answer,ARRAY(SELECT md.version_id FROM docground.message_dependencies md WHERE md.workspace_id=a.workspace_id AND md.message_id=m.id ORDER BY md.version_id) AS dependencies
        FROM docground.answer_cache a JOIN docground.messages m ON m.workspace_id=a.workspace_id AND m.id=a.message_id
        WHERE a.workspace_id=$1 AND a.revision=$2 AND m.knowledge_revision=$2 AND a.expires_at>now() AND m.answer->>'status'='answered'
        AND (a.cache_key=$3 OR ($4::text IS NOT NULL AND a.semantic_key=$4))
        AND NOT EXISTS(SELECT 1 FROM docground.message_dependencies md WHERE md.workspace_id=a.workspace_id AND md.message_id=m.id AND NOT EXISTS(SELECT 1 FROM docground.versions v JOIN docground.documents d ON d.workspace_id=v.workspace_id AND d.active_version_id=v.id WHERE v.workspace_id=md.workspace_id AND v.id=md.version_id AND v.status IN ('ready','partial') AND d.status IN ('ready','partial')))
        ORDER BY (a.cache_key=$3) DESC,a.expires_at DESC LIMIT 3`,[workspaceId,revision,keys.exact,keys.semantic]);
    for(const row of rows){
        if(row.dependencies.length!==row.dependency_count||!reusableAnswer(row.answer,row.dependencies))continue;
        return {answer:copyCachedAnswer(row.answer),dependencies:row.dependencies,hit:row.cache_key===keys.exact?'exact':'semantic'};
    }
    return null;
}
export async function writeCachedAnswer(tx:Tx,workspaceId:string,revision:string,keys:CacheKeys,messageId:string,answer:Answer,dependencies:string[],allowSemantic:boolean):Promise<void>{
    if(!reusableAnswer(answer,dependencies))return;
    await tx.query(`INSERT INTO docground.answer_cache(workspace_id,cache_key,semantic_key,revision,message_id,dependency_count,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+($7*interval '1 minute')) ON CONFLICT(workspace_id,cache_key) DO UPDATE SET semantic_key=EXCLUDED.semantic_key,revision=EXCLUDED.revision,message_id=EXCLUDED.message_id,dependency_count=EXCLUDED.dependency_count,expires_at=EXCLUDED.expires_at`,[workspaceId,keys.exact,allowSemantic?keys.semantic:null,revision,messageId,dependencies.length,aiPolicy.cacheMinutes]);
    await tx.query(`DELETE FROM docground.answer_cache a WHERE a.workspace_id=$1 AND (a.expires_at<=now() OR a.cache_key IN(SELECT b.cache_key FROM docground.answer_cache b WHERE b.workspace_id=$1 ORDER BY b.expires_at DESC,b.cache_key OFFSET $2))`,[workspaceId,aiPolicy.cacheEntries]);
}
export async function readQueryEmbedding(tx:Tx,workspaceId:string,conversationId:string,revision:string,key:string,model:string,dimensions:number):Promise<number[]|null>{
    const {rows:[row]}=await tx.query<{vector:string}>(`SELECT embedding::text AS vector FROM docground.query_embedding_cache WHERE workspace_id=$1 AND conversation_id=$2 AND revision=$3 AND cache_key=$4 AND model=$5 AND expires_at>now() AND vector_dims(embedding)=$6`,[workspaceId,conversationId,revision,key,model,dimensions]);
    if(!row)return null;
    try{const vector:unknown=JSON.parse(row.vector);return validVector(vector,dimensions)?vector:null;}catch{return null;}
}
export async function writeQueryEmbedding(tx:Tx,workspaceId:string,conversationId:string,revision:string,key:string,model:string,vector:number[],dimensions:number):Promise<void>{
    if(!validVector(vector,dimensions))return;
    await tx.query(`INSERT INTO docground.query_embedding_cache(workspace_id,conversation_id,cache_key,revision,model,embedding,expires_at) VALUES($1,$2,$3,$4,$5,$6::vector,now()+($7*interval '1 minute')) ON CONFLICT(workspace_id,conversation_id,cache_key) DO UPDATE SET revision=EXCLUDED.revision,model=EXCLUDED.model,embedding=EXCLUDED.embedding,expires_at=EXCLUDED.expires_at`,[workspaceId,conversationId,key,revision,model,`[${vector.join(',')}]`,aiPolicy.cacheMinutes]);
    await tx.query(`DELETE FROM docground.query_embedding_cache a WHERE a.workspace_id=$1 AND (a.expires_at<=now() OR (a.conversation_id,a.cache_key) IN(SELECT b.conversation_id,b.cache_key FROM docground.query_embedding_cache b WHERE b.workspace_id=$1 ORDER BY b.expires_at DESC,b.conversation_id,b.cache_key OFFSET $2))`,[workspaceId,aiPolicy.cacheEntries]);
}
