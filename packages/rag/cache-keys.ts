import { createHash, randomUUID } from 'node:crypto';
import type { Answer } from '../core/contracts.ts';
import type { Evidence } from './evidence.ts';
import { aiPolicy, estimateTokens } from '../core/ai-budget.ts';
import { isFollowup } from './routing.ts';

// Bump whenever prompt, retrieval, verification or interpretation changes.
export const answerCacheVersion = 'grounded-v13-independent-retrieval-2026-12-13';
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export type CacheDocument = {id:string; status:string; active_version_id:string|null; name:string; embedding_model:string|null};
export type CacheKeys = { exact:string; semantic:string|null };
export function unitPriceIntent(question:string):string|null {
    // Semantic reuse is intentionally restricted to equivalent, standalone
    // unit-price questions. Numbers, qualifiers, negation, currencies, dates,
    // scope, multiple items, taxes and quantities cannot disappear from a key.
    const q=question.trim();
    const patterns=[/^(?:what is|what['’]s) (?:the )?(?:unit (?:price|cost|rate)|price|cost) (?:of|for) (?:product |item )?([A-Za-z0-9][A-Za-z0-9_-]{1,39})\??$/i,/^how much does (?:product |item )?([A-Za-z0-9][A-Za-z0-9_-]{1,39}) cost\??$/i];
    const item=patterns.map(p=>p.exec(q)?.[1]).find(Boolean);
    return item&&/[a-z]/i.test(item)&&/\d/.test(item)?item:null;
}
function scopeKey(scope:string[]|null){return scope===null?null:[...scope].sort();}
export function answerKeys(question:string,revision:string,originalScope:string[]|null,effectiveScope:string[]|null,documents:CacheDocument[],models:{embedding:string;generation:string},hasContext:boolean,interpretation=''):CacheKeys|null {
    if(hasContext||isFollowup(question))return null;
    const state=documents.map(d=>[d.id,d.active_version_id,d.status,d.name,d.embedding_model]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])));
    const identity=[answerCacheVersion,revision,scopeKey(originalScope),scopeKey(effectiveScope),state,models.embedding,models.generation,interpretation];
    const intent=unitPriceIntent(question);
    return {exact:hash([...identity,'exact',question]),semantic:intent?hash([...identity,'unit-price',intent]):null};
}
export function queryEmbeddingKey(query:string,revision:string,scope:string[]|null,model:string):string {
    return hash(['query-vector-v1',revision,scopeKey(scope),model,query]);
}
export function reusableAnswer(answer:Answer,dependencies:string[]):boolean{
    if(answer.status!=='answered'||!answer.claims.length||!answer.citations.length||!dependencies.length||answer.metadataSources?.length)return false;
    const ids=new Set(answer.citations.map(c=>c.id));
    return ids.size===answer.citations.length&&answer.citations.every(c=>dependencies.includes(c.versionId)&&c.claimIndex>=0&&c.claimIndex<answer.claims.length&&answer.claims[c.claimIndex]!.citationIds.includes(c.id))&&answer.claims.every((c,index)=>c.citationIds.length>0&&c.citationIds.every(id=>answer.citations.some(s=>s.id===id&&s.claimIndex===index)));
}
// Cached citations stay source-bound but get new message-local identities.
export function copyCachedAnswer(answer:Answer):Answer {
    const mapping=new Map(answer.citations.map(c=>[c.id,randomUUID()]));
    return {...answer,claims:answer.claims.map(c=>({...c,citationIds:c.citationIds.map(id=>mapping.get(id)!)})),citations:answer.citations.map(c=>({...c,id:mapping.get(c.id)!}))};
}
export function validVector(vector:unknown,dimensions:number):vector is number[]{
    return Array.isArray(vector)&&vector.length===dimensions&&vector.every(v=>typeof v==='number'&&Number.isFinite(v))&&vector.some(v=>v!==0);
}
// Keep source rows whole (especially tables) and preserve original order. The
// final provider call checks the full serialized request including its schema.
export function boundEvidence(evidence:Evidence[],limit:number=aiPolicy.evidenceTokens):Evidence[]{
    let used=0;const result:Evidence[]=[];
    for(const e of evidence){
        const cost=estimateTokens(JSON.stringify({id:e.id,documentName:e.documentName,pageNumber:e.pageNumber,content:e.content,kind:e.kind,extractionMethod:e.extractionMethod}));
        if(used+cost>limit)continue;
        used+=cost;result.push(e);
    }
    return result;
}
