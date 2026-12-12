import { AppError } from '../core/errors.ts';
import { readProviderUsage,type TokenUsage } from '../core/ai-budget.ts';
import { trace } from '../core/trace.ts';
import { groqGenerationModel } from './ai-models.ts';
import { badProviderResponse,extractProviderCodes,providerError,retryDelay,safeProviderCodes } from './provider-errors.ts';

const object=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
type Options={token:string;timeoutMs:number;fetcher?:typeof fetch};
/** Fixed endpoint/model; no tools or user-controlled network destinations. */
export class GroqAI{
    readonly #fetch:typeof fetch;
    readonly #token:string;
    readonly #timeoutMs:number;
    constructor(options:Options){
        if(!options.token.trim())throw new AppError(503,'AI_AUTHORIZATION_FAILED','Configure the Groq backup key.');
        this.#fetch=options.fetcher??fetch;this.#token=options.token;this.#timeoutMs=options.timeoutMs;
    }
    async structured(schema:Record<string,unknown>,system:string,prompt:string,maxTokens:number,signal?:AbortSignal,report?:(usage:TokenUsage)=>void):Promise<unknown>{
        try{
            const timeout=AbortSignal.timeout(this.#timeoutMs);
            const response=await this.#fetch('https://api.groq.com/openai/v1/chat/completions',{
                method:'POST',headers:{Authorization:'Bearer '+this.#token,'Content-Type':'application/json'},
                body:JSON.stringify({model:groqGenerationModel,messages:[{role:'system',content:system},{role:'user',content:prompt}],
                    response_format:{type:'json_schema',json_schema:{name:'docground_response',strict:false,schema}},
                    reasoning_effort:'low',include_reasoning:false,max_completion_tokens:maxTokens,temperature:0,stream:false}),
                signal:signal?AbortSignal.any([signal,timeout]):timeout,redirect:'error',
            });
            let data:unknown;
            try{data=await response.json();}catch{if(!response.ok)throw providerError(response.status,[],retryDelay(response.headers.get('retry-after')));throw badProviderResponse();}
            const value=object(data);
            if(!response.ok||value.error){
                const codes=extractProviderCodes(data),retryAfterMs=retryDelay(response.headers.get('retry-after'));
                trace('ai.provider_rejected',{provider:'groq',httpStatus:response.status,providerCodes:safeProviderCodes(codes),retryAfterMs});
                throw providerError(response.ok?undefined:response.status,codes,retryAfterMs);
            }
            const usage=readProviderUsage(value.usage,'generation');if(usage)report?.(usage);
            if(!Array.isArray(value.choices)||value.choices.length!==1)throw badProviderResponse();
            const choice=object(value.choices[0]),message=object(choice.message);
            if(choice.finish_reason!=='stop'||message.refusal||typeof message.content!=='string')throw badProviderResponse();
            try{return JSON.parse(message.content);}catch{throw badProviderResponse();}
        }catch(error){
            if(signal?.aborted)signal.throwIfAborted();
            if(error instanceof AppError)throw error;
            throw providerError(undefined);
        }
    }
}
