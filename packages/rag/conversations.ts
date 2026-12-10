import { forUser, lockWorkspace } from '../database/db.ts';
import type { Tx } from '../database/db.ts';
import { consume } from '../database/usage.ts';
import { AppError, conflict, notFound } from '../core/errors.ts';
import { policy } from '../core/policy.ts';
import type { Answer, Citation } from '../core/contracts.ts';
import { embedTexts, draftAnswer, rewriteQuestion, verifyClaims } from '../providers/ai.ts';
import { abstain, validateDraft } from './evidence.ts';
import { retrieve } from './retrieval.ts';
export type Conversation = {
    id: string;
    title: string;
    documentIds: string[] | null;
    createdAt: string;
    updatedAt: string;
};
export type Message = {
    id: string;
    question: string;
    answer: Answer;
    knowledgeRevision: string;
    createdAt: string;
};
const convFields = `id,title,document_ids AS "documentIds",created_at AS "createdAt",updated_at AS "updatedAt"`;
const messageFields = `id,question,answer,knowledge_revision AS "knowledgeRevision",created_at AS "createdAt"`;
async function conversation(tx: Tx, id: string) { const { rows: [c] } = await tx.query<Conversation>(`SELECT ${convFields} FROM docground.conversations WHERE id=$1`, [id]); if (!c)
    throw notFound(); return c; }
export async function createConversation(userId: string, ids: string[] | null) { return forUser(userId, async (tx, ws) => { await lockWorkspace(tx, ws); const scope = ids === null ? null : [...new Set(ids)]; if (scope !== null) {
    if (!scope.length)
        throw new AppError(400, 'EMPTY_SCOPE', 'Choose at least one document or all documents.');
    const result = await tx.query(`SELECT id FROM docground.documents WHERE id=ANY($1::uuid[]) AND status<>'deleting'`, [scope]);
    if (result.rowCount !== scope.length)
        throw notFound();
} const { rows: [c] } = await tx.query<Conversation>(`INSERT INTO docground.conversations(workspace_id,document_ids) VALUES($1,$2) RETURNING ${convFields}`, [ws, scope]); return c!; }); }
export async function listConversations(userId: string) { return forUser(userId, async (tx) => (await tx.query<Conversation>(`SELECT ${convFields} FROM docground.conversations ORDER BY updated_at DESC,id LIMIT 100`)).rows); }
export async function getConversation(userId: string, id: string) { return forUser(userId, async (tx) => { const c = await conversation(tx, id); const { rows } = await tx.query<Message>(`SELECT ${messageFields} FROM docground.messages WHERE conversation_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100`, [id]); return { ...c, messages: rows.reverse() }; }); }
export async function deleteConversation(userId: string, id: string) { return forUser(userId, async (tx, ws) => { await lockWorkspace(tx, ws); const r = await tx.query('DELETE FROM docground.conversations WHERE id=$1', [id]); if (!r.rowCount)
    throw notFound(); }); }
async function prior(tx: Tx, id: string, requestId: string, question: string) { const { rows: [m] } = await tx.query<Message>(`SELECT ${messageFields} FROM docground.messages WHERE conversation_id=$1 AND request_id=$2`, [id, requestId]); if (m && m.question !== question)
    throw conflict('This request identifier has already been used for a different question.'); return m; }
async function scopeState(tx: Tx, scope: string[] | null) { const { rows } = await tx.query<{
    id: string;
    status: string;
    active_version_id: string | null;
}>(`SELECT id,status,active_version_id FROM docground.documents WHERE status<>'deleting' AND ($1::uuid[] IS NULL OR id=ANY($1))`, [scope]); if (scope && rows.length !== scope.length)
    throw conflict('A selected document is no longer available. Start a new conversation.'); return rows; }
export async function ask(userId: string, id: string, question: string, requestId: string): Promise<Message> {
    const start = await forUser(userId, async (tx, ws) => {
        const revision = await lockWorkspace(tx, ws);
        const c = await conversation(tx, id);
        const existing = await prior(tx, id, requestId, question);
        if (existing)
            return { existing, revision, scope: c.documentIds, history: [], ready: 0, partial: false };
        await consume(tx, ws, 'answer', policy.answerRequestsPerHour);
        const docs = await scopeState(tx, c.documentIds);
        if (docs.some(d => d.active_version_id && !['ready', 'partial'].includes(d.status)))
            throw conflict('A document in this conversation is being updated or needs attention. Wait for it to finish, or start a chat with other documents.');
        const history = (await tx.query<{
            question: string;
        }>(`SELECT question FROM docground.messages WHERE conversation_id=$1 ORDER BY created_at DESC,id DESC LIMIT 5`, [id])).rows.reverse().map(r => r.question);
        return { existing: null, revision, scope: c.documentIds, history, ready: docs.filter(d => ['ready', 'partial'].includes(d.status)).length, partial: docs.some(d => d.status !== 'ready') };
    });
    if (start.existing)
        return start.existing;
    let answer: Answer;
    let dependencies: string[] = [];
    if (!start.ready)
        answer = abstain('There are no searchable documents in this conversation yet. Upload a PDF and wait until processing completes.');
    else {
        const query = await rewriteQuestion(question, start.history);
        const [embedding] = await embedTexts([query]);
        if (!embedding)
            throw new AppError(503, 'EMBEDDING_UNAVAILABLE', 'Search is temporarily unavailable.', true);
        const evidence = await forUser(userId, async (tx, ws) => { if (await lockWorkspace(tx, ws) !== start.revision)
            throw conflict('Your documents changed. Please ask again.'); await conversation(tx, id); return retrieve(tx, ws, start.scope, query, embedding); });
        dependencies = [...new Set(evidence.map(e => e.versionId))];
        if (!evidence.length)
            answer = abstain();
        else {
            const draft = await draftAnswer(query, evidence);
            answer = validateDraft(draft, evidence);
            if (answer.claims.length && !(await verifyClaims(draft, evidence)))
                answer = abstain('I found relevant text but could not verify the answer against it. Try a more specific question.');
        }
        if (start.partial && answer.claims.length)
            answer = { ...answer, explanation: [answer.explanation, 'Some documents or pages are not fully searchable; this answer covers available evidence only.'].filter(Boolean).join(' ') };
    }
    return forUser(userId, async (tx, ws) => {
        const revision = await lockWorkspace(tx, ws);
        if (revision !== start.revision)
            throw conflict('Your documents changed while answering. Please ask again.');
        await conversation(tx, id);
        const existing = await prior(tx, id, requestId, question);
        if (existing)
            return existing;
        const { rowCount } = await tx.query(`SELECT v.id FROM docground.versions v JOIN docground.documents d ON d.workspace_id=v.workspace_id AND d.active_version_id=v.id WHERE v.id=ANY($1::uuid[]) AND v.status IN ('ready','partial') AND d.status IN ('ready','partial')`, [dependencies]);
        if (rowCount !== dependencies.length)
            throw conflict('Source information is no longer current. Please ask again.');
        const { rows: [m] } = await tx.query<Message>(`INSERT INTO docground.messages(workspace_id,conversation_id,request_id,question,answer,knowledge_revision) VALUES($1,$2,$3,$4,$5,$6) RETURNING ${messageFields}`, [ws, id, requestId, question, JSON.stringify(answer), revision]);
        if (!m)
            throw new Error('Missing inserted message');
        await tx.query(`INSERT INTO docground.message_dependencies(workspace_id,message_id,version_id) SELECT $1,$2,unnest($3::uuid[]) ON CONFLICT DO NOTHING`, [ws, m.id, dependencies]);
        await tx.query(`UPDATE docground.conversations SET title=CASE WHEN title='New conversation' THEN $2 ELSE title END,updated_at=now() WHERE id=$1`, [id, question.slice(0, 72)]);
        return m;
    });
}
export async function getCitation(userId: string, messageId: string, citationId: string) { return forUser(userId, async (tx) => { const { rows: [m] } = await tx.query<{
    answer: Answer;
}>('SELECT answer FROM docground.messages WHERE id=$1', [messageId]); const citation = m?.answer.citations.find((c: Citation) => c.id === citationId); if (!citation)
    throw notFound(); const { rows: [source] } = await tx.query<{
    content: string;
    source: unknown;
}>(`SELECT c.content,c.source FROM docground.chunks c JOIN docground.versions v ON v.workspace_id=c.workspace_id AND v.id=c.version_id JOIN docground.documents d ON d.workspace_id=v.workspace_id AND d.active_version_id=v.id WHERE c.id=$1 AND d.id=$2 AND v.id=$3 AND d.status IN ('ready','partial') AND v.status IN ('ready','partial')`, [citation.chunkId, citation.documentId, citation.versionId]); if (!source)
    throw notFound(); return { ...citation, ...source }; }); }
