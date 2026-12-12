import { config } from '../core/config.ts';
import { currentWork, runInWork, takeCall, callSignal, checkDeadline, type CallEstimate, type TokenUsage } from '../core/ai-budget.ts';
import { acquireChat, releaseChat, reserveCall, settleCall } from '../database/ai-admission.ts';
import { normalizeProviderError } from './provider-errors.ts';
import { trace, traceError } from '../core/trace.ts';
import { AppError } from '../core/errors.ts';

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
export async function guardedAI<T>(estimate:CallEstimate,fn:(signal:AbortSignal,report:(usage:TokenUsage)=>void)=>Promise<T>,external?:AbortSignal):Promise<T>{
    const work=takeCall(estimate);
    const reservation=await reserveCall(config.AI_PROVIDER,work.workspaceId,work.kind,estimate);
    let usage:TokenUsage|undefined;
    let code:string|null=null;
    const started=Date.now();
    try{
        const signal=callSignal(work,external);
        const value=await fn(signal,v=>{usage=v;});
        checkDeadline();
        return value;
    }catch(error){
        if(external?.aborted){code='AI_CANCELLED';external.throwIfAborted();}
        if(currentWork().signal.aborted){code='AI_DEADLINE';throw new AppError(503,'AI_DEADLINE','This question exceeded its processing time budget. Try a narrower question.',true);}
        const e=normalizeProviderError(error);code=e.code;throw e;
    }finally{
        // Failure to settle leaves the original full reservation charged; the
        // lease expires. Never retry the actual inference for accounting issues.
        await settleCall(reservation,usage,code).catch(error=>trace('ai.accounting_failed',traceError(error)));
        trace('ai.call_completed',{kind:estimate.kind,work:work.kind,ms:Date.now()-started,callsInRequest:work.calls,code:code??'OK'});
    }
}
