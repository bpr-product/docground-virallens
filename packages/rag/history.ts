import type { Tx } from '../database/db.ts';
import type { Answer } from '../core/contracts.ts';
import { trace } from '../core/trace.ts';

export type InvalidationReason = 'replaced' | 'deleted';

export function invalidatedAnswer(reason: InvalidationReason): Answer {
    return {
        status: 'invalidated',
        invalidationReason: reason,
        claims: [],
        citations: [],
        explanation: reason === 'replaced'
            ? 'The source document changed. This answer was cleared so outdated information cannot be reused. Ask again for a current answer.'
            : 'A source document was deleted. The affected question and answer were removed.',
    };
}

/** An invalidated turn is a context boundary, not conversational evidence. */
export function currentHistory<T extends { answer: { status: string } }>(turns: T[]): T[] {
    let start = 0;
    for (let i = 0; i < turns.length; i++) {
        if (turns[i]!.answer.status === 'invalidated') start = i + 1;
    }
    return turns.slice(start);
}

// Executed only inside the authenticated workspace transaction, with its revision
// row locked. Preserve the chat identity and the unaffected prefix. A suffix may
// depend on earlier answers through query rewriting even without direct citations.
// Retain replacement lineage so a later deletion can scrub the original prompts.
export const invalidateHistorySql = `WITH boundary AS (
    SELECT DISTINCT ON (m.conversation_id) m.workspace_id,m.conversation_id,m.created_at,m.id
    FROM docground.messages m
    JOIN docground.conversations c ON c.workspace_id=m.workspace_id AND c.id=m.conversation_id
    WHERE m.workspace_id=$1::uuid
      AND ($3::text='deleted' OR m.answer->>'status' IS DISTINCT FROM 'invalidated')
      AND ($2::uuid=ANY(c.document_ids) OR EXISTS (
          SELECT 1 FROM docground.message_dependencies md
          JOIN docground.versions v ON v.workspace_id=md.workspace_id AND v.id=md.version_id
          WHERE md.workspace_id=m.workspace_id AND md.message_id=m.id AND v.document_id=$2::uuid
      ))
    ORDER BY m.conversation_id,m.created_at,m.id
), invalidated AS (
    UPDATE docground.messages m
    SET answer=$4::jsonb,
        question=CASE WHEN $3::text='deleted' THEN '[Question removed]' ELSE m.question END
    FROM boundary b
    WHERE m.workspace_id=b.workspace_id AND m.conversation_id=b.conversation_id
      AND (m.created_at,m.id)>=(b.created_at,b.id)
      AND ($3::text='deleted' OR m.answer->>'status' IS DISTINCT FROM 'invalidated')
    RETURNING m.id,m.workspace_id,m.conversation_id
), chats AS (
    UPDATE docground.conversations c
    SET title=CASE WHEN $3::text='deleted' THEN 'Conversation (source removed)' ELSE c.title END,
        document_ids=CASE WHEN $3::text='deleted' THEN array_remove(c.document_ids,$2::uuid) ELSE c.document_ids END,
        updated_at=now()
    WHERE c.workspace_id=$1::uuid
      AND (c.id IN (SELECT conversation_id FROM invalidated)
           OR ($3::text='deleted' AND $2::uuid=ANY(c.document_ids)))
    RETURNING c.id
), cleared_dependencies AS (
    DELETE FROM docground.message_dependencies md USING invalidated i
    WHERE $3::text='deleted' AND md.workspace_id=i.workspace_id AND md.message_id=i.id
    RETURNING md.message_id
)
SELECT (SELECT count(*)::int FROM invalidated) AS messages,
       (SELECT count(*)::int FROM chats) AS conversations,
       (SELECT count(*)::int FROM cleared_dependencies) AS removed_dependencies`;

export async function invalidateHistory(tx: Tx, workspaceId: string, documentId: string, reason: InvalidationReason) {
    const { rows: [result] } = await tx.query<{ messages: number; conversations: number; removed_dependencies: number }>(invalidateHistorySql, [workspaceId, documentId, reason, JSON.stringify(invalidatedAnswer(reason))]);
    trace('history.invalidated', { documentId, reason, ...result });
    return result;
}
