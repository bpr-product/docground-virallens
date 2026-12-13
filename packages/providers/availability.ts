import { AppError } from '../core/errors.ts';
import type { CallProvider } from './ai-models.ts';
const outages=new Set(['AI_PROVIDER_LIMIT','AI_QUOTA_EXHAUSTED','AI_RATE_LIMITED','AI_CIRCUIT_OPEN','AI_BUDGET_EXHAUSTED','AI_SERVICE_UNAVAILABLE','AI_CALL_TIMEOUT']);
/** Genuine degraded retrieval/index mode, never a fabricated vector or answer. */
export function embeddingUnavailable(error:unknown):boolean{return error instanceof AppError&&outages.has(error.code);}
export function canSwitchProvider(error:unknown):boolean{
    return error instanceof AppError&&(outages.has(error.code)||['AI_PROVIDER_WINDOW','AI_PROVIDER_INPUT_LIMIT','AI_BUSY','AI_AUTHORIZATION_FAILED','AI_MODEL_UNAVAILABLE'].includes(error.code));
}
export type GenerationCandidate<T>={provider:CallProvider;run:(waitForWindow?:boolean)=>Promise<T>};
/** At most one attempt per configured provider per operation. Protocol errors,
 * unsupported evidence, cancellation and request/tenant limits do not switch. */
export async function generateWithAvailability<T>(candidates:GenerationCandidate<T>[],preferred:CallProvider|undefined,onFailure:(provider:CallProvider,error:unknown)=>void=()=>{}):Promise<{value:T;provider:CallProvider}>{
    const ordered=[...candidates].sort((a,b)=>Number(b.provider===preferred)-Number(a.provider===preferred));
    const seen=new Set<CallProvider>();let last:unknown;
    let waiting:GenerationCandidate<T>|undefined;
    // Admission before queueing. A full local token window has not sent any
    // external inference. Try already-approved capacity before waiting.
    for(const candidate of ordered){
        if(seen.has(candidate.provider))continue;seen.add(candidate.provider);
        try{return {value:await candidate.run(false),provider:candidate.provider};}
        catch(error){
            if(!canSwitchProvider(error))throw error;
            if(error instanceof AppError&&error.code==='AI_PROVIDER_WINDOW'&&!waiting)waiting=candidate;
            last=error;onFailure(candidate.provider,error);
        }
    }
    // Only a locally deferred admission can be retried here, never a provider
    // request that failed after dispatch. Preserve bounded queueing when all
    // other configured capacity is unavailable.
    if(waiting)return {value:await waiting.run(true),provider:waiting.provider};
    throw last??new AppError(503,'AI_AUTHORIZATION_FAILED','No configured AI generation provider is available.');
}
