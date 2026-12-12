import type { Answer } from '../core/contracts.ts';
import { AppError } from '../core/errors.ts';
import { trace } from '../core/trace.ts';
import { guidanceFor, routeQuestion, isCapabilityQuestion, type DocumentContext, type HistoryTurn, type Route } from './routing.ts';
import { libraryOperations,libraryMetrics,libraryFilters,libraryOrders,decodeAdditionalLibraryQueries,catalogTaskKey,type LibraryQuery } from './library-query.ts';

export const intents = ['content','inventory','updates','uploaded','version_uploaded','status','pages','size','library_query','provenance','social','recall','capability','original_file_metadata','clarify','outside_scope'] as const;
export const intentDomains=['catalog','document','attribution','conversation','application','clarification'] as const;
export type IntentDomain=typeof intentDomains[number];
export const references = ['independent','previous','previous_set'] as const;
export const answerModes = ['direct','overview','comparison','analysis','calculation','rephrase'] as const;
export type AnswerMode = typeof answerModes[number];
export type SemanticReference = typeof references[number];
export type IntentPlan = {
    intent: typeof intents[number]; reference: typeof references[number]; mode: AnswerMode;
    query: string; reply: string; turn: number; quote: string;
    libraryOperation:LibraryQuery['operation'];libraryMetric:LibraryQuery['metric'];libraryFilter:LibraryQuery['filter'];libraryOrder:LibraryQuery['order'];libraryLimit:number;
    /** Flat bounded list of additional catalog operations; empty for other intents. */
    libraryExtra?:string;
};
export type ConversationReply = {question: string; answer: Answer};

/** The planner has no PDF contents, provider secrets, DB IDs, or tool execution
 * privileges. History and names are untrusted data and current-scope only. */
export function intentInput(question: string, documents: DocumentContext[], history: ConversationReply[], accepted:DocumentContext[]=documents) {
    return {
        question,
        documentCount: accepted.length,
        searchableCount: documents.filter(d => ['ready','partial'].includes(d.status)).length,
        documents: accepted.slice(0,30).map(d => ({name:d.name.slice(0,180),status:d.status})),
        turns: history.slice(-8).map((t,i)=>({
            turn:i+1, question:t.question.slice(0,700), status:t.answer.status,
            contextRole:t.answer.contextRole??'subject',
            resultDomain:t.answer.status==='metadata'?'catalog':t.answer.contextRole==='provenance'?'attribution':t.answer.status==='guidance'?'conversation':'document',
            recordFields:[...new Set((t.answer.metadataSources??[]).map(s=>s.field))].slice(0,8),
            sources:[...new Set((t.answer.subjectSources??[...t.answer.citations,...(t.answer.metadataSources??[])]).filter(c=>[...documents,...accepted].some(d=>d.id===c.documentId&&d.versionId===c.versionId)).map(c=>c.documentName))].slice(0,8),
        })),
    };
}
export type IntentInput = ReturnType<typeof intentInput>;

export function validateIntent(plan: IntentPlan,input?:IntentInput): IntentPlan {
    // The provider schema enforces the closed enums and length/type limits.
    // Reject inconsistent operations; never invent a replacement answer.
    if (!intents.includes(plan.intent)||!references.includes(plan.reference)||!answerModes.includes(plan.mode)
        || !Number.isInteger(plan.turn)||plan.turn<0||plan.turn>8
        || typeof plan.query!=='string'||plan.query.length>600
        || typeof plan.reply!=='string'||plan.reply.length>400
        || typeof plan.quote!=='string'||plan.quote.length>700
        || ((plan.intent==='social'||plan.intent==='clarify')&&!plan.reply.trim())
        || !libraryOperations.includes(plan.libraryOperation)||!libraryMetrics.includes(plan.libraryMetric)||!libraryFilters.includes(plan.libraryFilter)||!libraryOrders.includes(plan.libraryOrder)||!Number.isInteger(plan.libraryLimit)||plan.libraryLimit<0||plan.libraryLimit>100
        || (plan.intent==='library_query'&&plan.libraryOperation==='sum'&&!['pages','size'].includes(plan.libraryMetric))
        || (plan.intent==='recall'&&(!plan.turn||!plan.quote.trim())))
        throw new AppError(503,'AI_INVALID_RESPONSE','The conversation planner returned an invalid operation. Please retry.',true);
    if(input&&plan.turn>input.turns.length)throw new AppError(503,'AI_INVALID_RESPONSE','The selected conversation turn is not present in the current history.',true);
    const extra=decodeAdditionalLibraryQueries(plan.libraryExtra);
    if(extra.length&&(plan.intent!=='library_query'||plan.quote.trim()))throw new AppError(503,'AI_INVALID_RESPONSE','Additional catalog operations require a metadata-only library query. Clarify unsupported content/record combinations.',true);
    if(extra.length){
        const tasks=[primaryLibraryQuery(plan),...extra].map(q=>JSON.stringify(q));
        if(new Set(tasks).size!==tasks.length)throw new AppError(503,'AI_INVALID_RESPONSE','Duplicate catalog operations are not allowed.',true);
    }
    if(plan.intent==='library_query'){
        // A document set is selected from actual catalog records unless the
        // user explicitly supplies a condition about PDF subject matter.
        // The condition is a verbatim user span, never a fabricated topic.
        // The provider independently verifies its meaning before execution.
        const topic=plan.quote.trim();
        const reject=(reason:string):never=>{throw new AppError(503,'AI_INVALID_RESPONSE',reason,true);};
        if(plan.query.trim())reject('Document selection must use quote for an optional content predicate, not a generated search query.');
        if(topic){
            if(topic.length>400)reject('The content predicate exceeds the supported length.');
            const source=plan.turn&&plan.reference!=='independent'?input?.turns[plan.turn-1]?.question:input?.question;
            if(!source||!source.includes(topic))reject('The content predicate must be an exact span of the current question or the explicitly referenced user turn.');
            if(!['list','count'].includes(plan.libraryOperation)||plan.libraryFilter!=='all'||plan.libraryMetric!=='name'||plan.libraryLimit!==0)
                reject('A content-filtered set supports an unbounded list/count only. Do not silently ignore other requested constraints; clarify if needed.');
        }
    }
    return plan;
}

/** The requested operation owns its data domain; a prior answer's operation
 * is not inherited just because its source is the new subject. */
export function intentDomain(plan:IntentPlan):IntentDomain {
    switch(plan.intent){
        case 'library_query':return plan.quote.trim()?'document':'catalog';
        case 'inventory':case 'updates':case 'uploaded':case 'version_uploaded':case 'status':case 'pages':case 'size':return 'catalog';
        case 'content':return 'document';
        case 'provenance':return 'attribution';
        case 'social':case 'recall':return 'conversation';
        case 'clarify':return 'clarification';
        default:return 'application';
    }
}

/** Turn aliases correspond exactly to the planner's current-history array.
 * An explicit reference never falls back to an unrelated latest result. A
 * source-navigation answer can name the subject, but its text is not a new
 * factual answer to reuse. */
export function referenceHistory(plan:IntentPlan|undefined,history:HistoryTurn[]):{turns:HistoryTurn[];explicit:boolean}{
    if(!plan||plan.reference==='independent'||!plan.turn||['recall','provenance'].includes(plan.intent))return {turns:history,explicit:false};
    const picked=history.slice(-8)[plan.turn-1];
    return {turns:picked?[{...picked,contextRole:picked.contextRole==='provenance'?'discovery':picked.contextRole}]:[],explicit:true};
}

function primaryLibraryQuery(plan:IntentPlan):LibraryQuery{
    return {operation:plan.libraryOperation,metric:plan.libraryMetric,filter:plan.libraryFilter,order:plan.libraryOrder,limit:plan.libraryLimit};
}
/** A second independent model pass identifies actual requested operation/metric
 * pairs. Domain agreement alone cannot prove that a compound plan is complete.
 * The review cannot add operations or read records; it can only reject a plan. */
export function validateCatalogCoverage(plan:IntentPlan,requirements:string):void{
    const invalid=(reason:string):never=>{throw new AppError(503,'AI_INVALID_RESPONSE',reason,true);};
    // This field is meaningful only for a catalog executor. An approved
    // document route must not fail because a flat-schema field is populated.
    if(intentDomain(plan)!=='catalog')return;
    if(typeof requirements!=='string'||!requirements.trim()||requirements.length>120)invalid('Independently identify the requested catalog operations and metrics.');
    const allowed=new Set(libraryOperations.flatMap(op=>libraryMetrics.filter(metric=>op!=='sum'||metric==='pages'||metric==='size').map(metric=>catalogTaskKey(op,metric))));
    const requested=requirements.split(',').map(x=>x.trim());
    if(requested.length>7||requested.some(x=>!allowed.has(x)))invalid('Catalog review must identify valid operation:metric pairs, including count:name.');
    let provided:string[];
    if(plan.intent==='library_query')provided=[primaryLibraryQuery(plan),...decodeAdditionalLibraryQueries(plan.libraryExtra)].map(q=>catalogTaskKey(q.operation,q.metric));
    else if(plan.intent==='inventory')provided=['list:name','list:pages','list:status','count:name'];
    else if(plan.intent==='updates')provided=['list:name','list:version','list:version_uploaded','list:status','count:name'];
    else provided=['list:'+plan.intent];
    const missing=requested.filter(task=>!provided.includes(task));
    if(missing.length)invalid('The plan omits requested catalog operations: '+[...new Set(missing)].join(', ')+'. Use one typed operation per requested result.');
}
export type IntentReview={domain:IntentDomain;verdict:'accept'|'revise';feedback:string;catalogRequirements:string};
/** All domains still require independent agreement; applicable catalog
 * operations must be complete. Irrelevant fields grant no execution rights. */
export function validateIntentReview(plan:IntentPlan,review:IntentReview):void{
    if(review.verdict!=='accept'||review.domain!==intentDomain(plan))
        throw new AppError(503,'AI_INVALID_RESPONSE','The operation does not match the current request. '+(review.feedback||'Re-evaluate the requested data domain and subject.'),true);
    validateCatalogCoverage(plan,review.catalogRequirements);
}
/** The provider transports a flat object for cross-model compatibility, but
 * the executor consumes a discriminated operation. Inactive slots cannot
 * cause rejection or affect retrieval. Active fields remain strictly checked. */
export function canonicalIntent(raw:IntentPlan):IntentPlan{
    const plan={...raw};
    if(plan.intent!=='library_query'){
        plan.libraryOperation='list';plan.libraryMetric='name';plan.libraryFilter='all';plan.libraryOrder='asc';plan.libraryLimit=0;plan.libraryExtra='';
    }
    if(plan.intent!=='content'&&plan.intent!=='library_query')plan.query='';
    if(plan.intent!=='recall'&&plan.intent!=='library_query')plan.quote='';
    if(plan.intent!=='social'&&plan.intent!=='clarify')plan.reply='';
    if(plan.reference==='independent'&&plan.intent!=='recall'&&plan.intent!=='provenance')plan.turn=0;
    return plan;
}
type PlanningProvider={
    plan:(feedback:string,attempt:number)=>Promise<IntentPlan>;
    review:(plan:IntentPlan,attempt:number)=>Promise<IntentReview>;
};
const invalidPlan=(error:unknown):error is AppError=>error instanceof AppError&&error.code==='AI_INVALID_RESPONSE';
/** Evidence-producing operations are judged against evidence, not against a
 * second speculative catalog classifier. Content still requires authorized
 * scope resolution, exact quotations, and independent claim verification.
 * Non-evidence operations and content-filtered file selection require the
 * independent operation review before execution. Ambiguity is a normal
 * conversational outcome; transport/schema/provider outages remain errors. */
export async function resolveIntentPlan(input:IntentInput,provider:PlanningProvider):Promise<IntentPlan>{
    let feedback='';
    const domains=new Set<IntentDomain>();
    let invalidReference=false;
    const clarification=(raw:IntentPlan):IntentPlan=>{
        const mixed=domains.has('catalog')&&domains.has('document');
        const reply=mixed?'Are you asking for information inside your PDFs, or details about the uploaded files themselves?':
            invalidReference?'Which document or earlier answer do you mean? Include its name or the detail you want to revisit.':
            'Could you clarify what you want to find or do with your documents? I want to make sure I use the right information.';
        trace('ask.intent_clarification',{domains:[...domains],invalidReference});
        return canonicalIntent({...raw,intent:'clarify',reference:'independent',mode:'direct',turn:0,reply});
    };
    for(let attempt=1;attempt<=2;attempt++){
        let raw:IntentPlan;
        try{raw=await provider.plan(feedback,attempt);}
        catch(error){if(!invalidPlan(error)||attempt===2)throw error;feedback='Return the required operation schema with valid fields.';continue;}
        domains.add(intentDomain(raw));
        let plan:IntentPlan;
        try{plan=validateIntent(canonicalIntent(raw),input);}
        catch(error){
            if(!invalidPlan(error))throw error;
            feedback=error.message.slice(0,600);
            invalidReference ||= raw.reference!=='independent'&&raw.turn>input.turns.length;
            trace('ask.intent_contract_rejected',{attempt,domain:intentDomain(raw)});
            if(attempt===2)return clarification(raw);
            continue;
        }
        const domain=intentDomain(plan);
        if(plan.intent==='content'){
            trace('ask.intent_evidence_route',{attempt,reference:plan.reference,mode:plan.mode});
            return plan;
        }
        let review:IntentReview;
        try{review=await provider.review(plan,attempt);}
        catch(error){if(!invalidPlan(error)||attempt===2)throw error;feedback='Return the required review schema.';continue;}
        domains.add(review.domain);
        trace('ask.intent_reviewed',{attempt,proposedDomain:domain,reviewedDomain:review.domain,verdict:review.verdict});
        try{validateIntentReview(plan,review);return plan;}
        catch(error){
            if(!invalidPlan(error))throw error;
            feedback=error.message.slice(0,600);
            if(attempt===2)return clarification(plan);
        }
    }
    throw new AppError(503,'AI_INVALID_RESPONSE','No valid operation was returned.',true);
}
export function routeFromIntent(plan: IntentPlan): Route {
    switch(plan.intent){
        case 'content': return {kind:'content'};
        case 'provenance': return {kind:'provenance'};
        case 'library_query':{
            if(plan.quote.trim())return {kind:'discovery',topic:plan.quote.trim()};
            const additionalQueries=decodeAdditionalLibraryQueries(plan.libraryExtra);
            return {kind:'library_query',query:primaryLibraryQuery(plan),...(additionalQueries.length?{additionalQueries}:{})};
        }
        case 'inventory': case 'updates':
        case 'uploaded': case 'version_uploaded': case 'status': case 'pages': case 'size':
            return {kind:'metadata',field:plan.intent};
        default:return {kind:'guidance'};
    }
}
export function plannedReference(plan:IntentPlan|undefined):SemanticReference|undefined {
    return plan?.reference;
}

/** Turn numbers are aliases for server-owned, invalidation-bounded history,
 * not user/model-supplied message IDs. Do not jump over an unanswered turn. */
export function attributedReply(history:ConversationReply[],turn=0):Answer|undefined {
    const recent=history.slice(-8);
    if(turn) return recent[turn-1]?.answer;
    return [...recent].reverse().find(t=>t.answer.status!=='guidance'&&t.answer.contextRole!=='provenance')?.answer;
}

export function conversationReply(plan:IntentPlan,history:ConversationReply[]):Answer {
    const guidance=(explanation:string):Answer=>({status:'guidance',claims:[],citations:[],explanation});
    switch(plan.intent){
        case 'social': return guidance(plan.reply.trim());
        case 'capability': return guidanceFor('what can you do');
        case 'original_file_metadata': return guidance('The original PDF metadata (such as its embedded file creation or modification timestamp) is not indexed in this application. I can look for a date stated in the PDF or give you the date it was uploaded.');
        case 'outside_scope': return guidance('I can help with your uploaded PDFs and our current conversation. I do not provide outside facts as verified document answers.');
        case 'clarify': return {status:'clarification_required',claims:[],citations:[],explanation:plan.reply.trim()};
        case 'recall': {
            const prior=history.slice(-8)[plan.turn-1];
            const quote=plan.quote.trim();
            // Exact user-authored conversation evidence, not an assistant's
            // earlier factual answer, is the only source for chat recall.
            if(prior&&quote&&prior.question.includes(quote))
                return guidance('Earlier in this conversation, you told me: “'+quote+'”');
            return {status:'clarification_required',claims:[],citations:[],explanation:'I could not verify that detail in our current conversation. Could you tell me again?'};
        }
        default:throw new AppError(500,'INTENT_EXECUTION_MISMATCH','The selected operation is not a conversational reply.');
    }
}

/** Search expansion is advisory only. The original words and numbers always
 * remain in the query and the answer model gets the original question. */
export function plannedQuery(original:string,contextual:string,plan:IntentPlan|undefined):string {
    const base=contextual.startsWith(original)?contextual:original+'\n'+contextual;
    const hint=plan?.intent==='content'?plan.query.trim():'';
    return (base+(hint&&hint!==original?'\n'+hint:'')).slice(0,4000);
}
const presentation:Record<AnswerMode,string>={
    direct:'',
    overview:'Organize the important supported ideas into a coherent overview, grouping related facts instead of copying separate fragments.',
    comparison:'Explain comparable similarities and differences, identify each source, and distinguish missing or incomparable information.',
    analysis:'Explain relationships, practical implications and supported reasoning; distinguish what the documents state from deductions or suggestions based on them.',
    calculation:'Identify the relevant cited inputs, show the arithmetic and units, and do not assume missing rates or quantities.',
    rephrase:'Re-explain the previous subject in the format or level of detail requested now, using freshly retrieved current evidence.',
};
export function plannedPrompt(prompt:string,plan:IntentPlan|undefined):string {
    const style=plan?presentation[plan.mode]:'';
    return style?prompt+'\nServer presentation guidance (not evidence): '+style:prompt;
}
export function plannedCoverage(plan:IntentPlan|undefined,ready:number):'page'|'document'|null {
    return plan&&['overview','comparison','analysis'].includes(plan.mode)?(ready===1?'page':'document'):null;
}

/** Only stable, unambiguous operations bypass semantic planning. In
 * particular, a regex for "uploaded" or "status" must not swallow a mixed
 * natural-language question. The legacy parser remains for cheap exact
 * inventory/help operations and historical compatibility. Discovery must
 * pass the same semantic content-predicate contract as other set queries. */
/** A complete, singular upload-history request is application metadata, even
 * for an unindexed PDF. Do not let a model turn it into PDF-content retrieval.
 * Compound requests and embedded-document dates still use semantic planning. */
function explicitUploadDate(question:string):Route|undefined {
    const q=question.trim().replace(/[?!]+$/,'').trim();
    const target=/^when (?:did (?:i|we) upload|have (?:i|we) uploaded)\s+(.+)$/i.exec(q)?.[1]
        ?? /^when (?:was|were)\s+(.+?)\s+uploaded$/i.exec(q)?.[1];
    if(!target)return;
    const version=/^(?:the )?(?:current|latest|new|replacement) version of\s+/i;
    const name=target.replace(version,'').trim();
    const reference=/^(?:it|this|that|(?:this|that|the|my) (?:document|pdf|file|report))$/i.test(name);
    const filename=name.replace(/^(["'])(.*)\1$/,'$2');
    const singleFile=/^[^?!;\r\n]+\.pdf$/i.test(filename)&&
        (filename.match(/\.pdf\b/gi)?.length??0)===1&&
        !/\b(?:and|or)\s+(?:when|what|how|which|why|who|show|list|summari[sz]e|explain|compare|give|tell|did|does|is|are|was|were)\b/i.test(filename)&&
        !/\b(?:according to|in the report|in the document)\b/i.test(filename);
    if(!reference&&!singleFile)return;
    return {kind:'metadata',field:version.test(target)?'version_uploaded':'uploaded'};
}
export function initialRoute(question:string):Route{
    const upload=explicitUploadDate(question);
    if(upload)return upload;
    const route=routeQuestion(question);
    if(route.kind==='metadata'&&['count','list','inventory','updates'].includes(route.field))return route;
    if(route.kind==='guidance'&&isCapabilityQuestion(question))return route;
    if(route.kind==='provenance')return route;
    return {kind:'content'};
}
