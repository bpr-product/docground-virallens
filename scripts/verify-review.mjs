// Explicit hosted smoke test. Uses only a synthetic PDF and newly-created test accounts.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
const origin = new URL(process.argv[2] ?? 'https://invalid.example');
if(origin.protocol!=='https:' || !/^[a-z0-9-]+\.onrender\.com$/.test(origin.hostname) || origin.username || origin.password || origin.port || origin.pathname!=='/' || origin.search || origin.hash) throw new Error('Pass the actual https://...onrender.com origin');
const base = origin.origin;
let stage='wait for Render readiness';
function client(){const cookies=new Map();return async(path,options={})=>{
    const headers=new Headers(options.headers);headers.set('Origin',base);if(cookies.size)headers.set('Cookie',[...cookies].map(([k,v])=>`${k}=${v}`).join('; '));
    if(options.body && !(options.body instanceof FormData))headers.set('Content-Type','application/json');
    const res=await fetch(base+path,{...options,headers,redirect:'manual',signal:AbortSignal.timeout(180000)});
    for(const raw of res.headers.getSetCookie()){const first=raw.split(';')[0];const at=first.indexOf('=');if(at>0){const value=first.slice(at+1);if(value)cookies.set(first.slice(0,at),value);else cookies.delete(first.slice(0,at));}}
    return res;
}}
const a=client(),b=client();let id,chat;
function status(r,expected){assert.equal(r.status,expected,`Unexpected HTTP ${r.status} (expected ${expected})`)}
function pass(check){console.log(JSON.stringify({check,status:'passed'}))}
try{
    let ready=false;
    for(let i=0;i<24;i++){
        try{const r=await fetch(base+'/api/health/ready',{signal:AbortSignal.timeout(15000),redirect:'manual'});if(r.ok&&(await r.json()).status==='ok'){ready=true;break;}}catch{}
        await sleep(5000);
    }
    assert.ok(ready,'Render health endpoint not ready');
    const home=await fetch(base,{signal:AbortSignal.timeout(30000),redirect:'manual'});assert.equal(home.status,200);assert.match(home.headers.get('content-type')??'',/text\/html/);await home.body?.cancel();pass('public_health_and_static_ui');
    stage='two synthetic accounts and empty libraries';
    status(await client()('/api/v1/documents'),401);
    for(const c of [a,b]){
        const r=await c('/api/auth/sign-up/email',{method:'POST',body:JSON.stringify({name:'Reviewer smoke test',email:`docground-smoke-${randomUUID()}@example.com`,password:randomUUID()+'-Strong!'})});assert.ok(r.ok,'Synthetic signup failed');
        const docs=await c('/api/v1/documents');status(docs,200);const library=await docs.json();assert.ok(Array.isArray(library)&&library.length===0,'New workspace is not empty');
    }pass('signup_and_empty_workspaces');
    stage='upload and ingest small synthetic PDF';
    const file=await readFile(new URL('../tests/fixtures/policy-v1.pdf',import.meta.url));const form=new FormData();form.set('file',new Blob([file],{type:'application/pdf'}),'policy-v1.pdf');
    const upload=await a('/api/v1/documents',{method:'POST',headers:{'Idempotency-Key':randomUUID()},body:form});status(upload,202);const data=await upload.json();id=data.documentId;assert.match(id,/^[0-9a-f-]{36}$/i);
    let indexed=false;
    for(let i=0;i<90;i++){
        const r=await a(`/api/v1/documents/${id}`);status(r,200);const d=await r.json();
        if(['ready','partial'].includes(d.status)){indexed=true;break;}if(d.status==='failed')throw new Error('Synthetic PDF ingestion failed');await sleep(4000);
    }
    assert.ok(indexed,'Synthetic PDF did not finish processing');pass('hosted_ingestion');
    stage='private PDF and workspace boundary';
    status(await b(`/api/v1/documents/${id}`),404);status(await b(`/api/v1/documents/${id}/file`),404);
    const pdf=await a(`/api/v1/documents/${id}/file`);status(pdf,200);assert.ok(Buffer.from(await pdf.arrayBuffer()).equals(file),'Original PDF bytes differ');pass('tenant_file_isolation_and_original');
    stage='known-answer RAG and citation';
    const c=await a('/api/v1/conversations',{method:'POST',body:JSON.stringify({documentIds:[id]})});status(c,201);chat=(await c.json()).id;
    const r=await a(`/api/v1/conversations/${chat}/messages`,{method:'POST',body:JSON.stringify({question:'How many days of paid annual leave do full-time employees receive?',requestId:randomUUID()})});status(r,200);const message=await r.json();assert.equal(message.answer.status,'answered');assert.ok(/\b20\b/.test(message.answer.claims.map(x=>x.text).join(' ')),'Known answer differs from fixture');const cite=message.answer.citations[0];assert.ok(cite);assert.equal(cite.pageNumber,1);assert.equal(cite.documentId,id);status(await a(`/api/v1/messages/${message.id}/citations/${cite.id}`),200);status(await b(`/api/v1/messages/${message.id}/citations/${cite.id}`),404);pass('known_answer_and_citation_isolation');
    stage='remove only synthetic fixture';
    status(await a(`/api/v1/documents/${id}`,{method:'DELETE'}),202);status(await a(`/api/v1/documents/${id}/file`),404);
    let gone=false;for(let i=0;i<45;i++){if((await a(`/api/v1/documents/${id}`)).status===404){gone=true;break;}await sleep(4000);}
    assert.ok(gone,'Synthetic purge not completed');id=undefined;
    status(await a(`/api/v1/conversations/${chat}`,{method:'DELETE'}),204);chat=undefined;
    pass('synthetic_fixture_cleanup');console.log('Hosted smoke checks complete. Test accounts may remain; do not claim full security/lifecycle acceptance or memory stress testing.');
}catch(error){console.error(JSON.stringify({status:'failed',stage,detail:error.message}));process.exitCode=1;}
finally{if(id)await a(`/api/v1/documents/${id}`,{method:'DELETE'}).catch(()=>{});if(chat)await a(`/api/v1/conversations/${chat}`,{method:'DELETE'}).catch(()=>{});}
