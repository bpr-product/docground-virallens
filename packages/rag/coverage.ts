import { extractionWarnings,isSemanticWarning } from '../documents/health.ts';
type CoverageDocument={id:string;name:string;status:string;embedding_model:string|null;warnings:string[]|null};
type Coverage={vectorUsed:boolean;activeModel:string;documents:CoverageDocument[];citedIds:string[];broad:boolean;answered:boolean};
/** Search mode is independent of source extraction quality. */
export function answerCoverageNotes(input:Coverage):string[]{
    const notes:string[]=[];
    const relevant=input.broad||!input.answered?input.documents:input.documents.filter(d=>input.citedIds.includes(d.id));
    const searchable=relevant.filter(d=>['ready','partial'].includes(d.status));
    const incomplete=searchable.filter(d=>d.embedding_model!==input.activeModel||(d.warnings??[]).some(isSemanticWarning));
    const extraction=searchable.filter(d=>extractionWarnings(d.warnings).length>0);
    const unavailable=relevant.length-searchable.length;
    if(!input.vectorUsed)notes.push('Semantic search is temporarily unavailable; searched extracted text and exact terms. Relevant passages may be missed.');
    if(incomplete.length&&input.vectorUsed)notes.push('Semantic indexing is incomplete for '+incomplete.length+' '+(incomplete.length===1?'document':'documents')+' in this answer’s scope.');
    if(extraction.length)notes.push('PDF extraction may be incomplete in '+extraction.map(d=>d.name).join(', ')+'. Check the original PDF for full details.');
    if(unavailable)notes.push(unavailable+' '+(unavailable===1?'document is':'documents are')+' not yet searchable.');
    return notes;
}
