import { randomUUID } from 'node:crypto';
import { queueTransaction, transaction, type Tx } from './db.ts';
import { AppError } from '../core/errors.ts';
import { aiPolicy, budgetLimits, busyError, budgetError, chargeMilli, nextCircuit, type CallEstimate, type TokenUsage, type WorkKind } from '../core/ai-budget.ts';
import type { CallProvider } from '../providers/ai-models.ts';
import { trace } from '../core/trace.ts';

type Control = {failures:number; open_until:Date|null; circuit_epoch:string; now:Date; day:string};
// Every reservation and reconciliation is a short transaction serialized on
// one provider row, shared by API and worker, including overlapping deploys.
async function control(tx:Tx,provider:CallProvider):Promise<Control>{
    await tx.query('INSERT INTO docground.ai_control(provider) VALUES($1) ON CONFLICT DO NOTHING',[provider]);
    const {rows:[row]}=await tx.query<Control>(`SELECT failures,open_until,circuit_epoch,clock_timestamp() AS now,(clock_timestamp() AT TIME ZONE 'UTC')::date::text AS day FROM docground.ai_control WHERE provider=$1 FOR UPDATE`,[provider]);
    if(!row)throw new Error('Missing AI control row');
    await tx.query('DELETE FROM docground.ai_leases WHERE provider=$1 AND expires_at<=$2',[provider,row.now]);
    // Bound operational metadata, without retaining prompts, vectors or answer content.
    await tx.query('DELETE FROM docground.ai_meter WHERE provider=$1 AND day<$2::date-14',[provider,row.day]);
    if(provider==='groq')await tx.query(`DELETE FROM docground.ai_rate_events WHERE provider=$1 AND started_at<=$2::timestamptz-interval '60 seconds'`,[provider,row.now]);
    return row;
}
export async function acquireChat(provider:CallProvider,workspaceId:string):Promise<string>{
    return queueTransaction(async tx=>{
        const c=await control(tx,provider);
        const {rows:[r]}=await tx.query<{total:number;own:number}>(`SELECT count(*)::int AS total,count(*) FILTER(WHERE workspace_id=$2)::int AS own FROM docground.ai_leases WHERE provider=$1 AND kind='chat'`,[provider,workspaceId]);
        if(!r||r.own>0||r.total>=aiPolicy.chats)throw busyError();
        const id=randomUUID();
        await tx.query(`INSERT INTO docground.ai_leases(id,provider,workspace_id,kind,work_kind,expires_at,day) VALUES($1,$2,$3,'chat','chat',$4,$5)`,[id,provider,workspaceId,new Date(+c.now+aiPolicy.requestMs+aiPolicy.leaseGraceMs),c.day]);
        return id;
    });
}
export async function releaseChat(provider:CallProvider,id:string){
    await queueTransaction(async tx=>{await tx.query(`DELETE FROM docground.ai_leases WHERE provider=$1 AND id=$2 AND kind='chat'`,[provider,id]);});
}
export type Reservation={id:string;provider:CallProvider;kind:CallEstimate['kind'];workspaceId:string;day:string;reserved:number;epoch:string;estimate:CallEstimate};
export async function reserveCall(provider:CallProvider,workspaceId:string,workKind:WorkKind,estimate:CallEstimate):Promise<Reservation>{
    return queueTransaction(async tx=>{
        const c=await control(tx,provider);
        if(c.open_until&&+c.open_until>+c.now)throw new AppError(503,'AI_CIRCUIT_OPEN','The AI service is temporarily paused. Try again later.',true);
        const {rows:[r]}=await tx.query<{total:number;ingest:number}>(`SELECT count(*)::int AS total,count(*) FILTER(WHERE work_kind='ingest')::int AS ingest FROM docground.ai_leases WHERE provider=$1 AND kind<>'chat'`,[provider]);
        if(!r||r.total>=aiPolicy.calls||(workKind==='ingest'&&r.ingest>=aiPolicy.ingestCalls))throw busyError();
        // Only one half-open probe, including after rate-limit and quota cooldowns.
        if(c.failures>=3&&r.total>0)throw new AppError(503,'AI_CIRCUIT_OPEN','The AI service is recovering. Please retry shortly.',true);
        const limits=budgetLimits(provider,workKind), reserved=chargeMilli(provider,estimate.kind,estimate);
        const {rows}=await tx.query<{subject:string;spent_milli:string;calls:string}>(`SELECT subject,spent_milli,calls FROM docground.ai_meter WHERE provider=$1 AND day=$2::date AND subject=ANY($3::text[])`,[provider,c.day,['*',workspaceId]]);
        const spent=(subject:string)=>Number(rows.find(x=>x.subject===subject)?.spent_milli??0);
        if(spent('*')+reserved>limits.global||spent(workspaceId)+reserved>limits.workspace)throw budgetError();
        if(provider==='groq'){
            if(estimate.kind!=='generation')throw new AppError(503,'AI_PROVIDER_INPUT_LIMIT','Groq is configured only for generation.');
            if(reserved>aiPolicy.groqMinuteTokens*1000)throw new AppError(422,'AI_PROVIDER_INPUT_LIMIT','The backup provider cannot fit this request within its free token window. Ask a narrower question.');
            if(Number(rows.find(x=>x.subject==='*')?.calls??0)>=aiPolicy.groqDailyCalls)throw budgetError();
            const {rows:[window]}=await tx.query<{total:string;calls:number;oldest:Date|null}>(`SELECT COALESCE(sum(token_milli),0)::text AS total,count(*)::int AS calls,min(started_at) AS oldest FROM docground.ai_rate_events WHERE provider=$1`,[provider]);
            if(!window)throw new Error('Missing AI rate window');
            if(Number(window.total)+reserved>aiPolicy.groqMinuteTokens*1000||window.calls>=aiPolicy.groqMinuteCalls){
                const wait=Math.max(1000,(window.oldest?+window.oldest:+c.now)+60000-+c.now+100);
                throw new AppError(503,'AI_PROVIDER_WINDOW','The backup provider token window is full. Try again later.',true,wait);
            }
        }
        const id=randomUUID();
        if(provider==='groq')await tx.query(`INSERT INTO docground.ai_rate_events(provider,id,started_at,token_milli) VALUES($1,$2,$3,$4)`,[provider,id,c.now,reserved]);
        await tx.query(`INSERT INTO docground.ai_meter(provider,day,subject,spent_milli,calls,estimated_input,reserved_output) SELECT $1,$2::date,s,$4,1,$5,$6 FROM unnest($3::text[]) s ON CONFLICT(provider,day,subject) DO UPDATE SET spent_milli=docground.ai_meter.spent_milli+EXCLUDED.spent_milli,calls=docground.ai_meter.calls+1,estimated_input=docground.ai_meter.estimated_input+EXCLUDED.estimated_input,reserved_output=docground.ai_meter.reserved_output+EXCLUDED.reserved_output`,[provider,c.day,['*',workspaceId],reserved,estimate.input,estimate.output]);
        await tx.query(`INSERT INTO docground.ai_leases(id,provider,workspace_id,kind,work_kind,expires_at,day,reserved_milli,circuit_epoch) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[id,provider,workspaceId,estimate.kind,workKind,new Date(+c.now+aiPolicy.callMs+aiPolicy.leaseGraceMs),c.day,reserved,c.circuit_epoch]);
        return {id,provider,workspaceId,kind:estimate.kind,day:c.day,reserved,epoch:c.circuit_epoch,estimate};
    });
}
export async function settleCall(reservation:Reservation,usage:TokenUsage|undefined,code:string|null,retryAfterMs?:number):Promise<void>{
    const {provider,id,workspaceId,day,reserved,kind}=reservation;
    await queueTransaction(async tx=>{
        const c=await control(tx,provider);
        const {rowCount}=await tx.query(`DELETE FROM docground.ai_leases WHERE provider=$1 AND id=$2 AND kind<>'chat'`,[provider,id]);
        // A crashed or expired lease keeps its original conservative reservation.
        // Never refund twice or undercount an uncertain outcome.
        if(rowCount!==1)return;
        const actual=code===null&&usage?chargeMilli(provider,kind,usage):reserved;
        const reported=code===null&&usage?usage:undefined;
        if(provider==='groq'&&reported)await tx.query('UPDATE docground.ai_rate_events SET token_milli=$3 WHERE provider=$1 AND id=$2',[provider,id,actual]);
        await tx.query(`UPDATE docground.ai_meter SET spent_milli=spent_milli+$4,reported_input=reported_input+$5,reported_output=reported_output+$6,reported_calls=reported_calls+$7,failures=failures+$8 WHERE provider=$1 AND day=$2::date AND subject=ANY($3::text[])`,[provider,day,['*',workspaceId],actual-reserved,reported?.input??0,reported?.output??0,reported?1:0,code===null?0:1]);
        // An old successful call cannot close a circuit opened by a newer failure.
        // Use an epoch fence; new failures still count, but do not shorten an open cooldown.
        const previous={failures:c.failures,until:c.open_until};
        const next=code===null&&c.circuit_epoch!==reservation.epoch?previous:nextCircuit(previous,code,c.now,retryAfterMs);
        if(code!==null&&previous.until&&+previous.until>+c.now&&(!next.until||+next.until<+previous.until)){next.until=previous.until;next.failures=previous.failures;}
        if(next.failures!==previous.failures||+ (next.until??0)!==+(previous.until??0))await tx.query(`UPDATE docground.ai_control SET failures=$2,open_until=$3,circuit_epoch=circuit_epoch+1 WHERE provider=$1`,[provider,next.failures,next.until]);
        trace('ai.accounting',{provider,kind,chargedMilli:actual,estimatedInput:reservation.estimate.input,reservedOutput:reservation.estimate.output,reportedInput:reported?.input,reportedOutput:reported?.output,usageReported:!!reported,code:code??'OK'});
    });
}
export async function checkAiSchema():Promise<void>{
    await queueTransaction(async tx=>{await tx.query('SELECT provider FROM docground.ai_control LIMIT 0');await tx.query('SELECT provider FROM docground.ai_meter LIMIT 0');await tx.query('SELECT id FROM docground.ai_leases LIMIT 0');await tx.query('SELECT id FROM docground.ai_rate_events LIMIT 0');});
    await transaction(async tx=>{await tx.query('SET LOCAL ROLE docground_app');await tx.query('SELECT cache_key FROM docground.answer_cache LIMIT 0');await tx.query('SELECT cache_key FROM docground.query_embedding_cache LIMIT 0');});
}

/** Worker janitor; the queue role has column-level expiry-only access and
 * RLS deletion rights only for expired cache rows. No document data is read. */
export async function purgeExpiredAiState():Promise<void>{
    await queueTransaction(async tx=>{
        await tx.query('DELETE FROM docground.answer_cache WHERE expires_at<=now()');
        await tx.query('DELETE FROM docground.query_embedding_cache WHERE expires_at<=now()');
        await tx.query('DELETE FROM docground.ai_leases WHERE expires_at<=now()');
        await tx.query("DELETE FROM docground.ai_rate_events WHERE started_at<=now()-interval '60 seconds'");
        await tx.query("DELETE FROM docground.ai_meter WHERE day<(clock_timestamp() AT TIME ZONE 'UTC')::date-14");
    });
}
