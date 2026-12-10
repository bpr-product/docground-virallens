import { randomUUID } from 'node:crypto';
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
export function abstain(reason = 'I could not find enough supporting evidence in your current documents to answer this question reliably.'): Answer { return { status: 'insufficient_evidence', claims: [], citations: [], explanation: reason }; }
const normalized = (v: string) => v.normalize('NFKC').replace(/\s+/gu, ' ').trim();
/** Return exact server-owned metadata. The model can reference only evidence aliases and source text. */
export function validateDraft(draft: AnswerDraft, evidence: Evidence[]): Answer {
    if (draft.status === 'insufficient_evidence')
        return abstain();
    if (draft.status === 'clarification_required')
        return { status: 'clarification_required', claims: [], citations: [], explanation: 'Please make your question more specific or identify the document you mean.' };
    if (!draft.claims.length || draft.claims.length > 12)
        return abstain();
    const map = new Map(evidence.map(e => [e.id, e]));
    const claims: Answer['claims'] = [];
    const citations: Citation[] = [];
    for (const [claimIndex, claim] of draft.claims.entries()) {
        if (!claim.text.trim() || claim.text.length > 2200 || !claim.supports.length || claim.supports.length > 6)
            return abstain();
        const citationIds: string[] = [];
        for (const support of claim.supports) {
            const source = map.get(support.evidenceId);
            const quote = normalized(support.quote);
            if (!source || quote.length < 5 || quote.length > 1200 || !normalized(source.content).includes(quote))
                return abstain();
            const id = randomUUID();
            citations.push({ id, chunkId: source.chunkId, documentId: source.documentId, versionId: source.versionId, documentName: source.documentName, pageNumber: source.pageNumber, quote, claimIndex, ...(source.extractionMethod ? { extractionMethod: source.extractionMethod } : {}) });
            citationIds.push(id);
        }
        claims.push({ text: claim.text, citationIds });
    }
    // Explanation is fixed; never publish an unverified model narrative.
    return { status: draft.status, claims, citations, explanation: draft.status === 'conflicting_evidence' ? 'Your documents contain differing information. Check the cited sources before deciding which applies.' : '' };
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
export function lexicalQuery(question: string) { const stop = new Set(['what', 'which', 'the', 'is', 'are', 'a', 'an', 'in', 'on', 'of', 'to', 'and', 'or', 'for', 'my', 'me', 'how', 'does', 'do', 'can', 'i', 'it', 'with']); const words = [...new Set((question.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(w => !stop.has(w)))]; return words.slice(0, 24).join(' OR '); }
