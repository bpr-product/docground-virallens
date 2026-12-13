import { withRequestProgress,reportProgress } from '../core/request-progress.ts';
import { forUser, lockWorkspace } from '../database/db.ts';
import type { Tx } from '../database/db.ts';
import { consume } from '../database/usage.ts';
import { AppError, conflict, notFound } from '../core/errors.ts';
import { policy } from '../core/policy.ts';
import type { Answer, Citation } from '../core/contracts.ts';
import { activeModels, embedTexts, draftAnswer, verifyClaims, reviewClaims, selectDocumentEvidence, confirmDocumentEvidence, selectTableDescriptors, planIntent } from '../providers/ai.ts';
import { abstain, coverageMode, screenEvidence, evidenceFirstQuestion,libraryWideQuestion,independentLibraryOverview } from './evidence.ts';
import { answerFromEvidence, greeting, isGreeting } from './answering.ts';
import { trace, traced, traceContent } from '../core/trace.ts';
import { retrieve, retrieveDiscovery,retrieveStructuredRateEvidence,retrieveDocumentSearch,readTableCatalog,readTableRows } from './retrieval.ts';
import { structuredRateTarget,structuredRateAnswer,uniquelyLocatedRateDocument } from './structured-rates.ts';
import { answerCoverageNotes } from './coverage.ts';
import { routeQuestion, guidanceFor, provenanceAnswer, metadataAnswer, resolveDocument, contentScope, documentSummaryScope, clarifyDocument, contextualTurn, contextualQuestion } from './routing.ts';
import type { HistoryTurn, Route } from './routing.ts';
import { intentInput, routeFromIntent, plannedReference, attributedReply, conversationReply, plannedQuery, plannedPrompt, plannedCoverage, initialRoute, referenceHistory } from './intent.ts';
import { queryLibraryBatch } from './library-query.ts';
import { libraryRecords } from './library.ts';
import { discover } from './discovery.ts';
import {enumerationRequest,explicitEnumeration} from './query-operations.ts';
import {tableAnswer,tablePolicy} from './structured-tables.ts';
import {citationWindows} from './draft-protocol.ts';
import { documentSearchTopic,literalDocumentMatches,continuationTopic } from './document-search.ts';
import { extractionWarnings } from '../documents/health.ts';
import { InFlightAnswers } from './in-flight.ts';
import { currentHistory } from './history.ts';
import { withChatAdmission } from '../providers/ai-gateway.ts';
import { checkDeadline,aiPolicy } from '../core/ai-budget.ts';
import { groqBackupEnabled } from '../core/config.ts';
import { embeddingUnavailable } from '../providers/availability.ts';
import { activeGenerationIdentity } from '../providers/ai.ts';
import { answerKeys, boundEvidence, queryEmbeddingKey, unitPriceIntent, type CacheKeys } from './cache-keys.ts';
import { readCachedAnswer, readQueryEmbedding, writeCachedAnswer, writeQueryEmbedding } from '../database/rag-cache.ts';
import { isApplicationOverride, guardedGuidance } from './input-guards.ts';
import { verifiedUnitPrice,listedUnitPriceIntent } from './grounded-cost.ts';
export type Conversation = {
    id: string;
    title: string;
    documentIds: string[] | null;
    createdAt: string;
    updatedAt: string;
};
export type Message = {
    id: string;
    requestId: string;
    question: string;
    answer: Answer;
    knowledgeRevision: string;
    createdAt: string;
};
const convFields = `id,title,document_ids AS "documentIds",created_at AS "createdAt",updated_at AS "updatedAt"`;
const messageFields = `id,request_id AS "requestId",question,answer,knowledge_revision AS "knowledgeRevision",created_at AS "createdAt"`;
async function conversation(tx: Tx, id: string) { const { rows: [c] } = await tx.query<Conversation>(`SELECT ${convFields} FROM docground.conversations WHERE id=$1`, [id]); if (!c)
    throw notFound(); return c; }
export async function createConversation(userId: string, ids: string[] | null) { return forUser(userId, async (tx, ws) => { await lockWorkspace(tx, ws); const scope = ids === null ? null : [...new Set(ids)]; if (scope !== null) {
    if (!scope.length)
        throw new AppError(400, 'EMPTY_SCOPE', 'Choose at least one document or all documents.');
    const result = await tx.query(`SELECT id FROM docground.documents WHERE id=ANY($1::uuid[]) AND status<>'deleting'`, [scope]);
    if (result.rowCount !== scope.length)
        throw notFound();
} const { rows: [c] } = await tx.query<Conversation>(`INSERT INTO docground.conversations(workspace_id,document_ids) VALUES($1,$2) RETURNING ${convFields}`, [ws, scope]); return c!; }); }
export async function listConversations(userId: string) { return forUser(userId, async (tx) => (await tx.query<Conversation>(`SELECT ${convFields} FROM docground.conversations ORDER BY updated_at DESC,id LIMIT 100`)).rows); }
export async function getConversation(userId: string, id: string) { return forUser(userId, async (tx) => { const c = await conversation(tx, id); const { rows } = await tx.query<Message>(`SELECT ${messageFields} FROM docground.messages WHERE conversation_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100`, [id]); return { ...c, messages: rows.reverse() }; }); }
export async function deleteConversation(userId: string, id: string) { return forUser(userId, async (tx, ws) => { await lockWorkspace(tx, ws); const r = await tx.query('DELETE FROM docground.conversations WHERE id=$1', [id]); if (!r.rowCount)
    throw notFound(); }); }
async function prior(tx: Tx, id: string, requestId: string, question: string) { const { rows: [m] } = await tx.query<Message>(`SELECT ${messageFields} FROM docground.messages WHERE conversation_id=$1 AND request_id=$2`, [id, requestId]); if (m && m.answer.status === 'invalidated' && m.question !== question)
    throw conflict('This earlier request was cleared when a source changed. Submit a new question.'); if (m && m.question !== question)
    throw conflict('This request identifier has already been used for a different question.'); return m; }
async function scopeState(tx: Tx, scope: string[] | null) { const { rows } = await tx.query<{
    id: string;
    name: string;
    status: string;
    active_version_id: string | null;
    embedding_model: string | null;
    warnings: string[] | null;
    has_vectors: boolean;
    page_count:number|null;
}>(`SELECT d.id,d.name,d.status,d.active_version_id,v.embedding_model,v.warnings,v.page_count,EXISTS(SELECT 1 FROM docground.chunks c WHERE c.workspace_id=d.workspace_id AND c.version_id=v.id AND v.embedding_model=$2 AND c.embedding IS NOT NULL AND vector_dims(c.embedding)=$3) AS has_vectors FROM docground.documents d LEFT JOIN docground.versions v ON v.workspace_id=d.workspace_id AND v.id=d.active_version_id WHERE d.status<>'deleting' AND ($1::uuid[] IS NULL OR d.id=ANY($1))`, [scope,activeModels.embedding,activeModels.dimensions]); if (scope && rows.length !== scope.length)
    throw conflict('A selected document is no longer available. Start a new conversation.'); return rows; }
const inFlightAnswers = new InFlightAnswers<Message>();
export function ask(userId: string, id: string, question: string, requestId: string): Promise<Message> {
    return inFlightAnswers.run(JSON.stringify([userId, id, requestId]), question, () => withRequestProgress(userId,id,requestId,async () => {
        // Social, metadata and explicit application-override requests never
        // consume AI admission slots. Existing request-ID recovery is checked
        // before admission, including when a different process saved the answer.
        const route=initialRoute(question);
        if(isGreeting(question)||isApplicationOverride(question)||route.kind==='metadata'||route.kind==='guidance'||route.kind==='provenance')return answerQuestion(userId,id,question,requestId);
        const preflight=await forUser(userId,async(tx,ws)=>{await conversation(tx,id);return {ws,existing:await prior(tx,id,requestId,question)};});
        if(preflight.existing)return preflight.existing;
        return withChatAdmission(preflight.ws,()=>answerQuestion(userId,id,question,requestId));
    }));
}
async function answerQuestion(userId: string, id: string, question: string, requestId: string): Promise<Message> {
    const receivedAt = Date.now();
    trace('ask.received', { conversationId: id, clientRequestId: requestId, questionChars: question.length, question: traceContent(question) });
    const override=isApplicationOverride(question);
    let route:Route = isGreeting(question)||override ? { kind: 'guidance' } : initialRoute(question);
    const snapshot = await forUser(userId, async (tx, ws) => {
        const revision = await lockWorkspace(tx, ws);
        const c = await conversation(tx, id);
        const existing = await prior(tx, id, requestId, question);
        if(existing)return {kind:'existing' as const,existing};
        await consume(tx, ws, 'answer', policy.answerRequestsPerHour);
        const docs = await scopeState(tx, c.documentIds);
        const recent = (await tx.query<{question:string;answer:Answer}>(`SELECT question,answer FROM docground.messages WHERE conversation_id=$1 ORDER BY created_at DESC,id DESC LIMIT 8`,[id])).rows.reverse();
        const replies=currentHistory(recent);
        const history:HistoryTurn[]=replies.map(r=>({
            question:r.question.slice(0,1000),status:r.answer.status,contextRole:r.answer.contextRole,
            citations:r.answer.citations.slice(0,12),answer:r.answer.claims.map(claim=>claim.text).join(' ').slice(0,1200),
            sources:(r.answer.subjectSources??[...r.answer.citations,...(r.answer.metadataSources??[])]).filter(s=>docs.some(d=>d.id===s.documentId)).map(({documentId,versionId,documentName})=>({documentId,versionId,documentName})).filter((s,i,all)=>all.findIndex(x=>x.documentId===s.documentId&&x.versionId===s.versionId)===i).slice(0,20),
        }));
        let structured:{answer:Answer;documentId:string;versionId:string}|undefined;
        if(route.kind==='content'){
            const candidates=docs.map(d=>({id:d.id,name:d.name,status:d.status,versionId:d.active_version_id,warnings:d.warnings}));
            const item=listedUnitPriceIntent(question);
            let target=structuredRateTarget(question,candidates,history);
            let rows=target?.document.versionId?await retrieveStructuredRateEvidence(tx,ws,[target.document.id],target.document.versionId,target.item):undefined;
            if(!target&&item&&candidates.length>1){
                rows=await retrieveStructuredRateEvidence(tx,ws,c.documentIds,null,item);
                const located=rows?uniquelyLocatedRateDocument(candidates,rows):undefined;
                if(located)target=structuredRateTarget(question,[located],history);
            }
            if(target?.document.versionId&&rows){
                const answer=structuredRateAnswer(question,target,rows);
                if(answer)structured={answer,documentId:target.document.id,versionId:target.document.versionId};
            }
        }
        let documentSearch:Answer|undefined;
        if(route.kind==='discovery'&&documentSearchTopic(question)){
            const selection=contentScope(question,docs.map(d=>({id:d.id,name:d.name,status:d.status,versionId:d.active_version_id})),history,c.documentIds,'independent');
            if(!selection.clarify){
                const rows=await retrieveDocumentSearch(tx,ws,selection.scope,route.topic);
                documentSearch=literalDocumentMatches(route.topic,rows);
                if(documentSearch){
                    const uncertain=docs.filter(d=>documentSearch!.citations.some(c=>c.documentId===d.id)&&extractionWarnings(d.warnings).length);
                    if(uncertain.length)documentSearch={...documentSearch,explanation:documentSearch.explanation+' Extraction may be incomplete in '+uncertain.map(d=>d.name).join(', ')+'.'};
                }
            }
        }
        const accepted=route.kind==='content'&&!structured&&!unitPriceIntent(question)?await libraryRecords(tx,ws,c.documentIds):[];
        return {kind:'snapshot' as const,workspaceId:ws,revision,scope:c.documentIds,docs,accepted,replies,history,structured,documentSearch};
    });
    if(snapshot.kind==='existing')return snapshot.existing;
    const documentContext=snapshot.docs.map(d=>({id:d.id,name:d.name,status:d.status,versionId:d.active_version_id}));
    // A whole-file summary of an already resolved document needs no generated
    // history index. The answer itself still requires fresh PDF evidence.
    const priorTopic=route.kind==='content'&&!snapshot.structured?continuationTopic(question,snapshot.history):undefined;
    const directSummary=route.kind==='content'&&!snapshot.structured&&!priorTopic?documentSummaryScope(question,documentContext,snapshot.history,snapshot.scope):undefined;
    const directContent=route.kind==='content'&&!directSummary&&(!!priorTopic||evidenceFirstQuestion(question)||explicitEnumeration(question,documentContext,snapshot.history));
    const plan=route.kind==='content'&&!snapshot.structured&&!directSummary&&!directContent&&!listedUnitPriceIntent(question)?await planIntent(intentInput(question,documentContext,snapshot.replies,snapshot.accepted)):undefined;
    if(plan)route=routeFromIntent(plan);
    const reference=directContent||(route.kind==='discovery'&&documentSearchTopic(question))?'independent' as const:plannedReference(plan);
    const chosenHistory=referenceHistory(plan,snapshot.history);
    const resolution=(snapshot.structured?{scope:[snapshot.structured.documentId],clarify:false}:undefined)??directSummary??((route.kind==='content'||route.kind==='discovery')?contentScope(question,documentContext,chosenHistory.turns,snapshot.scope,reference,{strict:chosenHistory.explicit}):{scope:snapshot.scope,clarify:false});
    const effectiveScope=resolution.scope;
    const turn=route.kind==='content'&&!snapshot.structured&&!directSummary&&!resolution.clarify?contextualTurn(question,documentContext,chosenHistory.turns,effectiveScope,reference):undefined;
    const selected=snapshot.docs.filter(d=>effectiveScope===null||effectiveScope.includes(d.id));
    if(!resolution.clarify&&(route.kind==='content'||route.kind==='discovery')&&selected.some(d=>d.active_version_id&&!['ready','partial'].includes(d.status)))
        throw conflict('A document in this conversation is being updated or needs attention. Wait for it to finish, or start a chat with other documents.');
    const start={...snapshot,selected,effectiveScope,clarify:resolution.clarify,turn,
        provenance:route.kind==='provenance'?provenanceAnswer(attributedReply(snapshot.replies,plan?.turn),documentContext):undefined,
        ready:selected.filter(d=>['ready','partial'].includes(d.status)).length,
        partialCount:selected.filter(d=>d.status==='partial'||(['ready','partial'].includes(d.status)&&d.embedding_model!==activeModels.embedding)).length,
        hasVectors:selected.some(d=>d.has_vectors),
        unavailableCount:selected.filter(d=>!['ready','partial'].includes(d.status)).length};
    trace('ask.route',{conversationId:id,kind:route.kind,field:route.kind==='metadata'?route.field:undefined,semantic:!!plan,evidenceFirst:directContent,structuredRate:!!snapshot.structured,literalDocumentSearch:!!snapshot.documentSearch,documentSummary:!!directSummary,topicContinuation:!!priorTopic,reference:plan?.reference,referenceTurn:plan?.turn});
    trace('ask.scope',{conversationId:id,revision:start.revision,selectedDocumentIds:start.scope,effectiveDocumentIds:start.effectiveScope,clarificationRequired:start.clarify,ready:start.ready,partialCount:start.partialCount,unavailableCount:start.unavailableCount,historyCount:start.history.length});
    let answer: Answer = abstain();
    let dependencies: string[] = [];
    let keys:CacheKeys|null=null;
    let cacheHit:false|'exact'|'semantic'=false;
    let semanticAllowed=false;
    let embeddingWrite:{key:string;vector:number[]}|undefined;
    if(override)answer=guardedGuidance();
    else if (isGreeting(question)) answer = greeting();
    else if (route.kind === 'guidance') answer = plan?conversationReply(plan,start.replies):guidanceFor(question);
    else if (route.kind === 'provenance') {
        answer = start.provenance ?? provenanceAnswer(undefined, []);
        dependencies = [...new Set(answer.citations.map(c => c.versionId))];
        trace('provenance.completed', { status:answer.status, citations:answer.citations.length, dependencies:dependencies.length });
    }
    // Metadata is read and saved atomically below. No embedding or LLM is needed.
    else if (route.kind === 'metadata' || route.kind==='library_query') { /* handled in commit */ }
    else if(start.structured){
        answer=start.structured.answer;dependencies=[start.structured.versionId];
        trace('answer.structured_rate',{claims:answer.claims.length,citations:answer.citations.length});
    }
    else if (start.clarify) answer = clarifyDocument();
    else if(start.documentSearch){
        answer=start.documentSearch;
        dependencies=[...new Set(answer.citations.map(c=>c.versionId))];
        trace('discovery.literal_completed',{matched:answer.claims.length,citations:answer.citations.length});
    }
    else if (!start.ready) answer = abstain('There are no searchable documents in this conversation yet. Upload a PDF and wait until processing completes.');
    else {
        // The table executor is a first-class content operation. The provider
        // selects source groups, never values. Re-read every row under the same
        // revision/scope fence; no transaction spans model inference.
        let structuredTable:Answer|undefined;
        if(route.kind==='content'&&!directSummary&&!priorTopic&&enumerationRequest(question)){
            const catalog=await forUser(userId,async(tx,ws)=>{
                if(await lockWorkspace(tx,ws)!==start.revision)throw conflict('Your documents changed. Please ask again.');
                await conversation(tx,id);
                return readTableCatalog(tx,ws,start.effectiveScope);
            });
            trace('table.catalog',{complete:catalog.complete,groups:catalog.tables.length});
            if(catalog.complete&&catalog.tables.length){
                const selected=await selectTableDescriptors(question,catalog.tables);
                if(selected.length){
                    const count=selected.reduce((n,t)=>n+t.rowCount,0);
                    if(count>tablePolicy.maxRows){
                        structuredTable={status:'guidance',claims:[],citations:[],explanation:'The matching extracted tables contain '+count+' rows. This answer can display up to '+tablePolicy.maxRows+' rows; narrow the request by document, page or section.'};
                    }else{
                        const rows=await forUser(userId,async(tx,ws)=>{
                            if(await lockWorkspace(tx,ws)!==start.revision)throw conflict('Your documents changed. Please ask again.');
                            await conversation(tx,id);
                            return readTableRows(tx,ws,start.effectiveScope,selected);
                        });
                        const incomplete=start.selected.filter(d=>selected.some(t=>t.documentId===d.id)&&extractionWarnings(d.warnings).length).map(d=>d.name);
                        structuredTable=tableAnswer(selected,rows,true,incomplete);
                    }
                    if(structuredTable){
                        dependencies=[...new Set(start.selected.filter(d=>d.active_version_id&&['ready','partial'].includes(d.status)).map(d=>d.active_version_id!))];
                        trace('table.completed',{tables:selected.length,rows:count,claims:structuredTable.claims.length,status:structuredTable.status});
                    }else trace('table.row_contract_incomplete',{tables:selected.length,expectedRows:count});
                }
            }
        }
        if(structuredTable)answer=structuredTable;
        else {
        // Conversation context is deterministic and version-scoped; the question
        // cannot be silently replaced by a failed LLM rewrite.
        const context = contextualQuestion(question,start.turn);
        const query = route.kind === 'discovery' ? route.topic : priorTopic??plannedQuery(question,context.query,plan);
        const prompt=priorTopic?`Current user request: ${question}\nTopic requested in the previous user message (not a verified document or fact): ${priorTopic}\nExplain relevant information from current PDF passages. If the user requests a singular document summary but the previous search did not identify one verified file, state the supported information without claiming that a specific file was previously established. Interpret minor spelling mistakes; do not summarize unrelated documents.`:independentLibraryOverview(question)?context.prompt+'\nSummarize each represented searchable document separately. Provide at least one independently cited factual claim per represented document, then additional key details when supported. Do not omit a document merely because another has more passages. Never invent unseen sections.':directSummary?context.prompt+'\nServer resolved the subject to the selected PDF. Summarize its purpose, main sections, key rules, and important exceptions using current evidence across its pages, not the prior chat.':plannedPrompt(context.prompt,plan);
        const plannedMode=priorTopic?(start.ready===1?'page':'document'):directSummary?'page':independentLibraryOverview(question)?(start.ready===1?'page':'document'):plannedCoverage(plan,start.ready);
        trace('search.query', { rewritten: query !== question, original: traceContent(question), resolved: traceContent(query) });
        keys=route.kind==='content'?answerKeys(question,start.revision,start.scope,start.effectiveScope,start.selected,{...activeModels,generation:activeGenerationIdentity},!!priorTopic||!!directSummary||!!start.turn||(reference!==undefined&&reference!=='independent'),plan?JSON.stringify([plan.mode,query]):''):null;
        const vectorKey=queryEmbeddingKey(query,start.revision,start.effectiveScope,activeModels.embedding);
        const cached=await forUser(userId,async(tx,ws)=>{
            if(await lockWorkspace(tx,ws)!==start.revision)throw conflict('Your documents changed. Please ask again.');
            await conversation(tx,id);
            await tx.query('SAVEPOINT cache_read');
            try{
                const answer=keys?await readCachedAnswer(tx,ws,start.revision,keys):null;
                const vector=answer?null:await readQueryEmbedding(tx,ws,id,start.revision,vectorKey,activeModels.embedding,activeModels.dimensions);
                await tx.query('RELEASE SAVEPOINT cache_read');
                return {answer,vector};
            }catch{
                await tx.query('ROLLBACK TO SAVEPOINT cache_read');
                await tx.query('RELEASE SAVEPOINT cache_read');
                trace('rag.cache_read_failed');
                return {answer:null,vector:null};
            }
        });
        if(cached.answer){
            answer=cached.answer.answer;
            dependencies=cached.answer.dependencies;
            cacheHit=cached.answer.hit;
            trace('rag.cache_hit',{kind:cacheHit,dependencies:dependencies.length});
        }else{
            trace('rag.cache_miss',{eligible:!!keys,embeddingHit:!!cached.vector});
            checkDeadline();
            let embedding:number[]|null=start.hasVectors?cached.vector:null;
            if(!embedding&&start.hasVectors){
                try{embedding=(await traced('search.embedding',{model:activeModels.embedding,dimensions:activeModels.dimensions},()=>embedTexts([query])))[0]??null;if(!embedding)throw new AppError(503,'AI_INVALID_RESPONSE','The embedding provider returned no vector.');}
                catch(error){if(!embeddingUnavailable(error))throw error;trace('search.text_only',{reason:error instanceof AppError?error.code:'UNKNOWN'});}
                if(embedding)embeddingWrite={key:vectorKey,vector:embedding};
            }
            if(!start.hasVectors)trace('search.no_compatible_vectors');
            // Do not reuse a degraded answer after vector retrieval recovers.
            if(!embedding)keys=null;
            const retrieved=await forUser(userId,async(tx,ws)=>{
                if(await lockWorkspace(tx,ws)!==start.revision)throw conflict('Your documents changed. Please ask again.');
                await conversation(tx,id);
                return route.kind==='discovery'?retrieveDiscovery(tx,ws,start.effectiveScope,query,embedding):retrieve(tx,ws,start.effectiveScope,query,embedding,question,start.ready,context.pinnedChunkIds,plannedMode);
            });
            const broad=route.kind==='discovery'||!!plannedMode||!!coverageMode(question,start.ready);
            const evidence=boundEvidence(retrieved,groqBackupEnabled?(broad?aiPolicy.groqEvidenceTokens:Math.min(1900,aiPolicy.groqEvidenceTokens)):aiPolicy.evidenceTokens);
            dependencies=[...new Set(retrieved.map(e=>e.versionId))];
            trace('rag.evidence_budget',{retrieved:retrieved.length,retained:evidence.length,retainedCharacters:evidence.reduce((n,e)=>n+e.content.length,0),retainedDocuments:new Set(evidence.map(e=>e.documentId)).size});
            checkDeadline();
            if(route.kind==='discovery')answer=await discover(route.topic,citationWindows(screenEvidence(evidence).evidence),start.ready,{propose:selectDocumentEvidence,confirm:confirmDocumentEvidence,verify:verifyClaims});
            else{
                const result=await answerFromEvidence(prompt,evidence,{draft:draftAnswer,verify:verifyClaims,review:reviewClaims},{mode:priorTopic||directSummary?'overview':plan?.mode,originalQuestion:question,previous:start.turn,resolved:directContent||!!start.turn||start.effectiveScope?.length===1,singleSource:start.ready===1&&start.partialCount===0&&start.unavailableCount===0,requiredDocumentIds:(plan?.mode==='comparison'||/\b(?:compare|comparison|versus|vs\.?|differences? between)\b/i.test(question))&&start.effectiveScope&&start.effectiveScope.length>1?start.effectiveScope:undefined});
                answer=result.answer;
                if(result.stage==='verified_partial')keys=null;
                // Semantic intent reuse requires independently proven unit price
                // and one unambiguous source. Other questions use exact cache only.
                const screened=keys?.semantic?screenEvidence(evidence):null;
                semanticAllowed=!!screened&&screened.flagged===0&&start.ready===1&&start.partialCount===0&&start.unavailableCount===0&&verifiedUnitPrice(question,answer,screened.evidence);
                if((directSummary||independentLibraryOverview(question)||libraryWideQuestion(question)&&(coverageMode(question,start.ready)||plannedMode))&&answer.claims.length){
                    const covered=new Set(evidence.map(e=>e.documentId)).size;
                    const cited=new Set(answer.citations.map(c=>c.documentId)).size;
                    const pages=new Set(evidence.map(e=>e.documentId+':'+e.pageNumber)).size;
                    const totalPages=start.selected.filter(d=>['ready','partial'].includes(d.status)).reduce((n,d)=>n+(d.page_count??0),0);
                    const note='Retrieved passages cover '+covered+' of '+start.ready+' searchable documents'+(totalPages?(' and '+pages+' of '+totalPages+' recorded pages'):'')+'; verified claims cite '+cited+' document'+(cited===1?'':'s')+'.';
                    answer={...answer,explanation:[answer.explanation,note,cited<start.ready?'Some requested documents are not represented in the verified answer.':''].filter(Boolean).join(' ')};
                    if(cited<start.ready)keys=null;
                }
                trace('rag_answer',{retrievedChunks:evidence.length,retrievedVersions:dependencies.length,partialCoverage:start.partialCount+start.unavailableCount>0,stage:result.stage,attempts:result.attempts,draftClaims:result.draftClaims,verifiedClaims:answer.claims.length});
            }
            const notices=answerCoverageNotes({vectorUsed:!!embedding,activeModel:activeModels.embedding,documents:start.selected,citedIds:answer.citations.map(c=>c.documentId),broad:route.kind==='discovery'||libraryWideQuestion(question),answered:answer.claims.length>0});
            if(notices.length)answer={...answer,explanation:[answer.explanation,...notices].filter(Boolean).join(' ')};
        }
        }
    }
    checkDeadline();
    reportProgress('saving');
    const committed = await forUser(userId, async (tx, ws) => {
        const revision = await lockWorkspace(tx, ws);
        checkDeadline();
        if (revision !== start.revision)
            throw conflict('Your documents changed while answering. Please ask again.');
        await conversation(tx, id);
        const existing = await prior(tx, id, requestId, question);
        if (existing)
            return existing;
        if (route.kind === 'metadata' || route.kind==='library_query') {
            const field=route.kind==='metadata'?route.field:'library_query';
            // Accepted-version records include non-searchable files. Resolve
            // catalog references against those records, not the active RAG index.
            const rows=await traced('metadata.read',{field},()=>libraryRecords(tx,ws,start.scope));
            const referenceOptions={allowUnavailable:true,strict:chosenHistory.explicit};
            const target=route.kind==='metadata'&&!['count','list','inventory','updates'].includes(route.field)?resolveDocument(question,rows,chosenHistory.turns,start.scope,reference,referenceOptions):undefined;
            if(route.kind==='metadata'){
                answer=metadataAnswer(route.field,rows,target?.id);
                if(['list','inventory'].includes(route.field)&&rows.length)answer={...answer,contextRole:'discovery',subjectSources:rows.map(r=>({documentId:r.id,versionId:r.versionId!,documentName:r.name}))};
            }else{
                const selection=contentScope(question,rows,chosenHistory.turns,start.scope,reference,referenceOptions);
                const selectedRows=rows.filter(r=>selection.scope===null||selection.scope.includes(r.id));
                answer=selection.clarify?clarifyDocument():queryLibraryBatch([route.query,...(route.additionalQueries??[])],selectedRows);
            }
            // Metadata is a point-in-time record. Unlike PDF citations, it can describe a failed upload.
            // Every returned record is tied to a current, accepted version, so existing deletion and
            // replacement invalidation also removes metadata answers which name that document.
            dependencies = [...new Set((answer.metadataSources ?? []).map(source => source.versionId))];
            trace('metadata.completed', { field, documentCount: rows.length, targetDocumentId: target?.id, dependencies: dependencies.length, status: answer.status });
        } else {
            const { rowCount } = await tx.query(`SELECT v.id FROM docground.versions v JOIN docground.documents d ON d.workspace_id=v.workspace_id AND d.active_version_id=v.id WHERE v.id=ANY($1::uuid[]) AND v.status IN ('ready','partial') AND d.status IN ('ready','partial')`, [dependencies]);
            if (rowCount !== dependencies.length) throw conflict('Source information is no longer current. Please ask again.');
        }
        if(route.kind==='provenance')answer={...answer,contextRole:'provenance'};
        else if(route.kind==='metadata'&&['count','list','inventory','updates'].includes(route.field))answer={...answer,contextRole:answer.contextRole??'auxiliary'};
        else if(route.kind==='discovery')answer={...answer,contextRole:'discovery'};
        else if(route.kind==='content'||route.kind==='metadata')answer={...answer,contextRole:'subject'};
        const { rows: [m] } = await tx.query<Message>(`INSERT INTO docground.messages(workspace_id,conversation_id,request_id,question,answer,knowledge_revision) VALUES($1,$2,$3,$4,$5,$6) RETURNING ${messageFields}`, [ws, id, requestId, question, JSON.stringify(answer), revision]);
        if (!m)
            throw new Error('Missing inserted message');
        await tx.query(`INSERT INTO docground.message_dependencies(workspace_id,message_id,version_id) SELECT $1,$2,unnest($3::uuid[]) ON CONFLICT DO NOTHING`, [ws, m.id, dependencies]);
        await tx.query(`UPDATE docground.conversations SET title=CASE WHEN title='New conversation' THEN $2 ELSE title END,updated_at=now() WHERE id=$1`, [id, question.slice(0, 72)]);
        if(!cacheHit&&(keys||embeddingWrite)){
            await tx.query('SAVEPOINT optional_cache');
            try{
                if(keys)await writeCachedAnswer(tx,ws,revision,keys,m.id,answer,dependencies,semanticAllowed);
                if(embeddingWrite)await writeQueryEmbedding(tx,ws,id,revision,embeddingWrite.key,activeModels.embedding,embeddingWrite.vector,activeModels.dimensions);
                await tx.query('RELEASE SAVEPOINT optional_cache');
            }catch{
                await tx.query('ROLLBACK TO SAVEPOINT optional_cache');
                await tx.query('RELEASE SAVEPOINT optional_cache');
                trace('rag.cache_write_failed');
            }
        }
        checkDeadline();
        trace('ask.persisted', { messageId: m.id, conversationId: id, clientRequestId: requestId, revision, status: answer.status, claims: answer.claims.length, citations: answer.citations.length, dependencies: dependencies.length });
        return m;
    });
    trace('ask.committed', { messageId: committed.id, conversationId: id, clientRequestId: requestId, status: committed.answer.status, ms: Date.now() - receivedAt });
    return committed;
}
export async function getCitation(userId: string, messageId: string, citationId: string) { return forUser(userId, async (tx) => { const { rows: [m] } = await tx.query<{
    answer: Answer;
}>('SELECT answer FROM docground.messages WHERE id=$1', [messageId]); const citation = m?.answer.citations.find((c: Citation) => c.id === citationId); if (!citation)
    throw notFound(); const { rows: [source] } = await tx.query<{
    content: string;
    source: unknown;
}>(`SELECT c.content,c.source FROM docground.chunks c JOIN docground.versions v ON v.workspace_id=c.workspace_id AND v.id=c.version_id JOIN docground.documents d ON d.workspace_id=v.workspace_id AND d.active_version_id=v.id WHERE c.id=$1 AND d.id=$2 AND v.id=$3 AND d.status IN ('ready','partial') AND v.status IN ('ready','partial')`, [citation.chunkId, citation.documentId, citation.versionId]); if (!source)
    throw notFound(); return { ...citation, ...source }; }); }
