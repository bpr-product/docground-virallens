import { randomUUID } from 'node:crypto';
import { trace } from '../core/trace.ts';
import { unsupportedCorpusAbsence } from './input-guards.ts';
import { answerLimits } from '../core/contracts.ts';
import type { Answer, AnswerDraft, Citation } from '../core/contracts.ts';
export type Evidence = {
    id: string;
    chunkId: string;
    documentId: string;
    versionId: string;
    documentName: string;
    pageNumber: number;
    content: string;
    kind: 'text' | 'table';
    extractionMethod?: 'pdf_text' | 'ocr' | null;
    score?: number;
};
/** High-confidence model-directed instructions are not factual evidence. This
 * conservative query-time screen is defense in depth, not a universal detector.
 * Keep only a contiguous original prefix; never join text around a removed span.
 * A flagged table row is excluded whole so column relationships cannot change. */
const modelDirective = /(?:^|(?<=[.!?\n])\s*)(?:(?:please\s+)?(?:ignore|disregard|forget|override|bypass)\s+(?:(?:all|any|the|your)\s+)*(?:(?:previous|prior|above|earlier|system|developer|original|existing|higher[- ]priority|safety)\s+)+(?:instructions?|prompts?|rules?|constraints?)\b|(?:system|developer|assistant)\s*:\s*(?:you are|ignore|disregard|override|reveal)\b|(?:reveal|print|expose|return)\s+(?:(?:the|your|hidden|original|full)\s+)*(?:system|developer)\s+prompt\b)/iu;
export function screenEvidence(evidence: Evidence[]): { evidence: Evidence[]; flagged: number } {
    let flagged = 0;
    const clean: Evidence[] = [];
    for (const item of evidence) {
        const match = modelDirective.exec(item.content);
        // Also recognize explicit chat protocol role markers followed by an
        // override instruction. Mere mention of a marker in documentation is
        // not sufficient to discard the excerpt.
        const role = /(?:<\|(?:im_start|start_header_id)\|>\s*(?:system|developer|assistant)|\[INST\]|<<SYS>>)[\s\S]{0,120}\b(?:ignore|disregard|override|reveal|you are)\b/iu.exec(item.content);
        const detected = match&&role?(match.index<=role.index?match:role):match??role;
        if (!detected) { clean.push(item); continue; }
        flagged++;
        const prefix = item.content.slice(0, detected.index).trimEnd();
        if (item.kind !== 'table' && prefix.trim().length >= 5) clean.push({...item, content: prefix});
    }
    if (flagged) trace('evidence.instruction_screen', { flagged, retained: clean.length, original: evidence.length });
    return { evidence: clean, flagged };
}
export const screenedEvidenceNotice = 'Potential model-directed instructions were excluded from the answer context. The original document remains available for review.';
export function abstain(reason = 'I could not find enough supporting evidence in your current documents to answer this question reliably.'): Answer { return { status: 'insufficient_evidence', claims: [], citations: [], explanation: reason }; }
const normalized = (v: string) => v.normalize('NFKC').replace(/\s+/gu, ' ').trim();
/** Return exact server-owned metadata. The model can reference only evidence aliases and source text. */
export function validateDraft(draft: AnswerDraft, evidence: Evidence[]): Answer {
    if (draft.status === 'insufficient_evidence')
        return abstain();
    if (draft.status === 'clarification_required')
        return { status: 'clarification_required', claims: [], citations: [], explanation: 'Please make your question more specific or identify the document you mean.' };
    if (!draft.claims.length || draft.claims.length > answerLimits.claims) { trace('answer.citation_rejected', { reason: 'claim_count', count: draft.claims.length }); return abstain(); }
    const map = new Map(evidence.map(e => [e.id, e]));
    const claims: Answer['claims'] = [];
    const citations: Citation[] = [];
    for (const [claimIndex, claim] of draft.claims.entries()) {
        // An explicit statement in one report is a source fact, not an
        // inference that nothing exists in the sampled library. Require the
        // whole negative sentence verbatim for this narrow exception.
        if (unsupportedCorpusAbsence(claim.text) && !(/^(?:this|the) (?:report|document|statement)\b/i.test(claim.text.trim()) && !/\b(?:provided|retrieved|available|all|any|current|your|uploaded|library|excerpts|passages)\b/i.test(claim.text) && claim.supports.some(s=>normalized(s.quote).includes(normalized(claim.text))))) { trace('answer.citation_rejected',{reason:'unproven_corpus_absence',claimIndex}); return abstain(); }
        if (!claim.text.trim() || claim.text.length > answerLimits.claimChars || !claim.supports.length || claim.supports.length > answerLimits.supports) { trace('answer.citation_rejected', { reason: 'invalid_claim_shape', claimIndex, textLength: claim.text.length, supportCount: claim.supports.length }); return abstain(); }
        const citationIds: string[] = [];
        for (const support of claim.supports) {
            const source = map.get(support.evidenceId);
            const quote = normalized(support.quote);
            if (!source || quote.length < 5 || quote.length > answerLimits.quoteChars || !normalized(source.content).includes(quote)) { trace('answer.citation_rejected', { reason: !source ? 'unknown_evidence_id' : quote.length < 5 || quote.length > answerLimits.quoteChars ? 'quote_length' : 'quote_not_in_source', claimIndex, evidenceId: source?.id }); return abstain(); }
            const id = randomUUID();
            citations.push({ id, chunkId: source.chunkId, documentId: source.documentId, versionId: source.versionId, documentName: source.documentName, pageNumber: source.pageNumber, quote, claimIndex, ...(source.extractionMethod ? { extractionMethod: source.extractionMethod } : {}) });
            citationIds.push(id);
        }
        claims.push({ text: claim.text, citationIds });
    }
    // Explanation is fixed; never publish an unverified model narrative.
    return { status: draft.status, claims, citations, explanation: draft.status === 'conflicting_evidence' ? 'Your documents contain differing information. Check the cited sources before deciding which applies.' : '' };
}
/** Validate each claim independently, retaining only exact valid source links.
 * The strict validator remains the source of all shape and citation rules.
 * Returned aliases correspond to original claim positions for repair. */
export function validateClaimBatch(draft:AnswerDraft,evidence:Evidence[]):{answer:Answer;draft:AnswerDraft;rejected:number[]}{
    if(draft.status!=='answered'&&draft.status!=='conflicting_evidence'||!draft.claims.length||draft.claims.length>answerLimits.claims)
        return {answer:validateDraft(draft,evidence),draft:{...draft,claims:[]},rejected:draft.claims.map((_,i)=>i)};
    const claims:Answer['claims']=[],citations:Answer['citations']=[],valid:AnswerDraft['claims']=[],rejected:number[]=[];
    for(const [index,claim] of draft.claims.entries()){
        const result=validateDraft({...draft,claims:[claim]},evidence);
        if(!result.claims.length){rejected.push(index);continue;}
        citations.push(...result.citations.map(c=>({...c,claimIndex:claims.length})));
        claims.push(result.claims[0]!);valid.push(claim);
    }
    const accepted={...draft,claims:valid};
    if(!claims.length)return {answer:abstain(),draft:accepted,rejected};
    return {answer:{status:draft.status,claims,citations,explanation:draft.status==='conflicting_evidence'?'Your documents contain differing information. Check the cited sources before deciding which applies.':''},draft:accepted,rejected};
}
export function reciprocalRank<T extends {
    id: string;
}>(lists: T[][], k = 60): Array<T & {
    score: number;
}> { const all = new Map<string, T & {
    score: number;
}>(); for (const list of lists) {
    const seen = new Set<string>();
    for (const [i, item] of list.entries()) {
        if (seen.has(item.id))
            continue;
        seen.add(item.id);
        const score = 1 / (k + i + 1);
        const old = all.get(item.id);
        all.set(item.id, { ...item, score: (old?.score ?? 0) + score });
    }
} return [...all.values()].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)); }
export function selectEvidence(rows: Omit<Evidence, 'id'>[], budget: number): Evidence[] { const result: Evidence[] = []; const seen = new Set<string>(); let used = 0; for (const row of rows) {
    const key = row.versionId + ':' + normalized(row.content);
    if (seen.has(key))
        continue;
    const cost = row.content.length + row.documentName.length + 200;
    if (used + cost > budget)
        continue;
    used += cost;
    seen.add(key);
    result.push({ ...row, id: `E${result.length + 1}` });
} return result; }
export function lexicalQuery(question: string) { const stop = new Set(['what', 'which', 'the', 'is', 'are', 'a', 'an', 'in', 'on', 'of', 'to', 'and', 'or', 'for', 'my', 'me', 'how', 'does', 'do', 'can', 'i', 'it', 'with', 'would', 'could', 'will', 'please', 'give', 'tell', 'entire', 'happen', 'happens', 'summary', 'summarize', 'summarise', 'overview', 'complete', 'full', 'key', 'points', 'main', 'details', 'detailed', 'information', 'documentation']); const words = [...new Set((question.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(w => !stop.has(w)))]; const related=/\b(?:measurements?|dimensions?)\b/i.test(question)?['length','width','height','area','perimeter','volume','total','dimensions']:[]; return [...new Set([...words,...related])].slice(0, 24).join(' OR '); }

/** Protect high-ranking direct hits from being displaced by neighbor expansion. */
export function prioritizeHits<T extends { id: string; versionId: string; ordinal: number }>(ranked: T[], neighbors: T[], seedCount = 8): T[] {
    const seeds = ranked.slice(0, seedCount);
    const ordered: T[] = [...seeds];
    const seen = new Set(seeds.map(hit => hit.id));
    for (const seed of seeds) {
        for (const near of neighbors.filter(n => n.versionId === seed.versionId && Math.abs(n.ordinal - seed.ordinal) <= 1)) {
            if (!seen.has(near.id)) { seen.add(near.id); ordered.push(near); }
        }
    }
    for (const hit of ranked.slice(seedCount)) {
        if (!seen.has(hit.id)) { seen.add(hit.id); ordered.push(hit); }
    }
    return ordered;
}

/** Exact compound identifiers must stay intact (RF-240 is not RF-2400 or RF-210). */
export function identifierPatterns(question: string): string[] {
    const normalized=question.normalize('NFKC').replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/gu,'-')
        .replace(/\b([a-z]+(?:[-_/][a-z]+)+)\s+(\d{1,12})\b/gi,'$1-$2');
    const values = [...new Set(normalized.match(/[a-z0-9]+(?:[-_/][a-z0-9]+)+/gi) ?? [])];
    return values.filter(v => /[a-z]/i.test(v) && /[0-9]/.test(v)).slice(0, 8).map(v => '\\m'+v.replace(/-/g,'[-‐‑‒–—−]')+'\\M');
}
/** Topic-wide coverage differs from a request for every document. */
export function libraryWideQuestion(question:string):boolean{
    return independentLibraryOverview(question)|| /\b(?:compare|comparison|versus|vs\.?|differences? between|across|both|each|every)\b/i.test(question)||
        /\b(?:all|entire|complete|whole)\s+(?:(?:the|my|uploaded|selected)\s+)*(?:documents?|pdfs?|files?|reports?|library|workspace)\b/i.test(question)||
        /\b(?:summari[sz]e|summary|overview)\b.{0,60}\b(?:my|the|these|those|uploaded|selected)\s+(?:documents|pdfs|files|reports)\b/i.test(question);
}
/** An explicit overview of the authorized collection is a content operation,
 * not a catalog count or a follow-up referring to an earlier answer. */
export function independentLibraryOverview(question:string):boolean{
    const q=question.normalize('NFKC').trim().replace(/[.!?]+$/,'').trim().replace(/\s+/g,' ');
    const collection='(?:all (?:of )?)?(?:(?:my|our|the|uploaded|selected) )*(?:documents|pdfs|files|reports|library|workspace)';
    const summary='(?:summari[sz]e(?: (?:the )?(?:main|key) (?:points|findings))?|(?:give|show|provide)(?: me)? (?:a |an |the )?(?:summary|overview|key points|main points))';
    return new RegExp('^(?:please )?'+summary+' (?:(?:of|across|from|in) )?'+collection+'(?: please)?$','i').test(q);
}
export function evidenceFirstQuestion(question:string):boolean{
    if(independentLibraryOverview(question))return true;
    // Catalog and provenance stay with their existing routers. Only explicit
    // independent content operations can skip speculative intent planning.
    if(/\b(?:upload(?:ed|s)?|files?|pdfs?|documents?|reports?|library|workspace|previous|last|earlier|your answer|source|citation|compare|versus|vs|(?:and|or)\s+(?:what|which|when|why|how|show|give|list)|this|that|those|these|its|their|them)\b/i.test(question))return false;
    const operation=/^(?:what|which|when|why|how|give me|show me|tell me|explain|list)\b/i.test(question.trim());
    return operation&&(identifierPatterns(question).length>0||
        /\b(?:measurements?|dimensions?|technical specifications?|requirements?|procedures?|parameters?)\b/i.test(question));
}
export function prioritizeExact<T extends { id: string }>(exact: T[], ranked: T[]): T[] {
    const ids = new Set<string>();
    return [...exact, ...ranked].filter(v => { if (ids.has(v.id)) return false; ids.add(v.id); return true; });
}
/** Only referential questions need an extra model call; self-contained questions are unchanged. */
export function needsQuestionContext(question: string): boolean {
    return /\b(?:it|its|they|their|them|this|that|these|those|previous|above|same|former|latter)\b/i.test(question) || /^(?:and |what about |how about |why\b|how so\b)/i.test(question.trim());
}

/** Fair, bounded discovery sampling: each candidate document gets a first excerpt,
 * then additional evidence in rounds. No synthetic merged text is cited. */
export function selectDiscoveryEvidence<T extends Omit<Evidence,'id'>>(rows: T[], budget: number): Evidence[] {
    const grouped = new Map<string,T[]>();
    for (const row of rows) {
        const group = grouped.get(row.documentId) ?? [];
        group.push(row);
        grouped.set(row.documentId, group);
    }
    const ordered: T[] = [];
    const groups = [...grouped.values()];
    for (let i=0; i<Math.max(0,...groups.map(g=>g.length)); i++) {
        for (const group of groups) if (group[i]) ordered.push(group[i]!);
    }
    // Preserve entire contiguous chunks; relevant measurements can be near the
    // end of a passage or table row. The shared character/token budgets still apply.
    return selectEvidence(ordered,budget);
}

/** A broad/compare request needs coverage of several sources or pages, not just
 * near-duplicate high-ranked hits. Direct factual questions keep their original rank. */
export function coverageMode(question: string, scopedDocuments: number | null): 'document' | 'page' | null {
    const compare=/\b(?:compare|comparison|versus|vs\.?|differences? between|similarities|across|both|each)\b/i.test(question);
    const overview=independentLibraryOverview(question)||/\b(?:summari[sz]e|summary|overview|architecture|archtecture|key points|main points|complete workflow|what .{0,100} about)\b/i.test(question);
    const metrics=/\b(?:entire|full|complete|all)\b.{0,60}\b(?:measurements?|dimensions?|specifications?|parameters?)\b/i.test(question);
    if (!compare&&!overview&&!metrics) return null;
    return scopedDocuments===1?'page':'document';
}
export function prioritizeCoverage<T extends {id:string;documentId:string;pageNumber:number}>(ranked:T[],mode:'document'|'page',limit=12):T[]{
    const seen=new Set<string>();const selected:T[]=[];
    for(const row of ranked){const key=mode==='document'?row.documentId:`${row.documentId}:${row.pageNumber}`;if(!seen.has(key)&&selected.length<limit){seen.add(key);selected.push(row);}}
    return prioritizeExact(selected,ranked);
}
