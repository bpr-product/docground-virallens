import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const env = { ...process.env, NODE_ENV: 'production', DOCGROUND_FREE_HOSTING: '1', DOCGROUND_SERVE_STATIC: '1', DOCGROUND_TRACE_CONTENT: '0' };
if (!env.APP_URL && env.RENDER_EXTERNAL_URL) env.APP_URL = env.RENDER_EXTERNAL_URL;
if (!env.APP_URL?.startsWith('https://')) throw new Error('Configure APP_URL or RENDER_EXTERNAL_URL with the actual HTTPS deployment origin.');
if (env.MIGRATION_DATABASE_URL) throw new Error('Do not deploy the migration owner credential. Run migrations separately.');
if (!existsSync('apps/web/out/index.html')) throw new Error('Static frontend build is missing.');
const children = [];
let stopping = false;
function stop(code, signal = 'SIGTERM') {
    if (stopping) return;
    stopping = true;
    process.exitCode = code;
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    const timer = setTimeout(() => { for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 20000);
    timer.unref();
}
for (const [name, file, heap] of [['api', 'apps/api/src/server.ts', '128'], ['worker', 'apps/worker/src/worker.ts', '128']]) {
    const child = spawn(process.execPath, [`--max-old-space-size=${heap}`, '--import', 'tsx', file], { env, stdio: 'inherit' });
    children.push(child);
    child.on('error', error => { console.error(JSON.stringify({ event: 'host.child_start_failed', name, errorClass: error.name })); stop(1); });
    child.on('exit', (code, signal) => { console.info(JSON.stringify({ event: 'host.child_exit', name, code, signal })); if (!stopping) stop(1); });
}
process.on('SIGTERM', () => stop(0));
process.on('SIGINT', () => stop(0));
