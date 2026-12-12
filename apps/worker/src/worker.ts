import { checkAiSchema, purgeExpiredAiState } from '../../../packages/database/ai-admission.ts';
import { setTimeout as sleep } from 'node:timers/promises';
import pino from 'pino';
import { withTrace, traceError } from '../../../packages/core/trace.ts';
import { freeHosting } from '../../../packages/core/policy.ts';
import { config, requireServices } from '../../../packages/core/config.ts';
import { pool } from '../../../packages/database/db.ts';
import { initStorage } from '../../../packages/providers/storage.ts';
import { claimJob, heartbeat, runJob } from '../../../packages/documents/jobs.ts';
const log = pino({ name: 'docground-worker', level: config.NODE_ENV === 'test' ? 'silent' : 'info' });
requireServices();
await initStorage();
await checkAiSchema();
const shutdown = new AbortController();
process.on('SIGTERM', () => shutdown.abort());
process.on('SIGINT', () => shutdown.abort());
log.info('Worker ready');
let nextExpirySweep=0;
while (!shutdown.signal.aborted) {
    try {
        if(Date.now()>=nextExpirySweep){
            nextExpirySweep=Date.now()+5*60_000;
            await purgeExpiredAiState().catch(error=>log.warn({event:'worker.ai_expiry_sweep_failed',...traceError(error)},'AI expiry sweep deferred'));
        }
        const job = await claimJob();
        if (!job) {
            await sleep(freeHosting ? 5000 : 1000, undefined, { signal: shutdown.signal }).catch(() => { });
            continue;
        }
        const control = new AbortController();
        const signal = AbortSignal.any([shutdown.signal, control.signal]);
        let beating = false;
        const timer = setInterval(() => { if (beating)
            return; beating = true; void heartbeat(job).then(ok => { if (!ok)
            control.abort(); }).catch(() => control.abort()).finally(() => { beating = false; }); }, 20000);
        timer.unref();
        log.info({ jobId: job.id, kind: job.kind, attempt: job.attempts }, 'Job claimed');
        try {
            await withTrace({ jobId: job.id, documentId: job.document_id, versionId: job.version_id, attempt: job.attempts }, () => runJob(job, signal));
        }
        finally {
            clearInterval(timer);
        }
    }
    catch (error) {
        log.error(traceError(error), 'Worker iteration failed');
        await sleep(3000, undefined, { signal: shutdown.signal }).catch(() => { });
    }
}
await pool.end();
log.info('Worker stopped');
