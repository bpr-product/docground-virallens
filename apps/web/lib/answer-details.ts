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

export function catalogSections(answer:Answer){
    const sections=answer.catalogSections;
    if(!['metadata','answered'].includes(answer.status)||!sections?.length)return null;
    let next=0;
    for(const s of sections){if(!s.label||!Number.isInteger(s.start)||!Number.isInteger(s.end)||s.start!==next||s.end<=s.start||s.end>answer.claims.length)return null;next=s.end;}
    return next===answer.claims.length?sections:null;
}
/** Copy only what is already displayed, with source numbers and provenance. */
export function copyableAnswer(answer:Answer):string{
    const groups=evidenceGroups(answer.citations),lines=answer.claims.map((c,i)=>{
        const refs=claimMarkers(answer,i).map(m=>'['+m.index+']').join(' ');
        return (answer.status==='metadata'?formatLibraryText(c.text):c.text)+(refs?' '+refs:'');
    });
    if(answer.explanation)lines.push(answer.status==='metadata'?formatLibraryText(answer.explanation):answer.explanation);
    if(groups.length)lines.push('Sources:\n'+groups.map((g,i)=>'['+(i+1)+'] '+g.citation.documentName+' — page '+g.citation.pageNumber).join('\n'));
    return lines.join('\n\n');
}
/** Optional navigation prompts derived from verified current subject identities.
 * They are questions, not precomputed facts; asking one uses the ordinary flow. */
export function followUpQuestions(answer:Answer,question:string,documents:import('./api.ts').DocumentItem[]):string[]{
    if(answer.status==='clarification_required'&&answer.clarificationKind==='document')return documents.filter(d=>['ready','partial'].includes(d.status)).slice(0,5).map(d=>question.trim()+' (Use the document '+JSON.stringify(d.name)+'.)');
    if(answer.status!=='answered'&&answer.status!=='metadata')return [];
    const current=(answer.subjectSources??answer.citations).filter(s=>documents.some(d=>d.id===s.documentId&&d.activeVersionId===s.versionId&&['ready','partial'].includes(d.status)));
    const names=[...new Set(current.map(s=>s.documentName))];
    let candidates:string[]=[];
    if(answer.status==='answered'&&answer.citations.length){
        candidates=answer.contextRole==='provenance'?['Explain the previous answer in simpler terms.']:['Explain that in simpler terms.','Which documents support this answer?'];
        if(names.length===1)candidates.push('When did I upload '+names[0]+'?');
    }else if(answer.status==='metadata'){
        if(names.length===1)candidates.push('Summarize '+names[0]+'.');
        if(documents.length>1)candidates.push('Which document has the most pages?','What is the total size of my documents?');
    }
    return candidates.filter(q=>q.toLowerCase().replace(/[.?!]+$/,'')!==question.trim().toLowerCase().replace(/[.?!]+$/,'')).slice(0,3);
}
