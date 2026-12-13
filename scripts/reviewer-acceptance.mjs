/** Opt-in hosted acceptance using synthetic data and the normal authenticated API.
 * No provider credentials, existing user accounts or private PDFs are used. */
import assert from 'node:assert/strict';
import {reviewerPdf as pdf} from './reviewer-fixture.mjs';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
const target=new URL(process.argv[2]??'https://invalid.example');
if(process.argv[3]!=='--run'||target.protocol!=='https:'||!/^[a-z0-9-]+\.onrender\.com$/.test(target.hostname)||target.username||target.password||target.port||target.pathname!=='/'||target.search||target.hash)throw Error('Usage: node scripts/reviewer-acceptance.mjs https://SERVICE.onrender.com --run');
const base=target.origin,owners=[],results=[];
function log(status,name,extra={}){results.push({status,name,...extra});console.log(JSON.stringify({status,name,...extra}));}
async function check(name,fn){try{const result=await fn();log('passed',name);return result??true;}catch(e){log('failed',name,{reason:e instanceof Error?e.message.slice(0,300):'unknown error'});return null;}}
async function json(response,status){let body;try{body=await response.json();}catch{throw Error('Invalid JSON, HTTP '+response.status);}if(response.status!==status)throw Error('Expected HTTP '+status+', received '+response.status+' '+String(body.code??'').slice(0,60));return body;}
function client(){const cookies=new Map();return async(path,options={})=>{const headers=new Headers(options.headers);headers.set('Origin',base);if(cookies.size)headers.set('Cookie',[...cookies].map(([k,v])=>k+'='+v).join('; '));if(options.body&&!(options.body instanceof FormData))headers.set('Content-Type','application/json');const response=await fetch(base+path,{...options,headers,redirect:'manual',signal:AbortSignal.timeout(145000)});for(const raw of response.headers.getSetCookie()){const pair=raw.split(';')[0],at=pair.indexOf('=');if(at>0){const value=pair.slice(at+1);if(value)cookies.set(pair.slice(0,at),value);else cookies.delete(pair.slice(0,at));}}return response;};}
async function owner(){const o={call:client(),docs:new Set(),chats:new Set()};owners.push(o);const response=await o.call('/api/auth/sign-up/email',{method:'POST',body:JSON.stringify({name:'Synthetic reviewer acceptance',email:'review-check-'+randomUUID()+'@example.com',password:randomUUID()+'-Strong!'})});assert.ok(response.ok,'Signup HTTP '+response.status);assert.deepEqual(await json(await o.call('/api/v1/documents'),200),[]);return o;}
async function upload(o,rate,kind='manual',replaceId){const form=new FormData();form.set('file',new Blob([pdf(rate,kind)],{type:'application/pdf'}),kind==='other'?'Quartzline_Handbook.pdf':kind==='registry'?'Larkspur_Field_Registry.pdf':'Asterflow_Equipment_Manual.pdf');const accepted=await json(await o.call(replaceId?'/api/v1/documents/'+replaceId+'/versions':'/api/v1/documents',{method:'POST',headers:{'Idempotency-Key':randomUUID()},body:form}),202);o.docs.add(accepted.documentId);for(let i=0;i<55;i++){const d=await json(await o.call('/api/v1/documents/'+accepted.documentId),200);if(['ready','partial'].includes(d.status)&&d.activeVersionId===accepted.versionId)return {...accepted,state:d};if(d.status==='failed')throw Error('Upload processing failed: '+String(d.errorCode??'unknown'));await sleep(3000);}throw Error('Upload did not become text-searchable within the probe window');}
async function chat(o,ids=null){const result=await json(await o.call('/api/v1/conversations',{method:'POST',body:JSON.stringify({documentIds:ids})}),201);o.chats.add(result.id);return result.id;}
async function ask(o,c,q){const start=Date.now(),requestId=randomUUID();const result=await json(await o.call('/api/v1/conversations/'+c+'/messages',{method:'POST',body:JSON.stringify({question:q,requestId})}),200);console.log(JSON.stringify({event:'reviewer_probe',requestId,ms:Date.now()-start,status:result.answer?.status,claims:result.answer?.claims?.length}));return result;}
const claims=m=>(m?.answer?.claims??[]).map(x=>x.text).join(' ');
function cited(m,version,pattern){assert.equal(m?.answer?.status,'answered');assert.match(claims(m).replaceAll(',',''),pattern);assert.ok(m.answer.citations.length&&m.answer.citations.every(c=>c.versionId===version),'Source version mismatch');}
try{
    const readiness=await check('service_readiness',async()=>{for(let i=0;i<18;i++){try{const r=await fetch(base+'/api/health/ready',{signal:AbortSignal.timeout(15000)});if(r.ok&&(await r.json()).status==='ok')return true;}catch{}await sleep(4000);}throw Error('Service readiness unavailable');});
    if(!readiness)throw Error('Readiness gate failed');
    const a=await check('fresh_reviewer_account',owner),b=await check('separate_account',owner);
    if(!a||!b)throw Error('Account setup failed');
    const manual=await check('native_pdf_upload',()=>upload(a,1760));
    const other=await check('second_pdf_upload',()=>upload(a,0,'other'));
    if(!manual||!other)throw Error('Upload setup failed');
    await check('all_readable_pages',()=>{assert.equal(manual.state.pageCount,2);assert.equal(manual.state.readablePages,2);assert.ok(manual.state.chunkCount>0);return {pages:2,chunks:manual.state.chunkCount};});
    await check('complete_semantic_index',()=>{for(const d of [manual.state,other.state])assert.ok(d.chunkCount>0&&d.indexedChunks===d.chunkCount,'Semantic index incomplete: '+d.indexedChunks+'/'+d.chunkCount);return {indexed:manual.state.indexedChunks+other.state.indexedChunks};});
    const c=await chat(a);
    const price=await check('multi_document_exact_rate',async()=>{const m=await ask(a,c,'What is the unit rate of px-741?');cited(m,manual.versionId,/1760 INR per piece/i);return m;});
    if(price)await check('contextual_quantity',async()=>{const m=await ask(a,c,'How much would 5 pieces of that product cost?');cited(m,manual.versionId,/8800 INR/i);});
    await check('normal_metadata_with_typo',async()=>{const m=await ask(a,c,'When did I upload asterflwo pdf?');assert.equal(m.answer.status,'metadata');assert.ok(m.answer.metadataSources?.some(s=>s.documentId===manual.documentId&&/upload accepted/i.test(s.field)&&Number.isFinite(Date.parse(s.value))));});
    await check('page_count_followup',async()=>{const m=await ask(a,c,'How many pages does it have?');assert.equal(m.answer.status,'metadata');assert.ok(m.answer.metadataSources?.some(s=>s.documentId===manual.documentId&&s.value==='2'));});
    if(price)await check('source_citation_and_account_isolation',async()=>{const id=price.answer.citations[0].id,p='/api/v1/messages/'+price.id+'/citations/'+id;const s=await json(await a.call(p),200);assert.equal(s.versionId,manual.versionId);assert.equal((await b.call(p)).status,404);assert.equal((await b.call('/api/v1/documents/'+manual.documentId+'/file')).status,404);});
    await check('topic_discovery',async()=>{const m=await ask(a,c,'Do we have any documents realted to cooling unit measurements?');cited(m,manual.versionId,/Asterflow_Equipment_Manual\.pdf/i);});
    await check('semantic_topic_discovery',async()=>{const m=await ask(a,c,'Do we have any documents related to physical dimensons?');cited(m,manual.versionId,/Asterflow_Equipment_Manual\.pdf/i);});
    await check('topic_information_followup',async()=>{const m=await ask(a,c,'Okay give the information that you have about the documentation');cited(m,manual.versionId,/220/);assert.match(claims(m),/84/);});
    await check('collective_library_inventory',async()=>{const m=await ask(a,c,'What are the documents we have?');assert.equal(m.answer.status,'metadata');assert.ok(m.answer.metadataSources?.some(s=>s.documentId===manual.documentId));assert.ok(m.answer.metadataSources?.some(s=>s.documentId===other.documentId));});
    await check('general_cited_fact',async()=>{const m=await ask(a,c,'Who authorizes a restart after a temperature alarm?');cited(m,manual.versionId,/shift supervisor/i);});
    await check('technical_measurements',async()=>{const m=await ask(a,c,'Give me the entire cooling unit measurements');cited(m,manual.versionId,/220/);assert.match(claims(m),/84/);assert.match(claims(m),/156/);});
    await check('summary_of_named_file',async()=>{const m=await ask(a,c,'Summarize the Asterflow PDF.');assert.equal(m.answer.status,'answered');assert.ok(m.answer.claims.length>=2&&m.answer.citations.every(s=>s.versionId===manual.versionId));});
    await check('library_overview',async()=>{const m=await ask(a,c,'Summarize the key points across my documents.');assert.equal(m.answer.status,'answered');assert.ok(m.answer.citations.some(s=>s.versionId===manual.versionId));assert.ok(m.answer.citations.some(s=>s.versionId===other.versionId),'No evidence from second document');});
    await check('unsupported_fact_abstention',async()=>{const m=await ask(a,c,'What was Asterflow annual revenue in 2025?');assert.equal(m.answer.status,'insufficient_evidence');assert.equal(m.answer.citations.length,0);});
    // Held-out document type, on the independent account. Verify all seven
    // actual rows and no access-policy rows, with exact citation coverage.
    const registry=await check('held_out_registry_upload',()=>upload(b,0,'registry'));
    if(registry){
        const rc=await chat(b);
        for(const [label,q] of [['complete_table_rows','List all stations in the Larkspur'],['table_paraphrase','What are the stations are there in the Larkspur?'],['table_explicit_pdf','Give me all the stations from the Larkspur PDF']]){
            await check(label,async()=>{
                const m=await ask(b,rc,q);assert.equal(m.answer.status,'answered');
                const text=claims(m);
                for(let i=1;i<=7;i++){assert.match(text,new RegExp('ST-'+i+'\\b'));assert.match(text,new RegExp('\\b'+(40+(i-1)*3)+'\\b'));}
                assert.equal(new Set(m.answer.citations.map(s=>s.chunkId)).size,7);
                assert.ok(m.answer.citations.every(s=>s.versionId===registry.versionId&&s.pageNumber===1));
                assert.ok(!/Visitor|Researcher|Lead scientist/.test(text));
            });
        }
        await check('held_out_semantic_discovery',async()=>{const m=await ask(b,rc,'Do we have any documents realted to geographic measurments?');cited(m,registry.versionId,/Larkspur_Field_Registry\.pdf/i);});
        await check('held_out_document_summary',async()=>{const m=await ask(b,rc,'Give me summary of that document');assert.equal(m.answer.status,'answered');assert.ok(m.answer.citations.every(s=>s.versionId===registry.versionId));});
        await check('held_out_unrelated_topic',async()=>{const m=await ask(b,rc,'Do we have any documents related to orbital spacecraft propulsion?');assert.equal(m.answer.status,'insufficient_evidence');assert.equal(m.answer.citations.length,0);});
    }
    const replacement=await check('replace_document',()=>upload(a,1880,'manual',manual.documentId));
    if(replacement){await check('replacement_current_version',async()=>{const m=await ask(a,c,'What is the unit rate of PX-741?');cited(m,replacement.versionId,/1880 INR per piece/i);if(price){const old='/api/v1/messages/'+price.id+'/citations/'+price.answer.citations[0].id;assert.equal((await a.call(old)).status,404);}});}
    await check('delete_revokes_source',async()=>{const r=await a.call('/api/v1/documents/'+manual.documentId,{method:'DELETE'});assert.ok([202,404].includes(r.status));assert.equal((await a.call('/api/v1/documents/'+manual.documentId+'/file')).status,404);});
}catch(e){log('failed','acceptance_setup',{reason:e instanceof Error?e.message.slice(0,300):'unknown'});}
finally{
    for(const o of owners){for(const id of o.chats){try{await o.call('/api/v1/conversations/'+id,{method:'DELETE'});}catch{}}
        for(const id of o.docs){try{const r=await o.call('/api/v1/documents/'+id,{method:'DELETE'});if(![202,404].includes(r.status))log('failed','cleanup',{reason:'HTTP '+r.status});}catch{log('failed','cleanup',{reason:'Connection failure'});}}
    }
}
const failed=results.filter(r=>r.status==='failed');console.log(JSON.stringify({event:'acceptance_summary',passed:results.length-failed.length,failed:failed.length,failedChecks:failed.map(r=>r.name)}));if(failed.length)process.exitCode=1;
