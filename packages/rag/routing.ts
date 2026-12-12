import type { Answer, MetadataSource } from '../core/contracts.ts';
import { needsQuestionContext } from './evidence.ts';
export type Route = { kind: 'content' | 'guidance' } | { kind: 'metadata'; field: 'uploaded' | 'version_uploaded' | 'count' | 'list' | 'status' | 'pages' | 'size' } | { kind: 'discovery'; topic: string };
export type DocumentContext = { id: string; name: string; versionId: string | null; status: string };
export type HistoryTurn = { question: string; answer: string; sources: { documentId: string; versionId: string; documentName: string }[] };
/** Route only recognizable library requests; ordinary facts in PDFs stay in RAG. */
export function routeQuestion(question: string): Route {
    const q = question.trim().replace(/[.!?]+$/, '').replace(/\s+/g, ' ').replace(/\brealted\b/gi, 'related');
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
    if (/^(?:how many|what is the (?:total )?number of)\s+(?:total\s+|my\s+)?(?:documents?|pdfs?|files?|reports?)(?:\s+(?:do i have|have i uploaded|did i upload|are in my library|are there in my library|in my library))?$/i.test(q)) return { kind: 'metadata', field: 'count' };
    if (/^(?:list|show(?: me)?|what are)\s+(?:all\s+)?(?:my\s+|the\s+)?(?:uploaded\s+)?(?:documents?|pdfs?|files?)(?:\s+(?:i uploaded|in my library|i have))?$/i.test(q)) return { kind: 'metadata', field: 'list' };
    if (/\b(?:processing status|upload status|indexing status|searchable yet)\b/i.test(q) && /\b(?:file|pdf|document|report|upload)\b/i.test(q)) return { kind: 'metadata', field: 'status' };
    if (/^(?:how many pages (?:does|are in|in)|what is the page count of)\s+(?:this|that|the|my)\s+(?:document|pdf|file|report)\b/i.test(q)) return { kind: 'metadata', field: 'pages' };
    if (/^(?:what is (?:the )?|tell me (?:the )?)?(?:file size of (?:this|that|the|my|[^\s]+\.pdf)|size of (?:this|that|the) (?:pdf|file|document)|how (?:large|big) is (?:this|that|the) (?:pdf|file|document))\b/i.test(q)) return { kind: 'metadata', field: 'size' };
    return { kind: 'content' };
}
export function guidanceFor(question: string): Answer {
    return { status: 'guidance', claims: [], citations: [], explanation: /^observe|^watch/i.test(question.trim()) ? 'The chat shows its processing status while an answer is being prepared. Ask a question about your documents to test it.' : 'Select a numbered citation or a supporting source card below an answer to view its source.' };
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
        if (route.kind === 'guidance' || (route.kind === 'metadata' && ['count','list'].includes(route.field))) continue;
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
function explicitDocs(question: string, docs: DocumentContext[]): DocumentContext[] {
    const q = question.toLowerCase();
    return docs.filter(d => q.includes(d.name.toLowerCase()));
}
/** Resolve metadata using exact names, an explicit single-document scope, or prior verified sources. */
export function resolveDocument(question: string, docs: DocumentContext[], history: HistoryTurn[], scope: string[] | null): DocumentContext | undefined {
    const named = explicitDocs(question, docs);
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
    const named = explicitDocs(question, docs);
    const eligible = docs.filter(d => ['ready','partial'].includes(d.status));
    if (multiDocument.test(question) || named.length > 1 || (named.length && documentReference.test(question) && /\b(?:and|with|versus)\b/i.test(question))) return {scope: original, clarify: false};
    if (named.length === 1) return {scope: [named[0]!.id], clarify: false};
    if (/\b[^\s]+\.pdf\b/i.test(question)) return {scope: original, clarify: true};
    if (!documentReference.test(question)) return {scope: original, clarify: false};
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
    if (field === 'count' || field === 'list') {
        const searchable = rows.filter(d => ['ready','partial'].includes(d.status)).length;
        return { ...base, claims: [{text: `${rows.length} uploaded ${rows.length === 1 ? 'document' : 'documents'} in this scope (${searchable} searchable).`, citationIds: []}], metadataSources: rows.map(row => source(row, 'Processing status', row.status)) };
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
