import { setTimeout as sleep } from 'node:timers/promises';
import pino from 'pino';
import { config, requireServices } from '../../../packages/core/config.ts';
import { pool } from '../../../packages/database/db.ts';
import { initStorage } from '../../../packages/providers/storage.ts';
import { claimJob, heartbeat, runJob } from '../../../packages/documents/jobs.ts';
const log = pino({ name: 'docground-worker', level: config.NODE_ENV === 'test' ? 'silent' : 'info' });
requireServices();
await initStorage();
const shutdown = new AbortController();
process.on('SIGTERM', () => shutdown.abort());
process.on('SIGINT', () => shutdown.abort());
log.info('Worker ready');
while (!shutdown.signal.aborted) {
    try {
        const job = await claimJob();
        if (!job) {
            await sleep(1000, undefined, { signal: shutdown.signal }).catch(() => { });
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
            await runJob(job, signal);
        }
        finally {
            clearInterval(timer);
        }
    }
    catch {
        log.error('Worker iteration failed');
        await sleep(3000, undefined, { signal: shutdown.signal }).catch(() => { });
    }
}
await pool.end();
log.info('Worker stopped');
