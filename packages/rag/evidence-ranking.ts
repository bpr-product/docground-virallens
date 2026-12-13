import type { Evidence } from './evidence.ts';
/** Query-independent formatting words have no evidential significance. Content
 * terms remain domain agnostic; no file names or business facts are encoded. */
const stop=new Set('a an and are as at be by can could did do does for from give had has have how i in into is it its list me my of on or our please provide show tell that the their them these they this those to was we were what when where which who why will with would you your all entire complete full summary summarize summarise overview key points main details detailed information document documents file files pdf pdfs report reports'.split(' '));
const stem=(s:string)=>s.length>4&&s.endsWith('s')&&!s.endsWith('ss')?s.slice(0,-1):s;
function tokens(text:string):string[]{
    return (text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]).filter(t=>!stop.has(t)).map(stem);
}
type Ranked=Pick<Evidence,'documentId'|'content'|'kind'|'pageNumber'>&{id:string;score?:number};
/** Second-stage lightweight ranking on top of the hybrid candidate pool.
 * Reward weighted query coverage and document-level topic evidence, but retain
 * every candidate, including semantically retrieved paraphrases. Explicit
 * anchors are preserved by the caller. No hard document classification. */
export function rankRelevantEvidence<T extends Ranked>(question:string,rows:T[],scopeWide=false):T[]{
    if(rows.length<2)return rows;
    const query=[...new Set(tokens(question))].slice(0,32);
    if(!query.length)return rows;
    const bags=rows.map(row=>new Set(tokens(row.content)));
    const weight=query.map(t=>Math.log(1+(rows.length+1)/(1+bags.filter(b=>b.has(t)).length)));
    const total=weight.reduce((a,b)=>a+b,0)||1;
    const matches=bags.map(b=>query.reduce((sum,t,i)=>sum+(b.has(t)?weight[i]!:0),0)/total);
    const affinity=new Map<string,number>();
    for(const [i,row] of rows.entries())affinity.set(row.documentId,Math.max(affinity.get(row.documentId)??0,matches[i]!));
    // Score relative rank rather than raw distance across heterogeneous search
    // channels. Keep the best lexical/semantic candidates ahead of expansion.
    return rows.map((row,i)=>{
        const rank=1-i/rows.length;
        const meaningful=row.kind==='table'||row.content.trim().length>=40;
        const quality=meaningful?0.18:row.content.trim().length>=15?0:-0.25;
        const topic=matches[i]!;
        return {row,i,value:rank+1.25*topic+(scopeWide?0:0.65*(affinity.get(row.documentId)??0))+quality};
    }).sort((a,b)=>b.value-a.value||a.i-b.i).map(r=>r.row);
}

/** Select full, original passages and compact only repeated transport metadata.
 * The same evidence IDs map back to the untouched server-owned chunks. */
export function evidencePacket(evidence:Evidence[]){
    const docs=new Map<string,{key:string;name:string}>();
    const passages=evidence.map(e=>{
        const identity=e.documentId+':'+e.versionId;
        let doc=docs.get(identity);
        if(!doc){doc={key:'D'+(docs.size+1),name:e.documentName};docs.set(identity,doc);}
        return {id:e.id,document:doc.key,page:e.pageNumber,kind:e.kind,...(e.extractionMethod==='ocr'?{ocr:true}:{}),text:e.content};
    });
    return {documents:[...docs.values()],passages};
}
