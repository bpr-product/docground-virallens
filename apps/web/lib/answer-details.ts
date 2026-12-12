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

/** Presentation only: raw UTC values remain in persisted library records. PDF
 * quotations and document answers never pass through this formatter. */
export function formatLibraryDate(value:string,timeZone?:string):string {
    const date=new Date(value);
    if(!Number.isFinite(date.getTime()))return value;
    return new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit',hour12:true,timeZoneName:'short',...(timeZone?{timeZone}:{})}).format(date);
}
export function formatLibraryText(value:string,timeZone?:string):string {
    return value.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z(?:\s*\(UTC\))?/g,date=>formatLibraryDate(date.replace(/\s*\(UTC\)$/,''),timeZone))
        .replace(/ · ready\.?$/i,' · Searchable')
        .replace(/ · partially searchable\.?$/i,' · Partially searchable')
        .replace(/ · not searchable\.?$/i,' · Not searchable');
}
/** A repeated quote can support several claims; markers refer to the same
 * deduplicated inspector group while preserving server-issued citation IDs. */
export function claimMarkers(answer:Answer,claimIndex:number):{index:number;citationId:string}[] {
    return evidenceGroups(answer.citations).flatMap((group,index)=>group.claimIndexes.includes(claimIndex)?[{index:index+1,citationId:group.citation.id}]:[]);
}
