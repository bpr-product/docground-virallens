import { config } from '../core/config.ts';
import { currentWork, runInWork, takeCall, callSignal, checkDeadline, type CallEstimate, type TokenUsage } from '../core/ai-budget.ts';
import { acquireChat, releaseChat, reserveCall, settleCall } from '../database/ai-admission.ts';
import { normalizeProviderError } from './provider-errors.ts';
import { trace, traceError } from '../core/trace.ts';
import { AppError } from '../core/errors.ts';
import { duringProgress } from '../core/request-progress.ts';
import { setTimeout as sleep } from 'node:timers/promises';
import type { CallProvider } from './ai-models.ts';

export async function withChatAdmission<T>(workspaceId:string,fn:()=>Promise<T>):Promise<T>{
    const lease=await acquireChat(config.AI_PROVIDER,workspaceId);
    try{return await runInWork(workspaceId,'chat',fn);}
    finally{await releaseChat(config.AI_PROVIDER,lease).catch(error=>trace('ai.chat_release_failed',traceError(error)));}
}
export function withIngestionAdmission<T>(workspaceId:string,signal:AbortSignal,fn:()=>Promise<T>):Promise<T>{
    return runInWork(workspaceId,'ingest',fn,signal);
}
// The only path from the app/worker into either AI provider. Reservation is
// committed before the network call. No database transaction spans inference.
export async function guardedAI<T>(estimate:CallEstimate,fn:(signal:AbortSignal,report:(usage:TokenUsage)=>void)=>Promise<T>,external?:AbortSignal,provider:CallProvider=config.AI_PROVIDER,options:{waitForWindow?:boolean}={}):Promise<T>{
    const work=takeCall(estimate);
    // Bounded wait outside the DB transaction for our own measured window,
    // never an automatic retry of a rejected external inference.
    const reserve=async()=>{
        for(let attempt=0;;attempt++){
            checkDeadline();external?.throwIfAborted();
            try{return await reserveCall(provider,work.workspaceId,work.kind,estimate);}
            catch(error){
                if(options.waitForWindow===false||!(error instanceof AppError)||error.code!=='AI_PROVIDER_WINDOW'||!error.retryAfterMs||attempt>=2||error.retryAfterMs>61000||Date.now()+error.retryAfterMs+5000>=work.deadline)throw error;
                trace('ai.provider_window_wait',{provider,ms:error.retryAfterMs});
                try{await duringProgress('waiting_capacity',()=>sleep(error.retryAfterMs!,undefined,{signal:work.signal}));}catch{checkDeadline();throw error;}
            }
        }
    };
    let reservation:Awaited<ReturnType<typeof reserveCall>>;
    try{reservation=await reserve();}
    catch(error){
        // Request-local accounting counts actual dispatched model work.
        // The durable provider ledger is never refunded here.
        work.calls--;work.input-=estimate.input;work.output-=estimate.output;
        throw error;
    }
    let usage:TokenUsage|undefined;
    let code:string|null=null;
    let retryAfterMs:number|undefined;
    const started=Date.now();
    try{
        const signal=callSignal(work,external);
        const value=await fn(signal,v=>{usage=v;});
        checkDeadline();
        return value;
    }catch(error){
        if(external?.aborted){code='AI_CANCELLED';external.throwIfAborted();}
        if(currentWork().signal.aborted){code='AI_DEADLINE';throw new AppError(503,'AI_DEADLINE','This question exceeded its processing time budget. Try a narrower question.',true);}
        const e=normalizeProviderError(error);code=e.code;retryAfterMs=e.retryAfterMs;throw e;
    }finally{
        // Failure to settle leaves the original full reservation charged; the
        // lease expires. Never retry the actual inference for accounting issues.
        await settleCall(reservation,usage,code,retryAfterMs).catch(error=>trace('ai.accounting_failed',traceError(error)));
        trace('ai.call_completed',{provider,kind:estimate.kind,work:work.kind,ms:Date.now()-started,callsInRequest:work.calls,code:code??'OK'});
    }
}
