import { GroqAI } from './groq.ts';
import { groqGenerationModel } from './ai-models.ts';
import { AppError } from '../core/errors.ts';
try{
    if(process.env.GROQ_FREE_ZDR_CONFIRMED!=='1')throw new AppError(503,'GROQ_NOT_ENABLED','Confirm Free plan and Zero Data Retention before testing.');
    const ai=new GroqAI({token:process.env.GROQ_API_KEY??'',timeoutMs:30000});
    const result=await ai.structured({type:'object',properties:{ok:{type:'boolean'}},required:['ok'],additionalProperties:false},'Return only the requested JSON object.','Set ok to true.',300);
    if(!result||typeof result!=='object'||!('ok' in result)||result.ok!==true)throw new AppError(503,'AI_INVALID_RESPONSE','Invalid synthetic result.');
    console.log(JSON.stringify({check:'groq_structured_generation',model:groqGenerationModel,status:'passed'}));
}catch(error){console.error(JSON.stringify({status:'failed',code:error instanceof AppError?error.code:'AI_CHECK_FAILED'}));process.exitCode=1;}
