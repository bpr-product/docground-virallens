import { checkAiSchema } from '../../../packages/database/ai-admission.ts';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import multer from 'multer';
import pino from 'pino';
import { ZodError } from 'zod';
import { toNodeHandler, fromNodeHeaders } from 'better-auth/node';
import { withTrace, trace } from '../../../packages/core/trace.ts';
import { config, requireServices } from '../../../packages/core/config.ts';
import { freeHosting, policy } from '../../../packages/core/policy.ts';
import { AppError, problem, notFound } from '../../../packages/core/errors.ts';
import { uuid, createConversationSchema, askSchema } from '../../../packages/core/contracts.ts';
import { auth } from '../../../packages/database/auth.ts';
import { pool, forUser } from '../../../packages/database/db.ts';
import { initStorage, openFile } from '../../../packages/providers/storage.ts';
import { listDocuments, getDocument, listVersions, uploadDocument, retryDocument, retryIndex, restoreDocument, deleteDocument, authorizedFile } from '../../../packages/documents/lifecycle.ts';
import { requestProgress } from '../../../packages/core/request-progress.ts';
import { listConversations, createConversation, getConversation, deleteConversation, ask, getCitation } from '../../../packages/rag/conversations.ts';
const log = pino({ name: 'docground-api', level: config.NODE_ENV === 'test' ? 'silent' : 'info' });
const app = express();
if (process.env.DOCGROUND_SERVE_STATIC === '1') {
    const { mountStaticWeb } = await import('./static-web.ts');
    mountStaticWeb(app);
}
app.disable('x-powered-by');
// All public traffic must pass the single trusted reverse proxy. Direct API port is not exposed in Compose.
if (config.NODE_ENV === 'production')
    app.set('trust proxy', 1);
app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-origin' }, contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'self'"], sandbox: [] } }, frameguard: { action: 'sameorigin' } }));
app.use((req, res, next) => {
    const id = randomUUID();
    res.locals.requestId = id;
    res.setHeader('X-Request-ID', id);
    res.setHeader('Cache-Control', 'private, no-store');
    const started = Date.now();
    const metadata = () => ({ requestId: id, clientRequestId: res.locals.clientRequestId, method: req.method, route: req.route?.path ?? 'unmatched', ms: Date.now() - started });
    res.on('finish', () => log.info({ ...metadata(), status: res.statusCode }, 'Request'));
    res.on('close', () => { if (!res.writableFinished) log.warn({ ...metadata(), event: 'api.client_disconnected' }, 'Client disconnected before response completed'); });
    withTrace({ requestId: id }, next);
});
app.use((req, _res, next) => { if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const origin = req.get('origin');
    if (origin !== new URL(config.APP_URL).origin)
        return next(new AppError(403, 'ORIGIN_REJECTED', 'This request did not originate from the application.'));
} next(); });
const limited = rateLimit({ windowMs: 60000, limit: 180, standardHeaders: 'draft-8', legacyHeaders: false, handler: (_req, _res, next) => next(new AppError(429, 'RATE_LIMIT', 'Too many requests. Try again shortly.', true)) });
app.use('/api', limited);
app.get('/api/health/live', (_req, res) => res.json({ status: 'ok' }));
app.get('/api/health/ready', async (_req, res) => { await pool.query('SELECT 1'); res.json({ status: 'ok' }); });
// Better Auth receives its own unparsed request body.
app.all('/api/auth/{*path}', toNodeHandler(auth));
app.use(express.json({ limit: '64kb' }));
const api = express.Router();
api.use(async (req, res, next) => { const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) }); if (!session)
    throw new AppError(401, 'AUTH_REQUIRED', 'Sign in to continue.'); res.locals.user = session.user; next(); });
const user = (res: Response): string => res.locals.user.id;
const id = (value: unknown) => uuid.parse(value);
api.get('/me', async (_req, res) => { const u = res.locals.user; const workspace = await forUser(u.id, async (tx, ws) => ({ id: ws, ...(await tx.query('SELECT revision FROM docground.workspaces WHERE id=$1', [ws])).rows[0] })); res.json({ user: { id: u.id, name: u.name, email: u.email }, workspace, limits: { uploadBytes: policy.uploadBytes, maxPages: policy.maxPages, maxDocuments: policy.maxDocuments }, layoutEnabled: Boolean(config.AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT) }); });
api.get('/documents', async (_req, res) => res.json(await listDocuments(user(res))));
api.get('/documents/:id', async (req, res) => res.json(await getDocument(user(res), id(req.params.id))));
api.get('/documents/:id/versions', async (req, res) => res.json(await listVersions(user(res), id(req.params.id))));
const fileUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: policy.uploadBytes, files: 1, fields: 0, parts: 2 } }).single('file');
let uploads = 0;
const gate = (req: Request, res: Response, next: NextFunction) => { if (uploads >= (freeHosting ? 1 : 3))
    return next(new AppError(503, 'UPLOAD_BUSY', 'Uploads are busy. Try again shortly.', true)); uploads++; let released = false; const release = () => { if (!released) {
    released = true;
    uploads--;
} }; res.on('finish', release); res.on('close', release); req.setTimeout(180000); next(); };
async function handleUpload(req: Request, res: Response, replaceId?: string) { if (!req.file)
    throw new AppError(400, 'FILE_REQUIRED', 'Choose a PDF to upload.'); const key = id(req.get('Idempotency-Key')); res.status(202).json(await uploadDocument(user(res), req.file, replaceId, key)); }
api.post('/documents', gate, fileUpload, async (req, res) => handleUpload(req, res));
api.post('/documents/:id/versions', gate, fileUpload, async (req, res) => handleUpload(req, res, id(req.params.id)));
api.post('/documents/:id/retry', async (req, res) => res.status(202).json(await retryDocument(user(res), id(req.params.id))));
api.post('/documents/:id/retry-index', async (req,res)=>res.status(202).json(await retryIndex(user(res),id(req.params.id))));
api.post('/documents/:id/restore', async (req, res) => res.json(await restoreDocument(user(res), id(req.params.id))));
api.delete('/documents/:id', async (req, res) => res.status(202).json(await deleteDocument(user(res), id(req.params.id))));
api.get('/documents/:id/file', async (req, res) => {
    const file = await authorizedFile(user(res), id(req.params.id), req.query.versionId === undefined ? undefined : id(req.query.versionId));
    const size = Number(file.size);
    const range = req.get('range');
    let start = 0, end = size - 1;
    if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (!match || (!match[1] && !match[2])) {
            res.set('Content-Range', `bytes */${size}`).status(416).end();
            return;
        }
        if (!match[1]) {
            const suffix = Number(match[2]);
            start = Math.max(0, size - suffix);
        }
        else {
            start = Number(match[1]);
            end = match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
        }
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) {
            res.set('Content-Range', `bytes */${size}`).status(416).end();
            return;
        }
    }
    const blob = await openFile(file.key, start, end - start + 1);
    if (!blob.readableStreamBody)
        throw notFound();
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(file.name).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16))}`, 'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1) });
    if (range)
        res.status(206).set('Content-Range', `bytes ${start}-${end}/${size}`);
    await pipeline(blob.readableStreamBody, res);
});
api.get('/conversations', async (_req, res) => res.json(await listConversations(user(res))));
api.post('/conversations', async (req, res) => { const body = createConversationSchema.parse(req.body); res.status(201).json(await createConversation(user(res), body.documentIds)); });
api.get('/conversations/:id/messages', async (req, res) => res.json(await getConversation(user(res), id(req.params.id))));
api.get('/conversations/:id/requests/:requestId',async(req,res)=>res.json(requestProgress(user(res),id(req.params.id),id(req.params.requestId))));
api.post('/conversations/:id/messages', async (req, res) => {
    const body = askSchema.parse(req.body);
    res.locals.clientRequestId = body.requestId;
    const message = await withTrace({ clientRequestId: body.requestId }, () => ask(user(res), id(req.params.id), body.question, body.requestId));
    if (!res.destroyed) res.json(message);
});
api.delete('/conversations/:id', async (req, res) => { await deleteConversation(user(res), id(req.params.id)); res.status(204).end(); });
api.get('/messages/:id/citations/:citationId', async (req, res) => res.json(await getCitation(user(res), id(req.params.id), id(req.params.citationId))));
api.get('/jobs/:id', async (req, res) => { const jobId = id(req.params.id); const data = await forUser(user(res), async (tx) => { const { rows: [row] } = await tx.query(`SELECT id,kind,status,attempts,last_error AS "errorCode" FROM docground.jobs WHERE id=$1`, [jobId]); if (!row)
    throw notFound(); return row; }); res.json(data); });
app.use('/api/v1', api);
app.use((_req, _res, next) => next(notFound()));
app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent)
        return next(err);
    let e: AppError;
    if (err instanceof AppError)
        e = err;
    else if (err instanceof ZodError)
        e = new AppError(400, 'INVALID_INPUT', 'Please check the request fields.');
    else if (err instanceof multer.MulterError)
        e = new AppError(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400, 'UPLOAD_INVALID', err.code === 'LIMIT_FILE_SIZE' ? `This PDF exceeds the ${policy.uploadBytes / 1024 / 1024} MB limit.` : 'Upload one PDF at a time.');
    else if (err instanceof SyntaxError)
        e = new AppError(400, 'INVALID_JSON', 'Request body is not valid JSON.');
    else {
        e = new AppError(500, 'INTERNAL_ERROR', 'The server could not finish this request. Check the request reference in the API logs and retry.', true);
        log.error({ requestId: res.locals.requestId, errorClass: err instanceof Error ? err.name : 'unknown' }, 'Unhandled request error');
    }
    trace('api.request_failed', { requestId: res.locals.requestId, clientRequestId: res.locals.clientRequestId, status: e.status, code: e.code, retryable: e.retryable });
    if(e.retryAfterMs)res.setHeader('Retry-After',String(Math.ceil(e.retryAfterMs/1000)));
    else if(e.code==='AI_BUSY')res.setHeader('Retry-After','5');
    else if(['AI_CIRCUIT_OPEN','AI_RATE_LIMITED'].includes(e.code))res.setHeader('Retry-After','30');
    res.status(e.status).type('application/problem+json').json(problem(e, res.locals.requestId ?? randomUUID()));
});
requireServices();
await initStorage();
await checkAiSchema();
await pool.query('SELECT 1');
const server = app.listen(config.PORT, config.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1', () => log.info({ port: config.PORT }, 'API ready'));
server.requestTimeout = 180000;
server.headersTimeout = 30000;
server.keepAliveTimeout = 5000;
let closing = false;
function stop() { if (closing)
    return; closing = true; server.close(() => void pool.end()); setTimeout(() => server.closeAllConnections(), 20000).unref(); }
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
