import type { Answer, MetadataSource } from '../core/contracts.ts';
import { needsQuestionContext } from './evidence.ts';
export type Route = { kind: 'content' | 'guidance' } | { kind: 'metadata'; field: 'uploaded' | 'version_uploaded' | 'count' | 'list' | 'inventory' | 'updates' | 'status' | 'pages' | 'size' } | { kind: 'discovery'; topic: string };
export type DocumentContext = { id: string; name: string; versionId: string | null; status: string };
export type HistoryTurn = { question: string; answer: string; sources: { documentId: string; versionId: string; documentName: string }[] };
/** Normalize only common library words; never modify filenames or content retrieval text. */
function libraryQuestion(question: string): string {
    return question.trim().toLowerCase().replace(/[?!.,;]+(?=\s|$)/g,' ').replace(/\s+/g,' ')
        .replace(/\b(?:fils|fliles|flie|flies)\b/g,'files')
        .replace(/\b(?:documens|docuemnts|documnets)\b/g,'documents').trim();
}
export function isCapabilityQuestion(question: string): boolean {
    return /^(?:what (?:can|do) you (?:do|help(?: me)? with)|what (?:are|is) your (?:capabilities|purpose|features)|how (?:can|do) (?:you help me|i use (?:this app|docground))|(?:what is|tell me about) docground|help|how does docground work)(?: please)?$/i.test(libraryQuestion(question));
}
const libraryNoun = '(?:documents?|pdfs?|files?|reports?)';
const ownedLibrary = `(?:my (?:uploaded )?${libraryNoun}|(?:the )?(?:uploaded )?${libraryNoun} (?:(?:do i have|i (?:have|uploaded)|have i uploaded)|in my (?:library|workspace)))`;
const libraryList = new RegExp(`^(?:what(?: are| is)?|which(?: are| is)?|list(?: all)?|show(?: me)?|tell me(?: about)?) ${ownedLibrary}$`,'i');
const libraryCount = new RegExp(`^(?:how many|what is the (?:total )?number of) (?:total |my |uploaded )?${libraryNoun}(?: (?:do i have|i have|have i uploaded|did i upload|are there|are in my (?:library|workspace)|in my (?:library|workspace)))?$`,'i');
const eachPages = /^(?:(?:and|also) )?(?:how many pages (?:of|in|does|are in|are there in) (?:each|every|all(?: of)?|my) (?:of (?:my|the) )?(?:documents?|pdfs?|files?|reports?)(?: have)?|(?:the )?page counts? (?:of|for|in) (?:each|every|all(?: of)?|my) (?:of (?:my|the) )?(?:documents?|pdfs?|files?|reports?)|how many pages (?:does )?each (?:have|contain))$/i;
/** Recognize a combination of inventory clauses, but not mixed document-content requests. */
function inventoryRequest(question: string): boolean {
    const q = libraryQuestion(question);
    const clauses = q.replace(/\s+(?=(?:how many|what are|which are|list|show me)\s)/g,' | ')
        .split(/\s*\|\s*|\s+and\s+(?=(?:how many|page counts?|what are|which are|list|show me))/)
        .map(x=>x.replace(/\s+and$/,'').trim()).filter(Boolean);
    return clauses.length > 0 && clauses.every(c=>libraryList.test(c)||libraryCount.test(c)||eachPages.test(c)) &&
        (clauses.length > 1 || clauses.some(c=>eachPages.test(c)));
}
/** Route only recognizable library requests; ordinary facts in PDFs stay in RAG. */
export function routeQuestion(question: string): Route {
    const q = question.trim().replace(/[.!?]+$/, '').replace(/\s+/g, ' ').replace(/\brealted\b/gi, 'related');
    if (isCapabilityQuestion(question)) return { kind: 'guidance' };
    if (inventoryRequest(question)) return { kind: 'metadata', field: 'inventory' };
    // Library activity is not a question about revisions described inside a PDF.
    if (/^(?:(?:any|what(?: are| is)?|show(?: me)?|list) (?:the )?(?:recent |latest |new )?(?:updates?|updated|changes?|activity) (?:on|to|in|for|of|with) (?:my |the |our |uploaded )?(?:documents?|files?|pdfs?|reports?)|(?:which|what) (?:of )?(?:my |the )?(?:documents?|files?|pdfs?|reports?) (?:have been |were |are )?(?:recently )?(?:updated|replaced)|(?:any|are there any) (?:new|updated|recently uploaded) (?:documents?|files?|pdfs?|reports?))$/i.test(libraryQuestion(question))) return { kind: 'metadata', field: 'updates' };
    if (/^(?:open|show|view) (?:the )?(?:supporting |previous |answer )?(?:citations|sources)$/i.test(q)) return { kind: 'guidance' };
    if (/^(?:observe|watch) (?:the )?interface\b/i.test(q)) return { kind: 'guidance' };
    if (/\bwhen\b.*\b(?:did i|did we|was|were|have i|has .* been)\b.*\b(?:upload(?:ed)?|add(?:ed)?)\b/i.test(q) && !/\b(?:according to|in the report|report says)\b/i.test(q)) return { kind: 'metadata', field: /\b(?:latest|current|new|replacement|version)\b/i.test(q) ? 'version_uploaded' : 'uploaded' };
    if (/^(?:what|when)\b.*\b(?:upload (?:date|time)|date (?:of )?upload)\b/i.test(q)) return { kind: 'metadata', field: /\b(?:latest|current|new|replacement|version)\b/i.test(q) ? 'version_uploaded' : 'uploaded' };
    const discovery = q.match(/^(?:how many|which|what|find(?: me)?|list(?: all)?|show(?: me)?)\s+(?:of\s+)?(?:my\s+|the\s+|all\s+)?(?:documents?|pdfs?|files?|reports?)\s*(?:do i have\s+|i have\s+|have i uploaded\s+|are\s+|that are\s+|are there\s+)*(?:related to|about|regarding|concerning|on)\s+(.+)$/i);
    if (discovery?.[1]?.trim()) return { kind: 'discovery', topic: discovery[1].trim().slice(0, 400) };
    // "How many property measurement reports have I uploaded?" is a discovery question,
    // not an exact inventory count.
    const topicalCount = q.match(/^how many\s+(.+?)\s+(?:documents?|pdfs?|files?|reports?)\s+(?:do i have|have i uploaded|did i upload)$/i);
    if (topicalCount?.[1] && !/^(?:total|all|searchable|ready|failed|my)$/i.test(topicalCount[1])) return { kind: 'discovery', topic: topicalCount[1].trim().slice(0, 400) };
    if (libraryCount.test(libraryQuestion(question))) return { kind: 'metadata', field: 'count' };
    if (libraryList.test(libraryQuestion(question))) return { kind: 'metadata', field: 'list' };
    if (/^(?:how many|what is the (?:total )?number of)\s+(?:total\s+|my\s+)?(?:documents?|pdfs?|files?|reports?)(?:\s+(?:do i have|have i uploaded|did i upload|are in my library|are there in my library|in my library))?$/i.test(q)) return { kind: 'metadata', field: 'count' };
    if (/^(?:list|show(?: me)?|what are)\s+(?:all\s+)?(?:my\s+|the\s+)?(?:uploaded\s+)?(?:documents?|pdfs?|files?)(?:\s+(?:i uploaded|in my library|i have))?$/i.test(q)) return { kind: 'metadata', field: 'list' };
    if (/\b(?:processing status|upload status|indexing status|searchable yet)\b/i.test(q) && /\b(?:file|pdf|document|report|upload)\b/i.test(q)) return { kind: 'metadata', field: 'status' };
    if (/^(?:how many pages (?:does|are in|in|of)|what is the page count of)\s+.{1,255}\.pdf["'”’]?(?:\s+have)?$/i.test(q)) return { kind: 'metadata', field: 'pages' };
    if (/^(?:how many pages (?:does|are in|in)|what is the page count of)\s+(?:this|that|the|my)\s+(?:document|pdf|file|report)\b/i.test(q)) return { kind: 'metadata', field: 'pages' };
    if (/^(?:what is (?:the )?|tell me (?:the )?)?(?:file size of (?:this|that|the|my|[^\s]+\.pdf)|size of (?:this|that|the) (?:pdf|file|document)|how (?:large|big) is (?:this|that|the) (?:pdf|file|document))\b/i.test(q)) return { kind: 'metadata', field: 'size' };
    return { kind: 'content' };
}
export function guidanceFor(question: string): Answer {
    if (isCapabilityQuestion(question)) return { status:'guidance', claims:[], citations:[], explanation: 'I can answer questions about your uploaded PDFs, summarize and compare their contents, explain tables, and help you find information across your library. Ask me which files you have, how many pages they contain, or when you uploaded them. For document answers, open Answer details to verify the original evidence. I will say when the available sources do not support an answer.' };
    return { status: 'guidance', claims: [], citations: [], explanation: /^observe|^watch/i.test(question.trim()) ? 'The chat shows its processing status while an answer is being prepared. Ask a question about your documents to test it.' : 'Click an answer or its Answer details button to inspect the supporting evidence in the right-hand panel.' };
}
export function clarifyDocument(): Answer {
    return { status: 'clarification_required', claims: [], citations: [], explanation: 'Which document do you mean? Mention its file name, or start a chat with only that document selected.' };
}
/** References are server-owned and must still match an eligible current version. */
export function recentSources(history: HistoryTurn[], docs: DocumentContext[]): DocumentContext[] {
    // An inventory is not a referent. An unsuccessful discovery is a barrier:
    // never silently fall back to an older, unrelated document.
    for (const turn of [...history].reverse()) {
        const route = routeQuestion(turn.question);
        if (route.kind === 'guidance' || (route.kind === 'metadata' && ['count','list','inventory','updates'].includes(route.field))) continue;
        if (!turn.sources.length) {
            if (route.kind === 'discovery') return [];
            continue;
        }
        if (turn.sources.some(s => !docs.some(d => d.id === s.documentId && d.versionId === s.versionId))) return [];
        const ids = new Set(turn.sources.map(s => s.documentId));
        return docs.filter(d => ids.has(d.id));
    }
    return [];
}
function namedDocuments(question: string, docs: DocumentContext[]): {named: DocumentContext[]; unknown: boolean} {
    let remaining=question;
    const named: DocumentContext[]=[];
    for(const doc of [...docs].sort((a,b)=>b.name.length-a.name.length)) {
        const name=doc.name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
        const pattern=new RegExp(`(?<![\\p{L}\\p{N}_.-])${name}(?![\\p{L}\\p{N}_.-])`,'giu');
        if(pattern.test(remaining)){named.push(doc);remaining=remaining.replace(pattern,' ');}
        else if(named.some(d=>d.name.toLowerCase()===doc.name.toLowerCase()))named.push(doc);
    }
    return {named,unknown:/\.pdf\b/i.test(remaining)};
}
/** Resolve metadata using exact names, an explicit single-document scope, or prior verified sources. */
export function resolveDocument(question: string, docs: DocumentContext[], history: HistoryTurn[], scope: string[] | null): DocumentContext | undefined {
    const {named,unknown} = namedDocuments(question, docs);
    if (unknown) return undefined;
    if (named.length) return named.length === 1 ? named[0] : undefined;
    // Do not resolve an unknown explicitly supplied PDF to the previous document.
    if (/\b[^\s]+\.pdf\b/i.test(question)) return undefined;
    if (scope?.length === 1) return docs.find(d => d.id === scope[0]);
    if (needsQuestionContext(question)) {
        const recent = recentSources(history, docs);
        if (recent.length) return recent.length === 1 ? recent[0] : undefined;
    }
    return docs.length === 1 ? docs[0] : undefined;
}
const documentReference = /\b(?:that|this|those|these|same|previous)\s+(?:property|report|document|pdf|file)\b/i;
const multiDocument = /\b(?:all|every|both|other|different|another|multiple|across)\s+(?:the\s+|my\s+|uploaded\s+)?(?:documents?|reports?|pdfs?|files?|properties)\b/i;
export type ContentScope = { scope: string[] | null; clarify: boolean };
/** Resolve on server-owned current references, not an LLM's rewritten question.
 * Unresolved singular references must not search unrelated documents. */
export function contentScope(question: string, docs: DocumentContext[], history: HistoryTurn[], original: string[] | null): ContentScope {
    const {named,unknown} = namedDocuments(question, docs);
    const eligible = docs.filter(d => ['ready','partial'].includes(d.status));
    // Explicit unknown names must not silently broaden or narrow the query.
    if (unknown) return {scope: original, clarify:true};
    if (named.length > 1) return {scope:named.map(d=>d.id),clarify:false};
    if (named.length && documentReference.test(question) && /\b(?:and|with|versus|vs)\b/i.test(question)) {
        const recent=recentSources(history,docs);
        return recent.length===1 ? {scope:[...new Set([...named.map(d=>d.id),recent[0]!.id])],clarify:false} : {scope:original,clarify:true};
    }
    if (multiDocument.test(question)) return {scope: original, clarify: false};
    if (named.length === 1) return {scope: [named[0]!.id], clarify: false};
    if (/\b[^\s]+\.pdf\b/i.test(question)) return {scope: original, clarify: true};
    const shortReference = /^(?:and |what about |how about )?(?:what (?:is|was|are|were) )?(?:its|their|that|this|the same)\s+[^?]{1,100}\??$/i.test(question.trim());
    if (!documentReference.test(question) && !shortReference) return {scope: original, clarify: false};
    if (original?.length === 1) return {scope: original, clarify: false};
    const recent = recentSources(history, docs);
    if (recent.length === 1 && eligible.some(d => d.id === recent[0]!.id)) return {scope: [recent[0]!.id], clarify: false};
    if (recent.length === 0 && docs.length === 1 && eligible.length === 1 && !history.some(turn=>routeQuestion(turn.question).kind==='discovery')) return {scope: [eligible[0]!.id], clarify: false};
    return {scope: original, clarify: true};
}
export function referencedScope(question: string, docs: DocumentContext[], history: HistoryTurn[], original: string[] | null): string[] | null {
    return contentScope(question, docs, history, original).scope;
}
export type LibraryRow = DocumentContext & { firstUploadedAt: string | null; versionUploadedAt: string | null; pageCount: number | null; byteSize: string | null; versionNumber: number | null; };
const time = (v: string) => new Date(v).toISOString();
function source(row: LibraryRow, field: string, value: string): MetadataSource {
    return { documentId: row.id, versionId: row.versionId!, documentName: row.name, field, value };
}
export function metadataAnswer(field: Extract<Route, {kind:'metadata'}>['field'], rows: LibraryRow[], targetId?: string, now = new Date()): Answer {
    const asOf = now.toISOString();
    const base = { status: 'metadata' as const, citations: [], explanation: `From your document library records as of ${asOf}. These are application records, not text extracted from a PDF.` };
    if (field === 'count' || field === 'list' || field === 'inventory') {
        const searchable = rows.filter(d => ['ready','partial'].includes(d.status)).length;
        const summary = {text: `${rows.length} uploaded ${rows.length === 1 ? 'document' : 'documents'} in this scope (${searchable} searchable).`, citationIds: []};
        if (field === 'count') return {...base,claims:[summary],metadataSources:rows.map(row=>source(row,'Processing status',row.status))};
        const claims = rows.map(row=>({text: `${row.name} — ${field === 'inventory' ? (row.pageCount === null ? 'page count unavailable' : `${row.pageCount} ${row.pageCount===1?'page':'pages'}`) + ' · ' : ''}${row.status === 'partial' ? 'partially searchable' : row.status === 'failed' ? 'not searchable' : row.status}.`,citationIds:[]}));
        return {...base, claims:[summary,...claims],metadataSources:rows.flatMap(row=>[source(row,'Processing status',row.status),...(field==='inventory'?[source(row,'Page count',row.pageCount===null?'Not available':String(row.pageCount))]:[])])};
    }
    if (field === 'updates') {
        const sorted = [...rows].sort((a,b) => Date.parse(b.versionUploadedAt ?? b.firstUploadedAt ?? '1970-01-01') - Date.parse(a.versionUploadedAt ?? a.firstUploadedAt ?? '1970-01-01') || a.name.localeCompare(b.name));
        if (!sorted.length) return {...base, claims:[{text:'There are no accepted document uploads in this scope yet.', citationIds:[]}], metadataSources:[]};
        const label = 'Latest accepted version upload (UTC)';
        const later = sorted.filter(row => (row.versionNumber ?? 0) > 1).length;
        return {...base, explanation: `${base.explanation} This is the current library activity, not a comparison with your last visit or a check for changes outside DocGround.`, claims: [
            {text:`Here is the latest upload/version activity for your ${sorted.length} ${sorted.length === 1 ? 'document' : 'documents'}, newest first. ${later ? `${later} ${later === 1 ? 'document has' : 'documents have'} a later-numbered accepted version.` : 'No later-numbered accepted versions are recorded.'}`, citationIds:[]},
            ...sorted.map(row=>({text:`${row.name} — ${row.versionNumber === null ? 'version unavailable' : `version ${row.versionNumber}`} · ${row.versionUploadedAt ? `accepted ${time(row.versionUploadedAt)} (UTC)` : 'upload time unavailable'} · ${row.status === 'partial' ? 'partially searchable' : row.status === 'failed' ? 'not searchable' : row.status}.`, citationIds:[]})),
        ], metadataSources: sorted.flatMap(row=>[source(row,'Version',row.versionNumber === null ? 'Not available' : String(row.versionNumber)),source(row,label,row.versionUploadedAt ? time(row.versionUploadedAt) : 'Not available'),source(row,'Processing status',row.status)])};
    }
    const row = rows.find(r => r.id === targetId);
    if (!row) return clarifyDocument();
    let label: string; let value: string | null; let text: string;
    switch (field) {
        case 'uploaded': label = 'First upload accepted (UTC)'; value = row.firstUploadedAt ? time(row.firstUploadedAt) : null; text = value ? `You uploaded ${row.name} on ${value} (UTC).` : ''; break;
        case 'version_uploaded': label = 'Current version upload accepted (UTC)'; value = row.versionUploadedAt ? time(row.versionUploadedAt) : null; text = value ? `Version ${row.versionNumber} of ${row.name} was uploaded on ${value} (UTC).` : ''; break;
        case 'pages': label = 'Page count'; value = row.pageCount === null ? null : String(row.pageCount); text = `${row.name} contains ${value} pages.`; break;
        case 'size': label = 'File size (bytes)'; value = row.byteSize; text = `${row.name} is ${value} bytes.`; break;
        case 'status': label = 'Processing status'; value = row.status; text = `${row.name} is ${value}.`; break;
    }
    if (value === null) return { ...base, claims: [], explanation: `The library record for ${row.name} does not yet contain that information.`, metadataSources: [source(row, label, 'Not available')] };
    return { ...base, claims: [{text, citationIds: []}], metadataSources: [source(row,label,value)] };
}
