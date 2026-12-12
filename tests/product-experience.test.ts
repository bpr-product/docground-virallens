import {test} from 'node:test';
import assert from 'node:assert/strict';
import {documentHealth,previewVersion} from '../apps/web/lib/document-health.ts';
import {ApiError,type Answer,type DocumentItem} from '../apps/web/lib/api.ts';
import {requestProgressLabel,chatErrorDetails} from '../apps/web/lib/chat-request.ts';
import {catalogSections,copyableAnswer,followUpQuestions} from '../apps/web/lib/answer-details.ts';
import {withRequestProgress,requestProgress,reportProgress,duringProgress,progressFromTrace} from '../packages/core/request-progress.ts';
import {indexWarnings,searchableStatus,semanticWarning} from '../packages/documents/health.ts';
const doc:DocumentItem={id:'d',name:'source.pdf',status:'partial',activeVersionId:'v',pendingVersionId:null,versionId:'v',versionNumber:1,versionStatus:'partial',pageCount:3,byteSize:'2000',warnings:[semanticWarning],errorCode:null,createdAt:'',updatedAt:'',readablePages:3,chunkCount:5,indexedChunks:2,canPreview:true,canRetryIndex:true,jobStatus:'completed'};
test('document health separates missing embeddings, OCR and unreadable pages, and recommends the correct action',()=>{
    assert.equal(documentHealth(doc).issues[0]?.action,'retry-index');
    const queued=documentHealth({...doc,jobStatus:'queued',retryAt:'2026-12-12T15:00:00Z'});assert.equal(queued.indexActive,true);assert.equal(queued.issues[0]?.action,undefined);
    const scanned='Local OCR used on page(s) 1. Verify recognized text against the original.';
    assert.equal(searchableStatus([scanned]),'ready');
    assert.deepEqual(indexWarnings([scanned,semanticWarning],0),[scanned]);
    const ocr=documentHealth({...doc,chunkCount:5,indexedChunks:5,canRetryIndex:false,warnings:[scanned]});assert.equal(ocr.label,'Ready · OCR');
    const limited=documentHealth({...doc,chunkCount:5,indexedChunks:5,readablePages:2,canRetryIndex:false,warnings:['No reliable text extracted on page(s) 3. These pages are not searchable.']});assert.equal(limited.issues[0]?.action,'replace');assert.match(limited.coverage!,/2 of 3/);
    const encrypted={...doc,status:'failed',activeVersionId:null,pendingVersionId:'v',errorCode:'PDF_ENCRYPTED'};assert.equal(documentHealth(encrypted).issues[0]?.action,'upload');assert.equal(previewVersion(encrypted),'v');assert.equal(previewVersion({...encrypted,canPreview:false}),null);
});
test('live progress is scoped to user, request and conversation, and capacity wait restores the real previous stage',async()=>{
    await withRequestProgress('u','c','r',async()=>{
        progressFromTrace('ai.intent_plan.start');assert.equal(requestProgress('u','c','r').stage,'planning');
        assert.equal(requestProgress('other','c','r').stage,null);assert.equal(requestProgress('u','other','r').stage,null);
        await duringProgress('waiting_capacity',async()=>{assert.equal(requestProgress('u','c','r').stage,'waiting_capacity');});
        assert.equal(requestProgress('u','c','r').stage,'planning');reportProgress('saving');
        assert.equal(requestProgress('u','c','r').stage,'saving');
    });assert.equal(requestProgress('u','c','r').stage,null);
    assert.match(requestProgressLabel('answering','waiting_capacity'),/Waiting for AI/);assert.match(requestProgressLabel('answering',null),/Working/);
    assert.equal(chatErrorDetails(new ApiError(422,'AI_INPUT_BUDGET','bad')).retry,false);
});
test('catalog presentation ranges must partition the actual claims; copy retains sources and follow-up prompts are scoped',()=>{
    const a:Answer={status:'metadata',claims:[{text:'Largest file',citationIds:[]},{text:'Most pages',citationIds:[]}],citations:[],explanation:'',catalogSections:[{label:'Size',start:0,end:1},{label:'Pages',start:1,end:2}]};
    assert.equal(catalogSections(a)?.length,2);assert.equal(catalogSections({...a,catalogSections:[{label:'Wrong',start:1,end:2}]}),null);
    const cited:Answer={status:'answered',claims:[{text:'Verified value',citationIds:['cite']}],citations:[{id:'cite',chunkId:'chunk',documentId:'d',versionId:'v',documentName:'source.pdf',pageNumber:2,quote:'Value',claimIndex:0}],explanation:''};
    assert.match(copyableAnswer(cited),/Verified value \[1\]/);assert.match(copyableAnswer(cited),/source\.pdf — page 2/);
    assert.ok(followUpQuestions(cited,'Which value?',[doc]).some(q=>q.includes('source.pdf')));
    assert.ok(!followUpQuestions(cited,'Which value?',[{...doc,activeVersionId:'different'}]).some(q=>q.includes('source.pdf')));
    assert.deepEqual(followUpQuestions({...cited,status:'invalidated'},'Question',[doc]),[]);
});
