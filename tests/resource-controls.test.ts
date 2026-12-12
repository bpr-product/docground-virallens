import {test} from 'node:test';
import assert from 'node:assert/strict';
import {aiPolicy,estimateTokens,generationEstimate,embeddingEstimate,chargeMilli,readProviderUsage,budgetLimits,runInWork,currentWork,takeCall,callSignal,nextCircuit,checkDeadline,isWorkerAdmissionError} from '../packages/core/ai-budget.ts';
import {AppError} from '../packages/core/errors.ts';
const code=(expected:string)=>(e:unknown)=>e instanceof AppError&&e.code===expected;
const wait=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
test('token estimate includes UTF-8, full request schema and output bounds',()=>{
    assert.ok(estimateTokens('東京'.repeat(100))>estimateTokens('ab'.repeat(100)));
    assert.ok(generationEstimate('sys','question',{type:'object'},100).input>estimateTokens('question'));
    assert.throws(()=>generationEstimate('sys','a'.repeat(50000),{},100),code('AI_INPUT_BUDGET'));
    assert.throws(()=>generationEstimate('sys','question',{},3001),code('AI_INPUT_BUDGET'));
    assert.throws(()=>embeddingEstimate(Array.from({length:17},()=> 'abc')),code('AI_INPUT_BUDGET'));
    assert.throws(()=>embeddingEstimate(['東'.repeat(8000)]),code('AI_INPUT_BUDGET'));
    assert.throws(()=>embeddingEstimate([]),code('AI_INPUT_BUDGET'));
});
test('shared budget uses explicit units and leaves ingestion headroom',()=>{
    assert.equal(chargeMilli('cloudflare','generation',{input:1000,output:1000}),231473);
    assert.equal(chargeMilli('cloudflare','embedding',{input:1000,output:0}),1075);
    assert.equal(chargeMilli('openai','generation',{input:100,output:200}),300000);
    assert.ok(budgetLimits('cloudflare','chat').global<=budgetLimits('cloudflare','ingest').global);
    assert.ok(budgetLimits('cloudflare','chat').workspace<=budgetLimits('cloudflare','ingest').global);
    assert.deepEqual(readProviderUsage({prompt_tokens:10,completion_tokens:4},'generation'),{input:10,output:4});
    assert.deepEqual(readProviderUsage({tokens:10},'embedding'),{input:10,output:0});
    assert.equal(readProviderUsage({prompt_tokens:10},'generation'),undefined);
    assert.equal(readProviderUsage({inputTokens:NaN,outputTokens:5},'generation'),undefined);
    assert.equal(readProviderUsage({input_tokens:10,output_tokens:-1},'generation'),undefined);
});
test('admitted request budget isolates concurrent async contexts and rejects unadmitted calls',async()=>{
    assert.throws(()=>takeCall({kind:'embedding',input:1,output:0}),code('AI_CONTEXT_REQUIRED'));
    await Promise.all(['a','b'].map((id,i)=>runInWork(id,'chat',async()=>{
        await wait(i?1:5);assert.equal(currentWork().workspaceId,id);
        for(let j=0;j<aiPolicy.requestCalls;j++)takeCall({kind:'embedding',input:10,output:0});
        assert.equal(currentWork().calls,aiPolicy.requestCalls);
        assert.throws(()=>takeCall({kind:'generation',input:10,output:1}),code('AI_REQUEST_BUDGET'));
    })));
    assert.throws(()=>currentWork(),code('AI_CONTEXT_REQUIRED'));
});
test('request deadline and external cancellation stop further inference',async()=>{
    const controller=new AbortController();
    await runInWork('w','ingest',async()=>{
        const work=takeCall({kind:'embedding',input:10,output:0});
        const signal=callSignal(work);assert.equal(signal.aborted,false);
        controller.abort();assert.equal(signal.aborted,true);
        assert.throws(checkDeadline,code('AI_DEADLINE'));
    },controller.signal);
});
test('circuit classification distinguishes malformed output from service failure',()=>{
    const now=new Date('2026-12-12T12:00:00Z');
    let state={failures:0,until:null as Date|null};
    for(let i=0;i<3;i++)state=nextCircuit(state,'AI_SERVICE_UNAVAILABLE',now);
    assert.equal(state.failures,3);assert.equal(state.until?.toISOString(),'2026-12-12T12:00:30.000Z');
    assert.deepEqual(nextCircuit(state,'AI_INVALID_RESPONSE',now),state);
    assert.deepEqual(nextCircuit(state,null,now),{failures:0,until:null});
    assert.equal(nextCircuit(state,'AI_QUOTA_EXHAUSTED',now).until?.toISOString(),'2026-12-13T00:00:00.000Z');
    assert.equal(nextCircuit(state,'AI_RATE_LIMITED',now).until?.toISOString(),'2026-12-12T12:00:15.000Z');
    assert.ok(isWorkerAdmissionError(new AppError(429,'AI_BUSY','busy',true)));
    assert.equal(isWorkerAdmissionError(new AppError(503,'AI_INVALID_RESPONSE','invalid',true)),false);
});

test('Cloudflare transport reports provider usage without changing response contract',async()=>{
    const {CloudflareAI}=await import('../packages/providers/cloudflare.ts');
    const {aiModels}=await import('../packages/providers/ai-models.ts');
    const received:{input:number;output:number}[]=[];
    const ai=new CloudflareAI({accountId:'0'.repeat(32),token:'test-only',timeoutMs:1000,fetcher:async(url)=>{
        if(String(url).endsWith('/v1/embeddings'))return Response.json({data:[{index:0,embedding:Array(aiModels.cloudflare.dimensions).fill(1)}],usage:{prompt_tokens:9,total_tokens:9}});
        return Response.json({success:true,result:{response:{ok:true},usage:{prompt_tokens:25,completion_tokens:3}}});
    }});
    assert.equal((await ai.embed(['test'],undefined,u=>received.push(u)))[0]?.length,aiModels.cloudflare.dimensions);
    assert.deepEqual(await ai.structured({type:'object'},'test','test',100,undefined,u=>received.push(u)),{ok:true});
    assert.deepEqual(received,[{input:9,output:0},{input:25,output:3}]);
});
