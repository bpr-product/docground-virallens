/** Server-owned diagnostics, derived from persisted chunks and job state.
 * OCR is a provenance advisory; it does not by itself prove missing text. */
export const semanticWarning='Semantic indexing is incomplete. Extracted text is searchable; retry AI indexing when capacity returns.';
const semanticPrefix='Semantic indexing is incomplete.';
export const isSemanticWarning=(warning:string)=>warning.startsWith(semanticPrefix);
export const isOcrAdvisory=(warning:string)=>warning.startsWith('Local OCR used on page(s)');
export function indexWarnings(warnings:string[],missing:number):string[]{
    const extraction=warnings.filter(w=>!isSemanticWarning(w));
    return missing>0?[...extraction,semanticWarning]:extraction;
}
export function searchableStatus(warnings:string[]):'ready'|'partial'{
    return warnings.some(w=>!isOcrAdvisory(w))?'partial':'ready';
}

/** Extraction uncertainty and index coverage are independent properties. */
export function extractionWarnings(warnings:string[]|null|undefined):string[]{
    return (warnings??[]).filter(w=>!isSemanticWarning(w)&&!isOcrAdvisory(w));
}
