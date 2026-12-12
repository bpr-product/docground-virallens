// Stream JSONL application logs; output only aggregates, never raw log content.
import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
const path=process.argv[2];if(!path)throw new Error('Usage: node scripts/analyze-system-logs.mjs <application-jsonl>');
const stages=new Map(),errors=new Map(),cache={exact:0,semantic:0,miss:0,embeddingHit:0},usage={calls:0,reportedCalls:0,estimatedInput:0,reportedInput:0,reportedOutput:0,reservedOutput:0,chargedMilliByProvider:{}};
let parsed=0;
for await(const line of createInterface({input:createReadStream(path),crlfDelay:Infinity})){
    const start=line.indexOf('{');if(start<0)continue;let event;try{event=JSON.parse(line.slice(start));}catch{continue;}
    if(typeof event.event!=='string')continue;parsed++;
    const name=event.event;
    if(['ask.committed','ai.call_completed','search.embedding.done','answer.verify.done','ingest.embedding_batch.done'].includes(name)&&Number.isFinite(event.ms)&&event.ms>=0){const values=stages.get(name)??[];values.push(event.ms);stages.set(name,values);}
    if(name==='api.request_failed'&&typeof event.code==='string'&&/^[A-Z_]{1,80}$/.test(event.code))errors.set(event.code,(errors.get(event.code)??0)+1);
    if(name==='rag.cache_hit'&&['exact','semantic'].includes(event.kind))cache[event.kind]++;
    if(name==='rag.cache_miss'){if(event.eligible)cache.miss++;if(event.embeddingHit)cache.embeddingHit++;}
    if(name==='ai.accounting'&&['cloudflare','openai'].includes(event.provider)){
        usage.calls++;if(event.usageReported)usage.reportedCalls++;
        for(const key of ['estimatedInput','reportedInput','reportedOutput','reservedOutput'])if(Number.isFinite(event[key])&&event[key]>=0)usage[key]+=event[key];
        if(Number.isFinite(event.chargedMilli)&&event.chargedMilli>=0)usage.chargedMilliByProvider[event.provider]=(usage.chargedMilliByProvider[event.provider]??0)+event.chargedMilli;
    }
}
const percentiles=Object.fromEntries([...stages].map(([name,values])=>{values.sort((a,b)=>a-b);const p=n=>values[Math.max(0,Math.ceil(n*values.length)-1)];return [name,{n:values.length,p50:p(.5),p95:p(.95),p99:p(.99),max:values.at(-1)}];}));
const denominator=cache.exact+cache.semantic+cache.miss;
console.log(JSON.stringify({parsedEvents:parsed,latencyMs:percentiles,cache:{...cache,eligibleAnswerHitRate:denominator?(cache.exact+cache.semantic)/denominator:null},usage,errors:Object.fromEntries(errors),note:'Aggregate only; log coverage may be incomplete. Compare quota with the provider dashboard. Percentiles require representative sample sizes.'},null,2));
