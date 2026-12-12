import { AsyncLocalStorage } from 'node:async_hooks';
export type RequestStage='checking'|'planning'|'searching'|'drafting'|'verifying'|'waiting_capacity'|'saving';
type Progress={stage:RequestStage;startedAt:number;updatedAt:number};
const active=new Map<string,Progress>(),context=new AsyncLocalStorage<Progress>();
const key=(userId:string,conversationId:string,requestId:string)=>JSON.stringify([userId,conversationId,requestId]);
/** Non-durable UI telemetry only; never an authorization or idempotency source.
 * Bounded memory, no question text, no model output, no secrets. */
export async function withRequestProgress<T>(userId:string,conversationId:string,requestId:string,fn:()=>Promise<T>):Promise<T>{
    if(active.size>=128)return fn();
    const k=key(userId,conversationId,requestId),now=Date.now(),entry:Progress={stage:'checking',startedAt:now,updatedAt:now};
    active.set(k,entry);
    try{return await context.run(entry,fn);}
    finally{if(active.get(k)===entry)active.delete(k);}
}
export function requestProgress(userId:string,conversationId:string,requestId:string){
    const entry=active.get(key(userId,conversationId,requestId));
    return entry?{...entry}:{stage:null};
}
export function reportProgress(stage:RequestStage){
    const entry=context.getStore();if(!entry)return;
    entry.stage=stage;entry.updatedAt=Date.now();
}
export async function duringProgress<T>(stage:RequestStage,fn:()=>Promise<T>):Promise<T>{
    const entry=context.getStore(),previous=entry?.stage;
    reportProgress(stage);
    try{return await fn();}
    finally{if(previous)reportProgress(previous);}
}
// Only explicitly allowlisted workflow events can be surfaced to a client.
const events:Record<string,RequestStage>={
    'ask.received':'checking','ai.intent_plan.start':'planning','ai.intent_review.start':'planning',
    'search.embedding.start':'searching','search.query':'searching','search.semantic.start':'searching',
    'ai.draft.start':'drafting','ai.draft_flat_repair.start':'drafting','ai.draft_structured_repair.start':'drafting','discovery.propose.start':'drafting',
    'answer.verify.start':'verifying','discovery.verify.start':'verifying','metadata.read.start':'checking','metadata.read.done':'saving',
};
export function progressFromTrace(event:string){if(Object.hasOwn(events,event))reportProgress(events[event]!);}
