import type { Answer } from '../core/contracts.ts';
import { isSemanticWarning,isOcrAdvisory } from '../documents/health.ts';
import { checkExplicitCalculations } from './calculations.ts';
import { groundedDirectPrice,groundedUnitCost,listedUnitPriceIntent,quantityQuestion } from './grounded-cost.ts';
import { screenEvidence,validateDraft,type Evidence } from './evidence.ts';
import { recentTurn,type DocumentContext,type HistoryTurn } from './routing.ts';

export type RateDocument=DocumentContext&{warnings:string[]|null};
export type RateTarget={document:RateDocument;item:string;previous?:HistoryTurn};
/** A fully extracted document is not the same as a fully embedded document. */
export function completeExtractedText(doc:RateDocument):boolean {
    return doc.status==='ready'||(doc.status==='partial'&&Array.isArray(doc.warnings)&&
        doc.warnings.some(isSemanticWarning)&&doc.warnings.every(w=>isSemanticWarning(w)||isOcrAdvisory(w)));
}
const identifier=(s:string|undefined)=>!!s&&/^[A-Za-z0-9][A-Za-z0-9_-]{1,39}$/.test(s)&&/[a-z]/i.test(s)&&/\d/.test(s);
/** Select only an authorized current document. The retrieved rows must prove
 * every operand and the prior citation before an answer can be emitted. */
export function structuredRateTarget(question:string,docs:RateDocument[],history:HistoryTurn[]):RateTarget|undefined {
    const item=listedUnitPriceIntent(question);
    if(item&&docs.length===1&&docs[0]!.versionId&&completeExtractedText(docs[0]!))return {document:docs[0]!,item};
    if(!quantityQuestion(question))return;
    const previous=recentTurn(history,docs);
    if(!previous||previous.status!=='answered'||previous.contextRole==='discovery'||!previous.citations?.length||previous.sources.length!==1)return;
    const prior=previous.sources[0]!;
    const document=docs.find(d=>d.id===prior.documentId&&d.versionId===prior.versionId);
    if(!document||!document.versionId||!completeExtractedText(document))return;
    const priorItem=listedUnitPriceIntent(previous.question)??(quantityQuestion(previous.question)?
        /\bfor ([A-Za-z0-9][A-Za-z0-9_-]{1,39}), using the listed price per\b/.exec(previous.answer)?.[1]:undefined);
    if(!identifier(priorItem))return;
    return {document,item:priorItem!,previous};
}
/** Unknown, conflicting, non-native, screened or stale rows fall through to
 * normal verified RAG. Never turn a model's prior answer into source evidence. */
export function structuredRateAnswer(question:string,target:RateTarget,rows:Evidence[]):Answer|undefined {
    if(!rows.length||rows.some(e=>e.documentId!==target.document.id||e.versionId!==target.document.versionId||e.extractionMethod!=='pdf_text'))return;
    const screened=screenEvidence(rows);
    if(screened.flagged)return;
    // Historical or conditional rates need full semantic interpretation.
    if(screened.evidence.some(e=>/\b(?:historical|previous price|old price|expired|superseded|promotional|discounted|estimated price|not valid)\b/i.test(e.content)))return;
    const draft=target.previous?groundedUnitCost(question,target.previous,screened.evidence):groundedDirectPrice(question,screened.evidence);
    if(!draft)return;
    const answer=validateDraft(draft,screened.evidence);
    if(answer.status!=='answered'||!answer.claims.length||!checkExplicitCalculations(question,answer.claims.map(c=>c.text)))return;
    const note=target.previous?'Material subtotal calculated from the cited listed unit rate.':'Directly read from the cited rate in the current uploaded document.';
    return {...answer,explanation:note+(target.document.status==='partial'?' Semantic indexing is incomplete, but this exact source-based operation does not require vectors.':'')};
}

/** All exact hits must resolve to one current file; ambiguity stays in RAG. */
export function uniquelyLocatedRateDocument(docs:RateDocument[],rows:Evidence[]):RateDocument|undefined {
    const ids=new Set(rows.map(r=>r.documentId));
    if(ids.size!==1)return;
    const doc=docs.find(d=>d.id===rows[0]?.documentId&&d.versionId===rows[0]?.versionId);
    if(!doc||!completeExtractedText(doc)||rows.some(r=>r.versionId!==doc.versionId))return;
    return doc;
}
