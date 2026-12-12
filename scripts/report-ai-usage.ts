/** Local operator report: no prompts, answers, vectors, or workspace identifiers. */
import {queueTransaction,pool} from '../packages/database/db.ts';
import {budgetLimits} from '../packages/core/ai-budget.ts';
import {config,groqBackupEnabled} from '../packages/core/config.ts';
import type {CallProvider} from '../packages/providers/ai-models.ts';
try{
    const result=await queueTransaction(async tx=>{
        const providers:CallProvider[]=config.AI_PROVIDER==='cloudflare'?['cloudflare','groq']:['openai'];
        const metrics=[];
        for(const provider of providers){
        const usage=(await tx.query(`SELECT day::text,spent_milli::text,calls::text,reported_calls::text,reported_input::text,reported_output::text,estimated_input::text,reserved_output::text,failures::text FROM docground.ai_meter WHERE provider=$1 AND subject='*' ORDER BY day DESC LIMIT 7`,[provider])).rows;
        const control=(await tx.query(`SELECT failures,open_until FROM docground.ai_control WHERE provider=$1`,[provider])).rows[0]??null;
        const inFlight=(await tx.query(`SELECT kind,work_kind,count(*)::int AS count FROM docground.ai_leases WHERE provider=$1 AND expires_at>now() GROUP BY kind,work_kind`,[provider])).rows;
        metrics.push({provider,enabled:provider==='groq'?groqBackupEnabled:true,unit:provider==='cloudflare'?'milli-neurons':'milli-tokens',limits:budgetLimits(provider,'chat'),usage,control,inFlight});
        }
        const jobs=(await tx.query(`SELECT kind,status,count(*)::int AS count FROM docground.jobs WHERE status IN ('queued','running','failed') GROUP BY kind,status`)).rows;
        return {providers:metrics,jobs};
    });
    console.log(JSON.stringify(result,null,2));
}catch{console.error('Unable to read aggregate AI metrics. Confirm the schema and local database environment.');process.exitCode=1;}
finally{await pool.end();}
