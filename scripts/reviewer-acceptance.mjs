/** Opt-in hosted acceptance using synthetic data and the normal authenticated API.
 * No provider credentials, existing user accounts or private PDFs are used. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
const target=new URL(process.argv[2]??'https://invalid.example');
if(process.argv[3]!=='--run'||target.protocol!=='https:'||!/^[a-z0-9-]+\.onrender\.com$/.test(target.hostname)||target.username||target.password||target.port||target.pathname!=='/'||target.search||target.hash)throw Error('Usage: node scripts/reviewer-acceptance.mjs https://SERVICE.onrender.com --run');
const base=target.origin,owners=[],results=[];
function log(status,name,extra={}){results.push({status,name,...extra});console.log(JSON.stringify({status,name,...extra}));}
async function check(name,fn){try{const result=await fn();log('passed',name,typeof result==='object'&&result!==null?result:{});return result??true;}catch(e){log('failed',name,{reason:e instanceof Error?e.message.slice(0,300):'unknown error'});return null;}}
async function json(response,status){let body;try{body=await response.json();}catch{throw Error('Invalid JSON, HTTP '+response.status);}if(response.status!==status)throw Error('Expected HTTP '+status+', received '+response.status+' '+String(body.code??'').slice(0,60));return body;}
function client(){const cookies=new Map();return async(path,options={})=>{const headers=new Headers(options.headers);headers.set('Origin',base);if(cookies.size)headers.set('Cookie',[...cookies].map(([k,v])=>k+'='+v).join('; '));if(options.body&&!(options.body instanceof FormData))headers.set('Content-Type','application/json');const response=await fetch(base+path,{...options,headers,redirect:'manual',signal:AbortSignal.timeout(145000)});for(const raw of response.headers.getSetCookie()){const pair=raw.split(';')[0],at=pair.indexOf('=');if(at>0){const value=pair.slice(at+1);if(value)cookies.set(pair.slice(0,at),value);else cookies.delete(pair.slice(0,at));}}return response;};}
async function owner(){const o={call:client(),docs:new Set(),chats:new Set()};owners.push(o);const response=await o.call('/api/auth/sign-up/email',{method:'POST',body:JSON.stringify({name:'Synthetic reviewer acceptance',email:'review-check-'+randomUUID()+'@example.com',password:randomUUID()+'-Strong!'})});assert.ok(response.ok,'Signup HTTP '+response.status);assert.deepEqual(await json(await o.call('/api/v1/documents'),200),[]);return o;}
function pdf(rate,kind='manual'){
    const text=(x,y,s)=>'BT /F1 10 Tf 1 0 0 1 '+x+' '+y+' Tm ('+s.replace(/([\\()])/g,'\\$1')+') Tj ET\n';
    const lines=(values,y)=>values.map((s,i)=>text(55,y-22*i,s)).join('');
    const grid=(x,rows,y)=>rows.flatMap((r,i)=>r.map((v,j)=>text(x[j],y-i*31,v))).join('');
    const pages=kind==='other'?[lines(['Quartzline training handbook.','This manual covers staff orientation and equipment cleaning.','The service certificate is valid for 90 days.'],720)]:[
        lines(['Asterflow Equipment Manual','Synthetic reviewer fixture. All rates exclude GST and delivery.'],740)+
        grid([55,160,330,435],[['Part code','Description','Unit','Unit rate (INR)'],['PX-741','Cooling relay','Piece',String(rate)],['PX-742','Control fuse','Piece','320']],660)+
        lines(['Only the shift supervisor may authorize a restart after a temperature alarm.','The supervisor must review the cooling log before authorizing the restart.','Calibration certificates remain valid for 180 days.'],500),
        lines(['Cooling unit measurements','The cooling unit has length 220 cm, width 84 cm and height 156 cm.','The assembled unit weighs 92 kg.'],740)+
        grid([55,245,345,445],[['Load (%)','25%','50%','100%'],['Output (kW)','2.5','5.0','10.0'],['Current (A)','4.0','8.0','16.0']],620)+
        lines(['Reserved parts have already been removed from available stock.','With 40 on hand and 8 reserved, 32 are available.','Issuing 5 reserved pieces leaves 35 on hand, 3 reserved and 32 available.'],450)
    ];
    const objs=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids ['+pages.map((_,i)=>(4+i*2)+' 0 R').join(' ')+'] /Count '+pages.length+' >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
    for(const [i,stream] of pages.entries()){objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> /Contents '+(5+i*2)+' 0 R >>');objs.push('<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'endstream');}
    let body='%PDF-1.4\n',offsets=[0];for(const [i,obj] of objs.entries()){offsets.push(Buffer.byteLength(body));body+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';}const xref=Buffer.byteLength(body);
    body+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';return Buffer.from(body);
}
async function upload(o,rate,kind='manual',replaceId){const form=new FormData();form.set('file',new Blob([pdf(rate,kind)],{type:'application/pdf'}),kind==='other'?'Quartzline_Handbook.pdf':'Asterflow_Equipment_Manual.pdf');const accepted=await json(await o.call(replaceId?'/api/v1/documents/'+replaceId+'/versions':'/api/v1/documents',{method:'POST',headers:{'Idempotency-Key':randomUUID()},body:form}),202);o.docs.add(accepted.documentId);for(let i=0;i<55;i++){const d=await json(await o.call('/api/v1/documents/'+accepted.documentId),200);if(['ready','partial'].includes(d.status)&&d.activeVersionId===accepted.versionId)return {...accepted,state:d};if(d.status==='failed')throw Error('Upload processing failed: '+String(d.errorCode??'unknown'));await sleep(3000);}throw Error('Upload did not become text-searchable within the probe window');}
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
    await check('normal_metadata_with_typo',async()=>{const m=await ask(a,c,'When did I upload asterflwo pdf?');assert.equal(m.answer.status,'metadata');assert.ok(m.answer.metadataSources?.some(s=>s.documentId===manual.documentId&&s.field==='uploaded'&&Number.isFinite(Date.parse(s.value))));});
    await check('page_count_followup',async()=>{const m=await ask(a,c,'How many pages does it have?');assert.equal(m.answer.status,'metadata');assert.ok(m.answer.metadataSources?.some(s=>s.documentId===manual.documentId&&s.value==='2'));});
    if(price)await check('source_citation_and_account_isolation',async()=>{const id=price.answer.citations[0].id,p='/api/v1/messages/'+price.id+'/citations/'+id;const s=await json(await a.call(p),200);assert.equal(s.versionId,manual.versionId);assert.equal((await b.call(p)).status,404);assert.equal((await b.call('/api/v1/documents/'+manual.documentId+'/file')).status,404);});
    await check('general_cited_fact',async()=>{const m=await ask(a,c,'Who authorizes a restart after a temperature alarm?');cited(m,manual.versionId,/shift supervisor/i);});
    await check('technical_measurements',async()=>{const m=await ask(a,c,'Give me the entire cooling unit measurements');cited(m,manual.versionId,/220/);assert.match(claims(m),/84/);assert.match(claims(m),/156/);});
    await check('summary_of_named_file',async()=>{const m=await ask(a,c,'Summarize the Asterflow PDF.');assert.equal(m.answer.status,'answered');assert.ok(m.answer.claims.length>=2&&m.answer.citations.every(s=>s.versionId===manual.versionId));});
    await check('unsupported_fact_abstention',async()=>{const m=await ask(a,c,'What was Asterflow annual revenue in 2025?');assert.equal(m.answer.status,'insufficient_evidence');assert.equal(m.answer.citations.length,0);});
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
