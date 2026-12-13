import assert from 'node:assert/strict';
import {test} from 'node:test';
import {AppError} from '../packages/core/errors.ts';
import {GroqAI} from '../packages/providers/groq.ts';
import {groqGenerationModel,selectedModels} from '../packages/providers/ai-models.ts';
import {CloudflareAI} from '../packages/providers/cloudflare.ts';
import {providerError,retryDelay,safeProviderCodes} from '../packages/providers/provider-errors.ts';
import {aiPolicy,budgetLimits,chargeMilli,nextCircuit} from '../packages/core/ai-budget.ts';
import {canSwitchProvider,embeddingUnavailable,generateWithAvailability} from '../packages/providers/availability.ts';

test('account restriction has distinct code and bounded cooldown without inventing a reset',async()=>{
    const ai=new CloudflareAI({accountId:'a'.repeat(32),token:'test-only',timeoutMs:1000,fetcher:async()=>Response.json({success:false,errors:[{code:4006,message:'private source'}]},{status:429})});
    await assert.rejects(ai.structured({},'sys','q',100),{code:'AI_PROVIDER_LIMIT'});
    const e=providerError(429,[4006],600000);assert.equal(e.code,'AI_PROVIDER_LIMIT');assert.equal(e.retryAfterMs,600000);
    assert.equal(nextCircuit({failures:0,until:null},e.code,new Date('2026-12-12T14:00:00Z'),e.retryAfterMs).until?.toISOString(),'2026-12-12T14:10:00.000Z');
    assert.equal(retryDelay('2.5'),2500);assert.equal(retryDelay('private text'),undefined);
    assert.deepEqual(safeProviderCodes([4006,'private value',4006,3040]),['4006','3040']);
});
test('independent provider selection is bounded and never hides invalid output or app limits',async()=>{
    const calls:string[]=[];
    const primary={provider:'cloudflare' as const,run:async()=>{calls.push('primary');throw providerError(429,[4006]);}};
    const backup={provider:'groq' as const,run:async()=>{calls.push('backup');return {answer:'actual model response'};}};
    const result=await generateWithAvailability([primary,backup],undefined);
    assert.equal(result.provider,'groq');assert.deepEqual(calls,['primary','backup']);
    calls.length=0;await generateWithAvailability([primary,backup],'groq');assert.deepEqual(calls,['backup']);
    for(const code of ['AI_INVALID_RESPONSE','AI_REQUEST_BUDGET','AI_DEADLINE','STATE_CHANGED','FORBIDDEN']){
        calls.length=0;
        await assert.rejects(generateWithAvailability([{provider:'cloudflare',run:async()=>{throw new AppError(503,code,'blocked');}},backup],undefined),{code});assert.deepEqual(calls,[]);assert.equal(canSwitchProvider(new AppError(503,code,'blocked')),false);
    }
    calls.length=0;await assert.rejects(generateWithAvailability([primary,primary],undefined),{code:'AI_PROVIDER_LIMIT'});assert.deepEqual(calls,['primary']);
    assert.ok(embeddingUnavailable(providerError(429,[4006])));assert.equal(embeddingUnavailable(new AppError(503,'AI_INVALID_RESPONSE','invalid')),false);
});
test('Groq uses fixed structured endpoint, reports usage, rejects truncation and hides provider body',async()=>{
    const usage:unknown[]=[];
    const ai=new GroqAI({token:'test-only',timeoutMs:1000,fetcher:async(url,init)=>{
        assert.equal(url,'https://api.groq.com/openai/v1/chat/completions');
        assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer test-only');assert.equal(init?.redirect,'error');
        const body=JSON.parse(String(init?.body));assert.equal(body.model,groqGenerationModel);assert.equal(body.max_completion_tokens,300);
        assert.equal(body.response_format.type,'json_schema');assert.equal(body.stream,false);assert.equal(body.tools,undefined);
        return Response.json({choices:[{finish_reason:'stop',message:{content:'{"ok":true}'}}],usage:{prompt_tokens:25,completion_tokens:10}});
    }});
    assert.deepEqual(await ai.structured({type:'object'},'sys','q',300,undefined,u=>usage.push(u)),{ok:true});assert.deepEqual(usage,[{input:25,output:10}]);
    const bad=new GroqAI({token:'test-only',timeoutMs:1000,fetcher:async()=>Response.json({error:{code:'rate_limit_exceeded',message:'private source'}},{status:429,headers:{'retry-after':'12'}})});
    await assert.rejects(bad.structured({},'s','q',300),(e:unknown)=>e instanceof AppError&&e.code==='AI_RATE_LIMITED'&&e.retryAfterMs===12000&&!e.message.includes('private'));
    const truncated=new GroqAI({token:'test-only',timeoutMs:1000,fetcher:async()=>Response.json({choices:[{finish_reason:'length',message:{content:'{"ok":true}'}}]})});
    await assert.rejects(truncated.structured({},'s','q',300),{code:'AI_INVALID_RESPONSE'});
});
test('backup budgets use tokens, not Cloudflare neurons',()=>{
    assert.equal(chargeMilli('groq','generation',{input:100,output:20}),120000);
    assert.equal(budgetLimits('groq','chat').global,aiPolicy.groqDailyTokens*1000);
    assert.ok(aiPolicy.groqMinuteTokens<=8000&&aiPolicy.groqDailyTokens<=200000);
});


test('generation preference and embedding identity are independent and model dimensions remain explicit',()=>{
    const baseline=selectedModels('cloudflare');
    const independent=selectedModels('cloudflare','openai');
    assert.equal(baseline.embedding,'@cf/baai/bge-m3');assert.equal(baseline.dimensions,1024);
    assert.equal(independent.embedding,'text-embedding-3-small');assert.equal(independent.dimensions,1536);
    assert.equal(independent.generation,baseline.generation);
    assert.equal(selectedModels('openai','cloudflare').generation,'gpt-4.1-mini');
});


test('provider admission uses available capacity before entering a local token wait',async()=>{
    const calls:string[]=[];
    const busy={provider:'groq' as const,run:async(wait?:boolean)=>{calls.push('groq:'+wait);if(!wait)throw new AppError(503,'AI_PROVIDER_WINDOW','local capacity',true,40000);return 'queued generation';}};
    const available={provider:'cloudflare' as const,run:async(wait?:boolean)=>{calls.push('cloudflare:'+wait);return 'available generation';}};
    const result=await generateWithAvailability([busy,available],'groq');
    assert.equal(result.provider,'cloudflare');assert.deepEqual(calls,['groq:false','cloudflare:false']);
    calls.length=0;
    const closed={...available,run:async(wait?:boolean)=>{calls.push('cloudflare:'+wait);throw new AppError(503,'AI_CIRCUIT_OPEN','closed',true);}};
    const deferred=await generateWithAvailability([busy,closed],'groq');
    assert.equal(deferred.provider,'groq');assert.deepEqual(calls,['groq:false','cloudflare:false','groq:true']);
    calls.length=0;
    const malformed={...available,run:async()=>{throw new AppError(503,'AI_INVALID_RESPONSE','invalid',true);}};
    await assert.rejects(generateWithAvailability([busy,malformed],'groq'),{code:'AI_INVALID_RESPONSE'});
    assert.deepEqual(calls,['groq:false']);
});
