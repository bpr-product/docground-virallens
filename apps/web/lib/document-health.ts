import { isReady,processingError,type DocumentItem } from './api.ts';
export type HealthIssue={title:string;detail:string;action?:'retry-index'|'retry'|'replace'|'upload'|'restore';advisory?:boolean};
export const previewVersion=(d:DocumentItem)=>d.canPreview===true?d.versionId:(d.canPreview===undefined&&isReady(d)?d.activeVersionId:null);
const permanent=new Set(['PDF_ENCRYPTED','PDF_UNREADABLE','NO_TEXT','PAGE_LIMIT','PARSER_LIMIT','TOO_MANY_CHUNKS','FILE_SIZE','INCOMPLETE_LAYOUT','LAYOUT_FAILED','INVALID_DOCUMENT']);
const capacity=new Set(['AI_BUSY','AI_BUDGET_EXHAUSTED','AI_CIRCUIT_OPEN','AI_QUOTA_EXHAUSTED','AI_RATE_LIMITED','AI_PROVIDER_LIMIT','AI_PROVIDER_WINDOW']);
export function documentHealth(d:DocumentItem):{label:string;tone:'good'|'warn'|'bad'|'pending';issues:HealthIssue[];indexActive:boolean;coverage:string|null}{
    const issues:HealthIssue[]=[],active=d.jobStatus==='queued'||d.jobStatus==='running';
    const indexActive=isReady(d)&&active;
    const countsKnown=typeof d.chunkCount==='number'&&typeof d.indexedChunks==='number';
    const missingIndex=countsKnown&&d.chunkCount!>d.indexedChunks!;
    const semantic=(d.warnings??[]).some(w=>w.startsWith('Semantic indexing is incomplete.'));
    const repair=!!d.canRetryIndex;
    const readable=typeof d.readablePages==='number'&&d.pageCount!==null&&d.pageCount>0?d.readablePages:null;
    const coverage=readable===null?null:readable+' of '+d.pageCount+' pages contain extracted text';
    if(d.status==='deleting')return {label:'Removing',tone:'pending',issues:[{title:'Removal in progress',detail:'Access has been revoked. Stored files are being cleaned up.'}],indexActive:false,coverage:null};
    if(d.status==='failed'){
        const action=d.errorCode&&permanent.has(d.errorCode)?'upload':'retry';
        issues.push({title:'Search unavailable',detail:processingError(d.errorCode),action});
        if(d.activeVersionId&&d.pendingVersionId)issues.push({title:'Previous version available',detail:'Restore it if you do not need the failed update.',action:'restore'});
        return {label:'Needs attention',tone:'bad',issues,indexActive:false,coverage};
    }
    if(!isReady(d)){
        const state=d.versionStatus??d.status;
        const label=state==='uploading'?'Uploading':state==='extracting'?'Reading PDF':state==='embedding'||state==='indexing'?'Building AI index':state==='queued'?'Queued':'Processing';
        if(state==='queued'&&d.errorCode)issues.push({title:capacity.has(d.errorCode)?'Waiting for AI capacity':'Processing paused',detail:capacity.has(d.errorCode)?'The worker will retry automatically. You do not need to upload this file again.':processingError(d.errorCode)});
        else issues.push({title:label,detail:state==='uploading'?'The original file is not yet confirmed.':state==='extracting'?'Reading text and scanned pages.':state==='embedding'||state==='indexing'?'Creating the searchable index from extracted text.':'Your accepted PDF is waiting for its processing turn.'});
        return {label,tone:'pending',issues,indexActive:false,coverage};
    }
    if(missingIndex||semantic){
        issues.push({title:indexActive?(d.jobStatus==='queued'?'AI indexing queued':'Completing AI index'):'AI index incomplete',detail:indexActive?(d.retryAt?'Text remains searchable. Indexing will retry automatically.':'Text remains searchable while missing index entries are processed.'):'Extracted text is searchable, but semantic matching may miss relevant passages. '+(repair?'Retry AI indexing without uploading again.':'Use a current text-based PDF if the index cannot be repaired.'),...(repair&&!active?{action:'retry-index' as const}:{}),});
        if(countsKnown)issues.push({title:'Index coverage',detail:d.indexedChunks+' of '+d.chunkCount+' extracted text sections indexed.',advisory:true});
        if(d.retryAt&&indexActive&&Number.isFinite(Date.parse(d.retryAt)))issues.push({title:'Next retry',detail:'Eligible after '+new Date(d.retryAt).toLocaleString()+'. Actual start depends on available AI capacity.',advisory:true});
        if(d.errorCode&&!indexActive)issues.push({title:'Last indexing attempt',detail:processingError(d.errorCode)});
    }
    for(const warning of d.warnings??[]){
        if(warning.startsWith('Semantic indexing is incomplete.'))continue;
        const ocr=warning.startsWith('Local OCR used on page(s)');
        if(ocr){issues.push({title:'Scanned text recognized',detail:warning,advisory:true});continue;}
        issues.push({title:warning.includes('not searchable')?'Unreadable pages':'Extraction may be incomplete',detail:warning+' Use a clearer or text-based PDF to improve coverage.',action:'replace'});
    }
    if(readable!==null&&readable<d.pageCount!&&!issues.some(i=>i.title==='Unreadable pages'))issues.push({title:'Not all pages contain searchable text',detail:coverage+'. Blank or image-only pages may be omitted. Check the original PDF.',action:'replace'});
    if(d.status==='partial'&&!issues.length)issues.push({title:'Limited search coverage',detail:'The exact cause was not recorded. Check the original and replace with a clearer PDF if needed.',action:'replace'});
    const limited=issues.some(i=>!i.advisory);
    return {label:indexActive?'Indexing · searchable':limited?(missingIndex||semantic?'AI index incomplete':'Limited search'):issues.length?'Ready · OCR':'Ready',tone:limited?'warn':'good',issues,indexActive,coverage};
}
