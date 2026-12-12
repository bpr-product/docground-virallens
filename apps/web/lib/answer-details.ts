import type { Answer, Citation } from './api.ts';

/** Keep server-issued citation IDs intact. Group identical passages only for display,
 * including version identity so two revisions can never be merged. */
export function evidenceGroups(citations: Citation[]) {
    const groups = new Map<string, {citation: Citation; claimIndexes: number[]; citationIds: string[]}>();
    for (const citation of citations) {
        const key = JSON.stringify([citation.documentId,citation.versionId,citation.pageNumber,citation.quote.normalize('NFKC').replace(/\s+/gu,' ').trim()]);
        const existing = groups.get(key);
        if (existing) {
            if (!existing.claimIndexes.includes(citation.claimIndex)) existing.claimIndexes.push(citation.claimIndex);
            existing.citationIds.push(citation.id);
        } else groups.set(key,{citation,claimIndexes:[citation.claimIndex],citationIds:[citation.id]});
    }
    return [...groups.values()];
}
export function evidenceSummary(answer: Answer) {
    const groups=evidenceGroups(answer.citations);
    const documents=new Set([...answer.citations,...(answer.metadataSources??[])].map(s=>s.documentId)).size;
    return {groups,documents,records:answer.metadataSources?.length??0};
}
/** The citation checker normalizes Unicode and whitespace. Highlight the matching
 * excerpt in an equally normalized display string; never fake PDF coordinates. */
export function highlightedExcerpt(content: string, quote: string): {before:string; match:string; after:string} | null {
    const normalized=content.normalize('NFKC').replace(/\s+/gu,' ').trim();
    const target=quote.normalize('NFKC').replace(/\s+/gu,' ').trim();
    if (!target) return null;
    const offset=normalized.indexOf(target);
    return offset<0 ? null : {before:normalized.slice(0,offset),match:normalized.slice(offset,offset+target.length),after:normalized.slice(offset+target.length)};
}
