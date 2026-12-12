# Chat reliability and QA

## Why the error could appear during generation

The previous client combined failures from the conversation history, document list, sidebar and session polling with the answer request's own state. A follow-up history read could fail even after the write succeeded. Development API rewrites also had no explicit proxy timeout; Next.js commonly defaults to 30 seconds. Verified answers can involve multiple sequential provider calls. The exact original browser error is unconfirmed without its network/terminal log.

## Updated request flow

1. The UI creates one client request UUID, sends the question and enters an answering state.
2. The API authenticates the user, checks workspace/document eligibility, performs retrieval and evidence verification, and persists the answer with that request UUID.
3. On a successful POST, the UI reads authorized conversation history and locates the exact UUID and question. It does not display the POST result independently of current history.
4. If the POST response is lost, the UI enters recovery and checks history for roughly two minutes (bounded by both elapsed time and read count). It never automatically resubmits the question. A subsequent explicit retry first checks the same ID. Concurrent submissions of the same authenticated request ID share a single in-process operation; existing database idempotency protects message identity across restarts.
5. A confirmed service error (for example exhausted AI quota or source state changed) shows its real error message; a still-uncertain result says it could not be confirmed. A subsequent history refresh can reconcile a late saved result. Background refresh failures do not replace cached workspace data or masquerade as answer errors.

The Next.js development proxy and Nginx response-read timeout are set to 300 seconds. Provider calls remain individually bounded. Hosting platforms may impose lower timeouts. This is a synchronous API with recovery, not a durable background answer job system. Process restarts or multiple API instances can still require another inference attempt if no answer was committed.

## Apply locally (PowerShell)

Stop the native API and web terminals, extract this update over the current project, then run:

```powershell
npm test
npm run typecheck
```

Start `npm run dev:api` and `npm run dev:web` in separate terminals. Keep the existing Azurite and worker running. No schema migration, AI credential change, worker rebuild or PDF re-upload is required for this revision. `next.config.mjs` changes require a web restart. The Nginx timeout takes effect only when the production proxy is restarted/reloaded.

## Browser acceptance tests

Use a new conversation scoped to the ready RidgeLine v1 PDF only. Its active index should contain 91 chunks and 16 table rows without extraction warnings.

| Test | Expected result |
|---|---|
| Ask the price of RF-240 | INR 1,250 per sheet, page 3 |
| Ask how much ten RF-240 sheets cost before GST | INR 12,500, supported calculation |
| Compare RF-210 and RF-240 | INR 980 vs 1,250; difference INR 270 |
| Ask whether an estimator may approve their own estimate | No; manager approval restriction |
| Ask for the complete architecture and component interactions | Cite the web/API/database/storage/worker, plus supported interaction flow |
| Ask about RidgeLine annual revenue | No unsupported revenue figure |
| Ask a longer architecture question and observe throughout | Pending status only while generating; no red error flash from polling |
| Open the browser Network panel and inspect the answer POST | One POST for the request, no automatic generation retry |
| Open a citation | Correct active document/page and matching quote |
| Start a separate all-document conversation | Accurate partial/unavailable counts when HUSH and assignment are still incomplete |

For a separate isolated QA run, simulate a transient connection problem during generation. Restore connectivity and observe that the UI checks history rather than automatically resending. Do not intentionally exhaust a real provider quota or corrupt the shared database. The unit suite already simulates the error paths and a real dropped loopback connection. Successful retrieval must remain distinct from a transport error or abstention.

Then complete the existing document version replacement, deletion, OCR, prompt-injection, unknown-answer and cross-account access acceptance checks. The `npm run test:live` suite creates synthetic accounts and consumes provider quota; run it only in an isolated test deployment with the documented opt-in setting. A normal `npm test` does not use external providers.

## Backend terminal diagnostics

Correlate `clientRequestId` across `ask.received`, `search.*`, `answer.*`, `ask.persisted`, `ask.committed` and the request completion record. `ask.persisted` is emitted during the write transaction; `ask.committed` confirms the transaction returned successfully. `api.client_disconnected` identifies a response connection that closed early. If `ask.committed` exists after a disconnect, the client can retrieve the same saved message. For a genuine error, inspect `api.request_failed`, the stable error code and server request reference. Do not log tokens, cookies, or full source documents. Local bounded content previews remain opt-in via `DOCGROUND_TRACE_CONTENT=1`; disable for production.

## Verification boundary

62 unit/transport and 16 native parser tests passed in the authoring environment. The full dependency-aware build and the actual browser/hosted AI behavior of this update have not yet been verified. The earlier four live answers and 20 valid stored citations establish progress, not exhaustive application correctness.
