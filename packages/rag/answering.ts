import type { Answer, AnswerDraft } from '../core/contracts.ts';
import { trace, traceContent, traced } from '../core/trace.ts';
import { abstain, validateDraft, validateClaimBatch, screenEvidence, screenedEvidenceNotice, type Evidence } from './evidence.ts';
import { checkExplicitCalculations } from './calculations.ts';
import { groundedUnitCost, groundedPriceComparison, groundedDirectPrice } from './grounded-cost.ts';
import type { HistoryTurn } from './routing.ts';
import type { AnswerMode } from './intent.ts';
import { AppError } from '../core/errors.ts';
import {citationWindows} from './draft-protocol.ts';
import {answerLimits} from '../core/contracts.ts';

/** Only fixed, non-factual greetings bypass document retrieval. */
export function isGreeting(question: string): boolean {
    return /^(?:h+i+|h+e+l+o+|h+e+y+|good morning|good afternoon|good evening)(?: there)?[!.?\s]*$/i.test(question.trim());
}
export function greeting(): Answer {
    return { status: 'guidance', claims: [], citations: [], explanation: 'Hi! I can summarize your documents, explain concepts, and answer questions with source citations. What would you like to know?' };
}
/** Broad requests can be answered with the supported subset, not invented coverage. */
export function isOverviewQuestion(question: string): boolean {
    return /\b(?:summari[sz]e|summary|overview|archi?tecture|architectural|explain|describe|key points|main points|what .{0,100} about)\b/i.test(question)||/\b(?:entire|full|complete|all)\b.{0,60}\b(?:measurements?|dimensions?|specifications?|parameters?)\b/i.test(question);
}
/** Only short, direct single-fact requests qualify for the flat repair schema.
 * Multi-source comparisons, summaries and calculations keep their full schema. */
export function isSingleFactQuestion(question: string): boolean {
    return question.length <= 240 && !question.includes('\n') && !isOverviewQuestion(question) &&
        /^(?:what (?:is|was|are|were)|how (?:many|much)|when (?:is|was|did|does)|which)\b/i.test(question.trim()) &&
        !/\b(?:and|or|compare|comparison|versus|vs|difference|calculate|total cost|sum|multiply|each|all|both|across|between)\b/i.test(question);
}
export type DraftReason = 'missing_evidence' | 'invalid_citations' | 'unsupported_claims';
export type DraftRepair={accepted:string[]};
type AnsweringProvider = {
    draft: (question: string, evidence: Evidence[], reason?: DraftReason,repair?:DraftRepair,originalQuestion?:string) => Promise<AnswerDraft>;
    verify: (draft: AnswerDraft, evidence: Evidence[], question: string) => Promise<boolean>;
    review?: (draft: AnswerDraft, evidence: Evidence[], question: string) => Promise<boolean[]>;
};
type AnswerContext = {mode?:AnswerMode;originalQuestion?:string;previous?:HistoryTurn;resolved?:boolean;singleSource?:boolean;requiredDocumentIds?:string[]};
type Outcome = { answer: Answer; stage: string; attempts: number; draftClaims: number };

/** A narrowly proven structured operation can be evaluated by code. All other
 * factual answers require exact source validation and independent model review.
 * At most one new draft after a malformed or unsupported response. */
export async function answerFromEvidence(question: string, retrieved: Evidence[], provider: AnsweringProvider, context:AnswerContext={}): Promise<Outcome> {
    const screened = screenEvidence(retrieved);
    let evidence = screened.evidence;
    if (screened.flagged && !evidence.length) return { answer: abstain('The retrieved excerpts contained potential model-directed instructions but no remaining usable factual evidence. Check the original document.'), stage: 'instruction_screen_no_evidence', attempts: 0, draftClaims: 0 };
    if (!evidence.length) return { answer: abstain(), stage: 'no_retrieved_chunks', attempts: 0, draftClaims: 0 };
    const original=context.originalQuestion??question;
    const calculated=groundedUnitCost(original,context.previous,evidence);
    const compared=calculated?null:groundedPriceComparison(original,evidence,context.requiredDocumentIds);
    const priced=calculated||compared||!context.singleSource||screened.flagged?null:groundedDirectPrice(original,evidence);
    const deterministic=calculated??compared??priced;
    if(deterministic){
        const answer=validateDraft(deterministic,evidence);
        if(answer.status==='answered'&&answer.claims.length&&checkExplicitCalculations(original,answer.claims.map(c=>c.text))){
            trace(calculated?'answer.grounded_calculation':compared?'answer.grounded_comparison':'answer.grounded_price',{claims:answer.claims.length,citations:answer.citations.length});
            return {answer:{...answer,explanation:[calculated?'Calculated from the cited unit price and your requested quantity.':compared?'Compared equivalent unit prices in the requested documents.':'Directly read from the cited unit-price record.',screened.flagged?screenedEvidenceNotice:''].filter(Boolean).join(' ')},stage:calculated?'deterministic_calculation':compared?'deterministic_comparison':'deterministic_price',attempts:0,draftClaims:answer.claims.length};
        }
    }
    evidence=citationWindows(evidence);
    let reason: DraftReason | undefined;
    let conflictSeen = false;
    let draftClaims = 0;
    let partial:Answer|undefined;
    const mayReturnPartial=!context.requiredDocumentIds?.length&&context.mode!=='comparison'&&context.mode!=='calculation'&&(isOverviewQuestion(original)||context.mode==='overview'||context.mode==='analysis'||context.mode==='rephrase')&&!/\b(?:compare|comparison|versus|vs\.?|calculate|sum|total|difference|all|every|exact)\b/i.test(original);
    for (let attempt = 1; attempt <= 2; attempt++) {
        let draft:AnswerDraft;
        try { draft=await provider.draft(question,evidence,reason,partial?{accepted:partial.claims.map(c=>c.text)}:undefined,original); }
        catch(error) {
            if(!(error instanceof AppError)||error.code!=='AI_INVALID_RESPONSE')throw error;
            trace('answer.draft_protocol_invalid',{attempt});
            reason='invalid_citations';
            if(attempt===1)continue;
            break;
        }
        draftClaims = draft.claims.length;
        trace('answer.draft', { attempt, status: draft.status, claims: draft.claims.map((c,i) => ({ index: i, text: traceContent(c.text), supports: c.supports.map(s => ({ evidenceId: /^E\d{1,5}$/.test(s.evidenceId) ? s.evidenceId : 'invalid', quote: traceContent(s.quote) })) })) });
        conflictSeen ||= draft.status === 'conflicting_evidence';
        const batch=validateClaimBatch(draft,evidence);
        const answer=batch.answer;
        trace('answer.citation_validation',{attempt,draftClaims,validClaims:answer.claims.length,rejectedClaims:batch.rejected.length,status:answer.status});
        if (answer.claims.length) {
            // Repair must not silently resolve a previously reported conflict.
            if (!checkExplicitCalculations(original,answer.claims.map(c=>c.text))) {
                trace('answer.calculation_rejected',{attempt});
                reason='unsupported_claims';
            } else if(context.requiredDocumentIds?.some(id=>!answer.citations.some(c=>c.documentId===id))){
                trace('answer.incomplete_comparison',{attempt,required:context.requiredDocumentIds.length,cited:new Set(answer.citations.map(c=>c.documentId)).size});
                reason='missing_evidence';
            } else if (conflictSeen && answer.status !== 'conflicting_evidence') {
                reason = 'unsupported_claims';
            } else {
                // One independent review, not two provider calls. Preserve
                // verified portions of broad synthesis if repair still fails.
                const validCount=batch.draft.claims.length;
                const verdicts=await traced('answer.verify',{attempt,claims:validCount},async()=>provider.review?provider.review(batch.draft,evidence,question):Array(validCount).fill(await provider.verify(batch.draft,evidence,question)) as boolean[]);
                const complete=!batch.rejected.length&&verdicts.length===validCount&&verdicts.every(v=>v===true);
                if(complete){
                    const explanation=[answer.explanation,screened.flagged?screenedEvidenceNotice:'',isOverviewQuestion(original)||context.mode==='overview'?'This overview is limited to the information supported by the retrieved excerpts.':''].filter(Boolean).join(' ');
                    const result=partial&&mayReturnPartial&&!conflictSeen?mergeVerifiedAnswers(partial,answer):answer;
                    const note=partial?' Verified portions from both attempts are included; unverified details are not shown.':'';
                    return {answer:deduplicateClaims({...result,explanation:(explanation+note).trim()}),stage:partial?'verified_partial':attempt===1?'verified':'verified_after_repair',attempts:attempt,draftClaims};
                }
                if(mayReturnPartial&&!conflictSeen&&answer.status==='answered'&&verdicts.length===validCount){
                    const subset=reviewedSubset(answer,verdicts);
                    if(subset.claims.length)partial={...(partial?mergeVerifiedAnswers(partial,subset):subset),explanation:['I verified the following portions of your request; other details could not be supported by the retrieved evidence.',screened.flagged?screenedEvidenceNotice:''].filter(Boolean).join(' ')};
                }
                reason=batch.rejected.length?'invalid_citations':'unsupported_claims';
            }
        } else if (draft.status === 'clarification_required') {
            if(!context.resolved&&!context.requiredDocumentIds?.length&&!partial)return { answer, stage: 'clarification_required', attempts: attempt, draftClaims };
            reason='missing_evidence';
        } else if (draft.status === 'answered' || draft.status === 'conflicting_evidence') {
            reason = 'invalid_citations';
        } else {
            reason = 'missing_evidence';
            if ((!isOverviewQuestion(original) && !screened.flagged && !context.resolved && !context.requiredDocumentIds?.length) || attempt === 2) {if(partial&&!conflictSeen)break;return { answer, stage: 'model_abstained', attempts: attempt, draftClaims };}
        }
        trace('answer.repair_decision', { attempt, reason });
    }
    if(partial&&!conflictSeen)return {answer:deduplicateClaims(partial),stage:'verified_partial',attempts:2,draftClaims};
    return { answer: abstain('I found potentially relevant excerpts, but could not verify a reliable answer against them. Try a more specific question or select the relevant document.'), stage: reason ?? 'unverified', attempts: 2, draftClaims };
}

/** Remove only repeated text after successful verification. No factual content
 * is paraphrased or removed based on a similarity guess. */
export function deduplicateClaims(answer:Answer):Answer {
    const seen=new Map<string,number>(),claims:Answer['claims']=[],citations:Answer['citations']=[];
    for(const [oldIndex,claim] of answer.claims.entries()){
        const key=claim.text.normalize('NFKC').replace(/\s+/gu,' ').trim();
        let index=seen.get(key);
        if(index===undefined){index=claims.length;seen.set(key,index);claims.push({text:claim.text,citationIds:[]});}
        const target=claims[index]!;
        for(const c of answer.citations.filter(c=>c.claimIndex===oldIndex&&claim.citationIds.includes(c.id))){
            if(citations.some(x=>x.claimIndex===index&&x.chunkId===c.chunkId&&x.versionId===c.versionId&&x.quote===c.quote))continue;
            target.citationIds.push(c.id);citations.push({...c,claimIndex:index});
        }
    }
    return {...answer,claims,citations};
}

/** Keep only independently approved claims; remap source indices without
 * modifying the verified quotes or manufacturing new facts. */
export function reviewedSubset(answer:Answer,verdicts:boolean[]):Answer {
    const claims:Answer['claims']=[],citations:Answer['citations']=[];
    for(const [index,claim] of answer.claims.entries()){
        if(verdicts[index]!==true)continue;
        const mapped=answer.citations.filter(c=>c.claimIndex===index&&claim.citationIds.includes(c.id)).map(c=>({...c,claimIndex:claims.length}));
        if(!mapped.length)continue;
        claims.push({...claim,citationIds:mapped.map(c=>c.id)});
        citations.push(...mapped);
    }
    return {...answer,claims,citations};
}

/** Merge only independently approved claims. Keep bounded response size and
 * re-map source indices; never infer or rewrite a previously approved fact. */
function mergeVerifiedAnswers(a:Answer,b:Answer):Answer{
    const claims=[...a.claims],citations=[...a.citations];
    for(const [index,claim] of b.claims.entries()){
        if(claims.length>=answerLimits.claims)break;
        if(claims.some(c=>c.text.normalize('NFKC').replace(/\s+/g,' ').trim()===claim.text.normalize('NFKC').replace(/\s+/g,' ').trim()))continue;
        const sources=b.citations.filter(c=>c.claimIndex===index&&claim.citationIds.includes(c.id));
        if(!sources.length)continue;
        citations.push(...sources.map(c=>({...c,claimIndex:claims.length})));claims.push(claim);
    }
    return {...a,claims,citations};
}
