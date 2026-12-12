# API contracts

Authentication prefix `/api/auth` is owned by Better Auth: email signup/signin, signout, session. Application routes are `/api/v1`. Same-origin cookie auth; mutations require configured Origin. Inputs use Zod and file limits. Requests carry generated `X-Request-ID`; errors use `application/problem+json` with status, code, detail, requestId and retryable. No cross-user resource existence disclosure (404).

| Method | Route | Result |
|---|---|---|
| GET | /me | Session, personal workspace revision, product limits, layout availability |
| GET | /documents | Bounded library (max 100) |
| POST | /documents | Multipart field `file`, UUID `Idempotency-Key`; 202 reservation accepted |
| GET | /documents/:id | Lifecycle, current/pending version and extraction warnings |
| GET | /documents/:id/versions | Version metadata |
| POST | /documents/:id/versions | Same multipart contract; explicit replacement |
| POST | /documents/:id/retry | Retry failed indexing or purge |
| POST | /documents/:id/restore | Explicit restore after a failed replacement |
| DELETE | /documents/:id | 202 revocation and queued purge |
| GET | /documents/:id/file?versionId=UUID | Authorized active original; single range support |
| GET | /conversations | Most recent 100 conversations |
| POST | /conversations | `{documentIds:null}` or a nonempty UUID array, 201 |
| GET | /conversations/:id/messages | Conversation and most recent 100 messages |
| POST | /conversations/:id/messages | `{question,requestId}`; structured answer with claims/citations |
| DELETE | /conversations/:id | 204 |
| GET | /messages/:id/citations/:citationId | Revalidated source and extracted context |
| GET | /jobs/:id | Authorized job metadata |

Health: `/api/health/live`, `/api/health/ready`. Readiness currently checks PostgreSQL; initialization checks storage. A production readiness policy should include operational dependency probes without exposing secrets. Pagination beyond the bounded initial lists is deferred.

Answer states: `answered`, `conflicting_evidence`, `clarification_required`, `insufficient_evidence`, `metadata`, `guidance`, and server-generated `invalidated` history markers. A valid abstention is HTTP 200. Revision changes produce 409. Upload and purge use 202 because work remains asynchronous. Duplicate answer request IDs are checked against the original question; duplicate upload request IDs are checked against checksum and replacement target. In-flight duplicate requests can still perform duplicate provider work before the unique insert/replay fence; rate limits bound exposure. Never replay a write with a different body and the same key.
