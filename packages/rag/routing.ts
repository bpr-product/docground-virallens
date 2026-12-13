import { randomUUID } from 'node:crypto';
import type { Answer, Citation, MetadataSource } from '../core/contracts.ts';
import { needsQuestionContext } from './evidence.ts';
import type { SemanticReference } from './intent.ts';
import type { LibraryQuery } from './library-query.ts';
import { documentRequest, isPlainUploadList, matchDocumentAlias } from './document-requests.ts';
import {terminalDocumentAlias} from './query-operations.ts';
export type Route = { kind: 'content' | 'guidance' | 'provenance' } | { kind: 'metadata'; field: 'uploaded' | 'version_uploaded' | 'count' | 'list' | 'inventory' | 'updates' | 'status' | 'pages' | 'size' } | { kind: 'discovery'; topic: string } | { kind:'library_query';query:LibraryQuery;additionalQueries?:LibraryQuery[] };
export type DocumentContext = { id: string; name: string; versionId: string | null; status: string };
export type HistoryTurn = { question: string; answer: string; status?: Answer['status']; contextRole?: Answer['contextRole']; citations?: Citation[]; sources: { documentId: string; versionId: string; documentName: string }[] };
/** Normalize only common library words; never modify filenames or content retrieval text. */
function libraryQuestion(question: string): string {
    return question.trim().toLowerCase().replace(/[?!.,;]+(?=\s|$)/g,' ').replace(/\s+/g,' ')
        .replace(/\b(?:fils|fliles|flie|flies)\b/g,'files')
        .replace(/\b(?:documens|docuemnts|documnets)\b/g,'documents').trim();
}
export function isCapabilityQuestion(question: string): boolean {
    return /^(?:what (?:can|do) you (?:do|help(?: me)? with)|what (?:are|is) your (?:capabilities|purpose|features)|how (?:can|do) (?:you help me|i use (?:this app|docground))|(?:what is|tell me about) docground|help|how does docground work)(?: please)?$/i.test(libraryQuestion(question));
}
const libraryNoun = '(?:documents?|pdfs?|files?|reports?|docs?)';
const owner='(?:i|we)';
const possession='(?:my|our)';
const ownedLibrary = `(?:${possession} (?:uploaded )?${libraryNoun}|(?:the )?(?:uploaded )?${libraryNoun} (?:(?:do ${owner} have|${owner} (?:have(?: uploaded)?|uploaded)|have ${owner} uploaded|did ${owner} upload)|(?:are )?in (?:${possession}|the) (?:library|workspace)))`;
const libraryList = new RegExp(`^(?:what(?: are| is)?|which(?: are| is)?|list(?: all)?|show(?: me)?|tell me(?: about)?) ${ownedLibrary}$`,'i');
const libraryCount = new RegExp(`^(?:how many|what is the (?:total )?number of) (?:total |${possession} |uploaded )?${libraryNoun}(?: (?:do ${owner} have|${owner} have|have ${owner} uploaded|did ${owner} upload|are there|are in (?:${possession}|the) (?:library|workspace)|in (?:${possession}|the) (?:library|workspace)))?$`,'i');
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
/** Explicit references to the assistant's prior reply, not questions about a PDF's sources. */
const sourceNoun = '(?:documents?|files?|pdfs?|reports?|pages?|sources?)';
const replyReference = '(?:this|that|it|these|those|them|(?:(?:this|that|the|your|previous|last) |(?:the|your) (?:previous|last) )(?:answer|information|data|details|response|numbers|measurements))';
const sourceQuestions = [
    new RegExp('^(?:from )?(?:which|what) ' + sourceNoun + ' (?:did |do )?you (?:get|find|read|take|extract|obtain|derive|use|cite|source)(?: (?:for )?' + replyReference + ')?(?: from)?$', 'i'),
    new RegExp('^where (?:did |do )?you (?:get|find|read|take|extract|obtain|derive) ' + replyReference + '(?: from)?$', 'i'),
    new RegExp('^(?:which|what) ' + sourceNoun + ' (?:was|were|is|are) ' + replyReference + ' (?:from|based on)$', 'i'),
    /^(?:what is|what are|show me|give me|list) (?:the )?(?:sources?|citations?|documents?|files?|pages?) (?:for|of|behind|used in) (?:this|that|the|your|previous|last|the previous|the last|your previous|your last) (?:answer|response)$/i,
    /^(?:what are|show me|give me) your sources$/i,
];
export function isProvenanceQuestion(question: string): boolean {
    const q = libraryQuestion(question);
    return sourceQuestions.some(pattern => pattern.test(q));
}
/** Attribution reads the saved reply, never an LLM rewrite or a new search.
 * All original sources must still belong to the authorized current scope. */
export function provenanceAnswer(previous: Answer | undefined, docs: DocumentContext[]): Answer {
    const guidance = (explanation: string): Answer => ({ status:'guidance', claims:[], citations:[], explanation });
    if (!previous || previous.status === 'invalidated') return guidance('There is no current previous answer to cite in this conversation. Ask a question about your PDFs first.');
    if (previous.status === 'metadata') return guidance('My previous answer came from your DocGround library records, not from PDF text.');
    if (!['answered','conflicting_evidence'].includes(previous.status) || !previous.citations.length) return guidance('My previous reply has no verified PDF citations. Ask a document question to see its sources.');
    const groups = new Map<string, Citation[]>();
    for (const c of previous.citations) {
        if (!previous.claims[c.claimIndex]?.citationIds.includes(c.id) || !docs.some(d => d.id === c.documentId && d.versionId === c.versionId && ['ready','partial'].includes(d.status))) return guidance('The previous sources are no longer current or available in this conversation. Ask your document question again.');
        const group = groups.get(c.documentId) ?? [];
        if (!group.some(v => v.chunkId === c.chunkId && v.pageNumber === c.pageNumber && v.quote === c.quote)) group.push(c);
        groups.set(c.documentId, group);
    }
    const answer: Answer = { status:'answered', claims:[], citations:[], explanation:'These are the verified PDF passages used in my previous answer. Open Answer details to inspect them.' };
    for (const [documentId, group] of groups) {
        const doc = docs.find(d => d.id === documentId)!;
        const pages = [...new Set(group.map(c => c.pageNumber))].sort((a,b)=>a-b);
        const citations = group.map(c => ({...c, id:randomUUID(), documentName:doc.name, claimIndex:answer.claims.length}));
        answer.claims.push({text:doc.name + ' — ' + (pages.length === 1 ? 'page' : 'pages') + ' ' + pages.join(', ') + '.',citationIds:citations.map(c=>c.id)});
        answer.citations.push(...citations);
    }
    return answer;
}
/** Route only recognizable library requests; ordinary facts in PDFs stay in RAG. */
export function routeQuestion(question: string): Route {
    const q = question.trim().replace(/[.!?]+$/, '').replace(/\s+/g, ' ').replace(/\brealted\b/gi, 'related');
    if (isCapabilityQuestion(question) || /^(?:thanks(?: a lot| so much)?|thank you(?: so much)?|great thanks|okay thanks|ok thanks|bye|goodbye|see you)(?: please)?$/i.test(libraryQuestion(question))) return { kind: 'guidance' };
    if (isProvenanceQuestion(question)) return { kind: 'provenance' };
    if (inventoryRequest(question)) return { kind: 'metadata', field: 'inventory' };
    if (isPlainUploadList(question)) return {kind:'metadata',field:'list'};
    const request=documentRequest(question);
    if(request&&request.kind!=='summary')return {kind:'metadata',field:request.kind};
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
    if(/^(?:thanks|thank you|great thanks|okay thanks|ok thanks)/i.test(libraryQuestion(question)))return {status:'guidance',claims:[],citations:[],explanation:'You’re welcome. Ask me whenever you need something from your documents.'};
    if(/^(?:bye|goodbye|see you)$/i.test(libraryQuestion(question)))return {status:'guidance',claims:[],citations:[],explanation:'See you! Your documents will be here when you return.'};
    if (isCapabilityQuestion(question)) return { status:'guidance', claims:[], citations:[], explanation: 'I can answer questions about your uploaded PDFs, summarize and compare their contents, explain tables, and help you find information across your library. Ask me which files you have, how many pages they contain, or when you uploaded them. For document answers, open Answer details to verify the original evidence. I will say when the available sources do not support an answer.' };
    return { status: 'guidance', claims: [], citations: [], explanation: /^observe|^watch/i.test(question.trim()) ? 'The chat shows its processing status while an answer is being prepared. Ask a question about your documents to test it.' : 'Click an answer or its Answer details button to inspect the supporting evidence in the right-hand panel.' };
}
export function clarifyDocument(): Answer {
    return { status: 'clarification_required', clarificationKind:'document', claims: [], citations: [], explanation: 'Which document do you mean? Choose a file or include its name in your question.' };
}
/** A reference can only come from the newest eligible turn. Library activity and
 * greetings do not replace the subject. An unsuccessful content turn is a barrier. */
export type ReferenceOptions={allowUnavailable?:boolean;sourceFocus?:boolean;strict?:boolean};
export function recentTurn(history: HistoryTurn[], docs: DocumentContext[], options:ReferenceOptions={}): HistoryTurn | undefined {
    for (const turn of [...history].reverse()) {
        const route = routeQuestion(turn.question);
        if (turn.contextRole==='auxiliary'||(turn.contextRole==='provenance'&&!options.sourceFocus)||turn.status==='guidance')continue;
        if(!turn.contextRole&&(route.kind==='guidance'||(route.kind==='provenance'&&!options.sourceFocus)||(route.kind==='metadata'&&['count','list','inventory','updates'].includes(route.field))))continue;
        if (!turn.sources.length || (turn.status && !['answered','conflicting_evidence','metadata'].includes(turn.status))) return undefined;
        if (turn.sources.some(s => !docs.some(d => d.id === s.documentId && d.versionId === s.versionId && !!d.versionId && (options.allowUnavailable||['ready','partial'].includes(d.status))))) return undefined;
        return turn;
    }
    return undefined;
}
export function recentSources(history: HistoryTurn[], docs: DocumentContext[], options:ReferenceOptions={}): DocumentContext[] {
    const turn = recentTurn(history,docs,{...options,sourceFocus:true});
    const ids = new Set(turn?.sources.map(s=>s.documentId));
    return docs.filter(d=>ids.has(d.id));
}
const regexEscape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
/** A terminal period is punctuation, not a new file extension. Exact file names
 * still cannot match a substring of another file name or a different extension. */
function namedDocuments(question: string, docs: DocumentContext[]): {named: DocumentContext[]; unknown: boolean; ambiguous: boolean} {
    let remaining=question;
    const named: DocumentContext[]=[];
    for(const doc of [...docs].sort((a,b)=>b.name.length-a.name.length)) {
        const pattern=new RegExp(`(?<![\\p{L}\\p{N}_.-])${regexEscape(doc.name)}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}_-])`,'giu');
        if(pattern.test(remaining)){named.push(doc);remaining=remaining.replace(pattern,' ');}
        else if(named.some(d=>d.name.toLowerCase()===doc.name.toLowerCase()))named.push(doc);
    }
    let unknown=/\.pdf\b/i.test(remaining);
    // An operation's label is not a fabricated filename. Resolve it against
    // the real catalog using exact tokens and tightly bounded spelling errors.
    // Bare unmatched summary topics remain content questions, not file aliases.
    if(!unknown && !named.length) {
        const request=documentRequest(question);
        const target=request?.target;
        const shortLabel=remaining.match(/\b(?:the|my|this|that|about|in|from)\s+([\p{L}\p{N}][\p{L}\p{N}_-]{3,})\s+(?:document|report|file|pdf)\b/iu)?.[1];
        const legacy=shortLabel&&!/^(?:the|this|that|my|our|your|previous|same|these|those|other|another|all|both|any|each|every|selected|uploaded|current|latest|given|original|pdf|file|document|report)$/i.test(shortLabel)?shortLabel:undefined;
        const terminal=terminalDocumentAlias(question,docs);
        if(!target&&!legacy&&terminal.ambiguous)return {named:[],unknown:false,ambiguous:true};
        const alias=target?.kind==='alias'?target.text:target?.kind==='reference'?undefined:legacy??terminal.label;
        if(alias) {
            const matches=matchDocumentAlias(alias,docs);
            if(matches.length===1)named.push(matches[0]!);
            else if(matches.length>1)return {named:[],unknown:false,ambiguous:true};
            else if(request&&target?.kind==='alias'&&(request.kind!=='summary'||target.explicitDocument))unknown=true;
        }
    }
    return {named,unknown,ambiguous:new Set(named.map(d=>d.name.toLowerCase())).size!==named.length};
}
/** Resolve metadata using exact names, an explicit single-document scope, or prior verified sources. */
export function resolveDocument(question: string, docs: DocumentContext[], history: HistoryTurn[], scope: string[] | null, semanticReference?:SemanticReference, options:ReferenceOptions={}): DocumentContext | undefined {
    docs=scope===null?docs:docs.filter(d=>scope.includes(d.id));
    const {named,unknown,ambiguous} = namedDocuments(question, docs);
    if (unknown || ambiguous) return undefined;
    if (named.length) return named.length === 1 ? named[0] : undefined;
    // Do not resolve an unknown explicitly supplied PDF to the previous document.
    if (/\b[^\s]+\.pdf\b/i.test(question)) return undefined;
    if (scope?.length === 1&&!options.strict) return docs.find(d => d.id === scope[0]);
    const request=documentRequest(question);
    if (semanticReference ? semanticReference!=='independent' : needsQuestionContext(question)||request?.target.kind==='reference') {
        const recent = recentSources(history, docs,options);
        if (recent.length||options.strict) return recent.length === 1 ? recent[0] : undefined;
    }
    // A singleton is sufficient for a file-level operation, but cannot silently
    // replace an explicitly missing/obsolete subject from a previous turn.
    if(docs.length===1&&request?.target.kind==='reference'){
        const last=latestDocumentSubject(history);
        if(last){
            const names=namedDocuments(last.question,docs);
            if(names.unknown||names.ambiguous||last.status==='invalidated'||
                last.sources.some(s=>!docs.some(d=>d.id===s.documentId&&d.versionId===s.versionId))||
                (last.contextRole==='discovery'&&!last.sources.length))return undefined;
        }
    }
    return docs.length === 1 ? docs[0] : undefined;
}
const documentReference = /\b(?:that|this|those|these|same|previous)\s+(?:property|report|document|pdf|file|product|item|material|component|policy|project|system|service|price|rate|measurement|process)\b/i;
const multiDocument = /\b(?:all|every|both|other|different|another|multiple|across)\s+(?:the\s+|my\s+|uploaded\s+)?(?:documents?|reports?|pdfs?|files?|properties)\b/i;
export type ContentScope = { scope: string[] | null; clarify: boolean };
function latestDocumentSubject(history:HistoryTurn[]):HistoryTurn|undefined {
    return [...history].reverse().find(t=>{
        if(t.status==='guidance'||t.contextRole==='auxiliary'||t.contextRole==='provenance')return false;
        const route=routeQuestion(t.question);
        return !!t.contextRole||!(route.kind==='guidance'||route.kind==='provenance'||(route.kind==='metadata'&&['count','list','inventory','updates'].includes(route.field)));
    });
}
/** A summary of a file is different from a summary of a previous topic.
 * Use the server-owned subject after a file-level result, an explicit label,
 * or an unambiguous singleton with no competing reference. Keep ordinary
 * topic summaries and genuinely ambiguous requests in the semantic planner. */
export function documentSummaryScope(question:string,docs:DocumentContext[],history:HistoryTurn[],scope:string[]|null):ContentScope|undefined {
    const request=documentRequest(question);
    const selected=scope===null?docs:docs.filter(d=>scope.includes(d.id));
    const names=namedDocuments(question,selected);
    // Explicit file selection wins over an unresolved conversational pronoun.
    if(request?.kind!=='summary'){
        if(/^(?:please )?(?:summari[sz]e|(?:give|show|provide)(?: me)? (?:a |the )?(?:summary|overview))\b/i.test(question.trim())&&names.named.length===1&&!names.unknown&&!names.ambiguous)
            return {scope:[names.named[0]!.id],clarify:false};
        return;
    }
    if(names.unknown||names.ambiguous)return {scope,clarify:true};
    if(names.named.length===1)return {scope:[names.named[0]!.id],clarify:false};
    if(request.target.kind!=='reference')return;
    const prior=recentTurn(history,selected,{sourceFocus:true});
    if(!request.target.explicitDocument){
        if(prior&&prior.status!=='metadata'&&prior.contextRole!=='discovery')return;
        const latest=latestDocumentSubject(history);
        if(!prior&&latest&&(latest.status!=='clarification_required'||!documentRequest(latest.question)))return;
        if(!prior&&selected.length!==1)return;
    }
    const target=resolveDocument(question,selected,history,scope);
    return target?{scope:[target.id],clarify:false}:{scope,clarify:true};
}
/** Resolve on server-owned current references, not an LLM's rewritten question.
 * Unresolved singular references must not search unrelated documents. */
export function contentScope(question: string, docs: DocumentContext[], history: HistoryTurn[], original: string[] | null, semanticReference?:SemanticReference, options:ReferenceOptions={}): ContentScope {
    docs=original===null?docs:docs.filter(d=>original.includes(d.id));
    const {named,unknown,ambiguous} = namedDocuments(question, docs);
    const eligible = docs.filter(d => options.allowUnavailable||['ready','partial'].includes(d.status));
    // Explicit unknown names must not silently broaden or narrow the query.
    if (unknown || ambiguous) return {scope: original, clarify:true};
    if (named.length > 1) return {scope:named.map(d=>d.id),clarify:false};
    if (named.length && documentReference.test(question) && /\b(?:and|with|versus|vs)\b/i.test(question)) {
        const recent=recentSources(history,docs,options);
        return recent.length===1 ? {scope:[...new Set([...named.map(d=>d.id),recent[0]!.id])],clarify:false} : {scope:original,clarify:true};
    }
    if ((!semanticReference||semanticReference==='independent')&&multiDocument.test(question)) return {scope: original, clarify: false};
    if (named.length === 1) return {scope: [named[0]!.id], clarify: false};
    if (/\b[^\s]+\.pdf\b/i.test(question)) return {scope: original, clarify: true};
    const shortReference = /^(?:and |what about |how about )?(?:what (?:is|was|are|were) )?(?:its|their|that|this|the same)\s+[^?]{1,100}\??$/i.test(question.trim());
    if (semanticReference==='independent'||(!semanticReference && !documentReference.test(question) && !shortReference && !isFollowup(question))) return {scope: original, clarify: false};
    if (original?.length === 1&&!options.strict) return {scope: original, clarify: false};
    const recent = recentSources(history, docs,options);
    if (recent.length === 1 && eligible.some(d => d.id === recent[0]!.id)) return {scope: [recent[0]!.id], clarify: false};
    if (recent.length > 1 && (semanticReference==='previous_set'||(/\b(?:them|those|these|their|both)\b/i.test(question) && !/\b(?:that|this|its|it)\b/i.test(question)))) return {scope:recent.map(d=>d.id),clarify:false};
    if (!options.strict&&recent.length === 0 && docs.length === 1 && eligible.length === 1 && !history.some(turn=>routeQuestion(turn.question).kind==='discovery')) return {scope: [eligible[0]!.id], clarify: false};
    return {scope: original, clarify: true};
}
/** A follow-up has an explicit linguistic dependency, rather than just a generic
 * request to explain a topic. Never treat application metadata as factual context. */
export function isFollowup(question: string): boolean {
    return documentReference.test(question) || /\b(?:its|their|that product|that item|that rate|that price|the same|of it|for it|does it|would it|did they|compare them|how about them)\b/i.test(question) || /^(?:and\b|what about\b|how about\b|how so\b|why\??$)/i.test(question.trim());
}
export function contextualTurn(question:string, docs:DocumentContext[], history:HistoryTurn[], scope:string[]|null, semanticReference?:SemanticReference): HistoryTurn|undefined {
    if(semanticReference==='independent'||(!semanticReference&&!isFollowup(question)))return undefined;
    const turn=recentTurn(history,docs);
    if(!turn || (turn.status && turn.status!=='answered' && turn.status!=='conflicting_evidence') || turn.contextRole==='discovery' || (!turn.contextRole&&routeQuestion(turn.question).kind!=='content'))return undefined;
    const names=namedDocuments(question,docs);
    if(names.unknown||names.ambiguous||names.named.some(d=>!turn.sources.some(s=>s.documentId===d.id)))return undefined;
    if(scope && turn.sources.some(s=>!scope.includes(s.documentId)))return undefined;
    // A newly named compound identifier overrides the prior subject.
    const identifiers=question.match(/\b[a-z]+[-_][a-z0-9]*\d[a-z0-9-]*\b/gi)??[];
    if(identifiers.some(id=>!(turn.question+' '+turn.answer).toLowerCase().includes(id.toLowerCase())))return undefined;
    return turn;
}
/** Query augmentation never drops user numbers or changes authorized scope. */
export function contextualQuestion(question:string, turn:HistoryTurn|undefined): {query:string; prompt:string; pinnedChunkIds:string[]} {
    if(!turn)return {query:question,prompt:question,pinnedChunkIds:[]};
    const reference=turn.question.slice(0,1000);
    const titles=[...new Set(turn.sources.map(s=>s.documentName))].join(', ').slice(0,600);
    const context=turn.answer.slice(0,900);
    return {query:[question,reference,titles].join('\n').slice(0,4000),prompt:`Current user question: ${question}\nPrior question (reference only): ${reference}\nPrevious verified answer (resolve the subject only; not evidence): ${context}\nPreviously cited documents: ${titles}\nAnswer the current question using fresh evidence below, not the earlier answer as a factual source.`,pinnedChunkIds:[...new Set((turn.citations??[]).map(c=>c.chunkId))].slice(0,8)};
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
