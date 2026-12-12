# Conversation history and document lifecycle

## Problem

Previously, accepting a replacement or deleting a document executed `DELETE FROM docground.conversations` for any explicitly scoped conversation or conversation with a dependency on the affected document. That deleted all of its messages. All-document searches can depend on several versions, even if the final answer cites only one, so this was unnecessarily disruptive.

## Updated contract

- Replacing a document preserves the conversation ID, sidebar entry and original user questions. Affected assistant answers, citations and metadata are replaced with a server-generated `invalidated` marker. The UI offers an explicit Ask again action; it does not automatically regenerate answers.
- Earlier unaffected turns are retained. A conversation explicitly scoped to the changed document is treated conservatively as affected; in other conversations, the first dependency on the changed document establishes a boundary. Later turns may depend on earlier answers through rewriting even when they cite other documents, so their old answers are also cleared.
- The current history supplied to query rewriting starts after the latest invalidation marker. Original prompts retained for display are never reused automatically as conversational context.
- Deletion additionally removes affected user question text and conversation titles, discards affected dependency rows, and removes the deleted document ID from explicit scopes. An empty explicit scope remains empty; it is not converted to all documents. Affected history entries contain only neutral placeholders. Conversation IDs, timestamps and unaffected content remain. Replacement retains dependency lineage until a deletion can scrub the original prompts.
- All changes occur under the authenticated workspace transaction and existing revision lock. The worker still purges all deleted file versions and chunks. Superseded source files and citations remain inaccessible through existing active-version authorization checks.
- The frontend keeps the selected conversation ID, uses revision/epoch-specific cache keys, clears stale source previews, fences pending responses and reloads server-owned history. It does not interpret a source update as a deleted conversation.

## Verification and limitations

The new unit tests cover marker content, invalidation boundaries, parameterization and redacted-request recovery. The invalidation statement was planned with PostgreSQL `EXPLAIN` on Neon without executing changes. This is not a full write-path integration test. The opt-in live acceptance test now checks the same chat before and after replacement, citation revocation, preservation of an unrelated greeting chat, and deletion redaction. Run it only against an isolated development deployment because it creates test accounts, uploads fixtures, calls the AI provider and deletes test documents.

Previously deleted conversations cannot be restored by this update. Historical prompts retained after replacement may include user-entered old values; they are explicitly separated from verified current answers. Invalidation of a dependent suffix is intentionally conservative. Browser tabs may display already-fetched content until their next successful refresh, and downloads, backups, provider retention and development trace logs require their own retention controls. Disable content tracing for production. No schema migration is required: markers use the existing answer JSONB column.

## Manual acceptance

1. Ask RF-240 price in a RidgeLine V1-scoped conversation. Create a separate greeting-only conversation.
2. Replace that document with V2. Check that both sidebar entries still exist and that the original pricing question remains while its old answer and source links are absent. An invalidated message should say Source updated.
3. Open the same pricing conversation and click Ask again. Once the document is Ready, expect 1,450 INR with a citation from the active version. Ask how much ten sheets cost; expect 14,500 INR.
4. Delete a disposable test document. Its affected prompts, titles, answers and citations must no longer contain its content. Its conversation entry may remain with a neutral marker. Unrelated history must survive.
5. Reopen affected chats after a refresh and check the same behavior. Confirm old-version file and old citation endpoints return 404; check the worker's purge completion. Ask a follow-up after invalidation and verify that old values are not reused automatically.
