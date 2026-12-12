# RidgeLine retrieval diagnosis and local verification

The live Neon inspection was read-only. The original active v1 document had 137 chunks, all embedded, but zero structured table rows: all five pages had layout warnings. RF-240, Roofing sheet B, sheet and 1,250 were split across ordinals 63–66. Keyword matching found RF-240 and pricing context, not the independent price cell. This is an extraction failure before generation, not a missing fact in the source PDF.

The corrected Poppler/Tesseract v2 parser recognizes aligned numeric and text tables, including conservatively joined wrapped cells. It ignores isolated running headers/footers when flagging unresolved tables. The exact RidgeLine v1 and v2 PDFs now produce 91 chunks, 16 structured table rows, and zero extraction warnings in the authoring environment. The image-only inspection produces 11 chunks with an expected OCR review warning. These are parser results, not measurements of live model answer accuracy.

Exact identifier matching uses a parameterized PostgreSQL regex with word boundaries, prioritized ahead of semantic/lexical reciprocal-rank fusion; existing workspace, version, and model eligibility checks remain unchanged. A read-only Neon synthetic query matched RF-240 and its prose reference but excluded RF-2400 and RF-210. Architecture row labels carry the nearby section heading, increasing their search relevance. Self-contained questions skip needless rewriting. Generation and verification instructions now permit supported calculations and explicit role-restriction inferences; unsupported claims still fail closed.

## Apply to an existing installation

1. Stop native API/web and Docker worker, extract the update at the repository root, preserve `.env` and storage volumes.
2. For synthetic test documents only, add `DOCGROUND_TRACE_CONTENT=1` to `.env`. Metadata logs are available regardless of this setting. Content previews are bounded and are disabled in production. Never use preview logging with confidential documents or send unredacted logs to a third party.
3. Run `npm test` and `npm run typecheck` locally. Rebuild the worker and start storage with `npm run dev:infra`. Run `npm run dev:api` and `npm run dev:web` in separate terminals. Watch worker output in a separate terminal: `docker compose -f compose.yaml -f compose.dev.yaml logs -f worker`.
4. In the library, use Replace on the existing RidgeLine v1 and select the same v1 PDF. This creates a new version, invalidates affected old answers, and rebuilds extraction and embeddings. Do not upload a duplicate alongside the original or continue an old chat. Existing ready documents are not automatically modified; pending jobs from the old parser version will re-extract. Other documents processed with v1 also need deliberate re-indexing to benefit from the new parser.
5. Wait for worker event `ingest.completed` and check `status: ready`, `total: 91`, `missing: 0` on the exact v1 fixture (native engine versions may affect counts). `ingest.chunked` should show 16 table rows and the RF-240 chunk should contain its full row and price. Start a fresh chat with only that document selected.
6. Retest the following, checking citations against the original PDF:
   - Explain the system architecture and how components interact (page 1, deployment context page 5).
   - What is the price of RF-240? (INR 1,250 per sheet, page 3).
   - How much do 10 sheets of RF-240 cost before GST? (INR 12,500, page 3).
   - Can an estimator approve their own estimate? (No, only a project manager can approve, pages 2/4).
7. Replace with v2 after successful v1 testing, check RF-240 is INR 1,450 and 10 sheets INR 14,500. Test OCR separately. Disable preview logging and recreate/restart processes before testing private data or deployment.

## Log event map

API: `upload.received` → `upload.validated` → `upload.reserved` → `upload.storage_write.start/done` → `upload.queued`. Request IDs correlate API calls; document/version IDs correlate upload and worker events.

Worker: `ingest.started` → `ingest.storage_read.start/done` → `ingest.extract.start/done` (PDF validation, per-page native/OCR decisions, block and table counts) → `ingest.chunked`/`ingest.chunk` → `ingest.chunks_persisted` → `ingest.embedding_batch.start/done` → `ingest.embeddings_persisted` → `ingest.completed`. Failure events include stable code and retry decision.

Search: `ask.received` → `ask.scope` → `search.rewrite.start/done`/`search.query` → `search.embedding.start/done` → `search.semantic.start/done`, `search.keyword.start/done`, `search.exact_identifier.start/done` → `search.candidates` → `search.evidence` → `ai.draft.start/done` → `answer.draft` → `answer.citation_validation` (and `answer.citation_rejected` if invalid) → `answer.verify.start/done` with per-claim semantic checks → optional `answer.repair_decision` → `rag_answer` → `ask.persisted`. Ranking logs include top candidate IDs, pages, kinds, semantic distance, and counts; the evidence log lists every selected chunk and its alias. Optional local previews show question, resolved query, excerpts, and generated claims, not full vectors or provider secrets.

No database migration or additional dependencies are introduced. No existing records were changed during the investigation. Full dependency-aware typecheck, Docker worker build, real Cloudflare answer generation with the new code, and end-to-end acceptance tests remain release gates.
