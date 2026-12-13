import type {DocumentContext,HistoryTurn} from './routing.ts';
import {matchDocumentAlias} from './document-requests.ts';

/** An enumeration is a set-valued request, not a top-k answer. This grammar
 * recognizes the operation, never a business-domain noun or a particular PDF.
 * Ambiguous predicates are kept intact for the typed table selector. */
export function enumerationRequest(question:string):boolean{
    const q=question.normalize('NFKC').trim().replace(/[.!?]+$/,'').trim().replace(/\s+/g,' ').replace(/^(?:please|okay|ok|sure)[,\s]+/i,'');
    if(q.length>400||/[;?\n]/.test(q)||/\b(?:compare|versus|vs|difference|calculate|sum|average|cheapest|largest|smallest|highest|lowest|how many|how much|and (?:what|why|how|when|which|show|give|explain|tell))\b/i.test(q))return false;
    // Broad topic synthesis is not a row enumeration. A bare definite article
    // cannot establish that a request is for an exhaustive table listing.
    if(/^(?:give|show|provide|tell)(?: me)?\s+(?:the\s+)?(?:entire|full|complete)\b(?!\s+list\b)/i.test(q))return false;
    return /^(?:list(?: me)?\s+\S|(?:give|show|provide|tell)(?: me)?\s+(?:(?:all|every|each)\s+(?:the\s+)?|(?:a|the)\s+(?:complete\s+)?list of\s+)\S)/i.test(q)
        || /^(?:what|which)\s+(?:are\s+(?:all\s+)?(?:the\s+)?|(?:all\s+)?(?:the\s+)?)[\p{L}\p{N}][\p{L}\p{N}\s_-]{0,250}(?:\s+(?:are there|are listed|are included|are available|in|from|of)\b|$)/iu.test(q)
        && !/^(?:what|which)\s+(?:is|was|were|does|do|did|has|have)\b/i.test(q);
}

/** Resolve a terminal user-authored file label against the current authorized
 * catalog. Exact filenames remain handled by the existing resolver. A label
 * is never taken from a model rewrite or inferred from a prior answer. */
export function terminalDocumentAlias(question:string,docs:DocumentContext[]):{document?:DocumentContext;ambiguous?:boolean;label?:string}{
    const q=question.trim().replace(/[.!?]+$/,'').trim();
    if(/\b(?:compare|versus|vs|between|across|both|other)\b/i.test(q))return {};
    const match=/\b(?:in|from)\s+(?:the\s+|my\s+|our\s+)?([\p{L}\p{N}][\p{L}\p{N}_ -]{2,100}?)(?:\s+(?:pdf|document|report|file))?$/iu.exec(q);
    if(!match)return {};
    const label=match[1]!.trim();
    if(/^(?:this|that|those|these|it|the|my|our|all|previous|current|same|documents?|files?|reports?|pdfs?|library|workspace)\b/i.test(label))return {};
    if(label.split(/\s+/).length>8)return {};
    const matched=matchDocumentAlias(label,docs);
    return matched.length===1?{document:matched[0],label}:matched.length>1?{ambiguous:true,label}:{};
}

/** Preserve the entire user's instruction. The independent semantic planner
 * is still used for compounds and unresolved references. */
export function explicitEnumeration(question:string,docs:DocumentContext[],history:HistoryTurn[]):boolean{
    if(!enumerationRequest(question))return false;
    if(/\b(?:this|that|those|these|it|its|their|previous|same|them)\b/i.test(question))return false;
    if(/\b(?:documents?|files?|reports?|pdfs?)\s+(?:have|uploaded|updated|are searchable)\b/i.test(question))return false;
    return !!terminalDocumentAlias(question,docs).document||docs.some(d=>question.toLowerCase().includes(d.name.toLowerCase()))||docs.length===1||
        (/\b(?:all|every|each|complete)\b/i.test(question)&&!history.length);
}
