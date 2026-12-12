# AI-assisted development log

The user directed production-oriented architecture, explicit requirement coverage, Neon PostgreSQL, a premium responsive UI, systematic testing, no unnecessary environment variables or overengineering, and meaningful Git history. `CLAUDE.md` records the main engineering constraints used during implementation.

## Actual AI-generated issue and correction

During reviewing the AI-generated upload expiry worker, we found a race: the worker read an `uploading` reservation under a database lock, released it, and deleted the blob. An upload acceptance could commit between that read and external deletion, making a newly accepted document point to a missing file. The fix marks the reservation failed with `UPLOAD_EXPIRED` in the fenced transaction *before* removing the object. Acceptance requires `uploading`; therefore, a late acceptance is rejected. Cleanup retries recognize the expired marker. This correction was made from reviewing transaction boundaries, not from inventing an observed production incident. A dedicated concurrent integration test remains required to confirm the full fix.

Another actual issue was identified by the partial TypeScript check: `Object.freeze` preserved literal numeric policy types, causing test calls such as `chunkText(text,100,10)` to be rejected as not assignable to the inferred `2400` parameter. Explicit `number` parameter types fixed the overly narrow interface. Unit tests passed and syntax checks were rerun; full dependency-aware typechecking remains blocked.

## Development record

- Established schema and scoped roles; applied migrations in isolated Neon project.
- Added normalized extraction, table-aware chunks and deterministic citation validation.
- Added durable jobs, version transitions, deletion and lease fencing.
- Implemented hybrid retrieval, structured answer workflow, final revision checks and API.
- Implemented responsive library, auth, scoped chats and source viewer.
- Added actual unit tests, live acceptance test scaffold, deployment composition and documentation; validated Neon RLS using rolled-back fixtures.

No AI failure is represented as a live failure unless it was actually observed; no unexecuted tests are recorded as passing.

## Free-first local extraction revision

Replaced the unverified JavaScript-only parser with a TypeScript-controlled Poppler/Tesseract adapter, using real native tools installed in the authoring environment. Chose native binaries over Tesseract.js for bounded page rendering and direct testing; no extra npm package or cloud extraction credentials. The optional Azure adapter is retained but not used by default.

A new embedded-scan test initially failed because our generated native heading was positioned partly outside the PDF page. Inspection of Tesseract TSV showed four very low-confidence clipped words; the quality gate correctly rejected the OCR pass. Fixed the fixture coordinates rather than weakening the quality threshold, then verified the mixed-content test passed. This is a real test-design error caught during implementation.

19 core tests and 13 native-parser tests pass. Full npm installation and Docker execution remain blocked in this environment.


## Signup state and Windows development

User-reported browser symptom: signup form automatically refreshed/reset, preventing account creation. Source review found that `/me` returned an expected 401 as a query error and was polled every 15 seconds even while signed out. A refetch with no cached data could remount the loading view and reset the form. Fixed by representing a 401 as a successful null session, disabling signed-out polling/focus/reconnect refetches, checking the actual session after a successful authentication response, and preventing duplicate submissions. Also scoped workspace query caches to the workspace ID and removed forced page reload on sign-out. Four dependency-free client tests verify the HTTP/session normalization; browser reproduction and successful signup are still pending. Added a local Compose storage port override, loopback API binding, native API/Next development commands, and extracted workspace UI into its own component. No external provider, database schema, or production lifecycle change.

## Free hosted inference revision

The user reported repeated ingestion failure. A direct test from their worker established a 401 invalid API key, followed by 429 credit balance exhausted after replacing the key. The previous generic embedding error obscured the difference and led to unnecessary retry attempts. Added explicit Cloudflare REST adapter, sanitized error classification, non-retryable auth/quota failures, and operator smoke tests. The embedding schema now supports model-dependent dimensions, and retrieval filters both model and dimensions before comparing vectors. Existing failed pending versions reuse extracted chunks while invalidating any old embeddings. The native generation endpoint is schema-constrained and validated by Zod; the verifier receives de-duplicated evidence to limit quota use. Mock provider tests and real PDF regressions passed, along with a read-only synthetic mixed-vector Neon query. No claim of live Cloudflare success or deployment is made.

## Answer quality revision after live user testing

The user verified Cloudflare connectivity and reported that a narrow SQLite question produced a cited answer, while an assignment question was rejected by semantic verification and a HUSH architecture question abstained. The source documents in their running library were not available for inspection here. Review found that the draft prompt could be read as requiring complete coverage of broad questions, and the retrieval ordering could spend the budget on adjacent chunks before stronger direct hits. The all-or-nothing verifier also discarded the whole answer on one rejected claim. We retained fail-closed verification and added one bounded regeneration attempt that must independently pass both citation and semantic checks, rather than publishing rejected claims. Broad answers are explicitly limited to evidence; simple greetings use fixed non-factual guidance. Filename-aware lexical matching stays within the original workspace/version/model predicates. Original question wording is retained alongside resolved context. Diagnostics record counts and validation stages, never excerpts or user questions. No database migration or re-index is needed. Tests use synthetic excerpts and mocked semantic judgments; live retrieval accuracy, the actual HUSH documents' extraction coverage, and dependency-aware typechecking are unverified. A second attempt can increase latency and consume more inference quota.

## Actual RidgeLine table extraction failure

User testing surfaced abstentions for architecture, RF-240 price and arithmetic, and estimator self-approval. A read-only inspection of Neon showed 137 embedded chunks but zero structured table rows and all-page layout warnings; the SKU and price were separate. The original source explicitly contained the requested facts. Corrected the native geometry parser to preserve aligned text and numeric rows and unambiguous wrapped cells. Added the exact original v1/v2 and OCR PDFs to tests; 43 unit and 16 native parser tests passed. The exact identifier SQL was checked with read-only synthetic data in Neon; no existing records were modified. Added correlated stage-level tracing, opt-in local content previews (never in production), and parser-version-aware resume. Re-index existing documents to apply the parser change. Live model performance with the revised pipeline is not yet verified; no claim that all questions pass is made.


## Chat reliability after live RidgeLine testing

The user reported the generic error appearing while an answer was still being processed. A read-only Neon inspection confirmed the corrected RidgeLine index (91 embedded chunks, 16 structured rows, no warnings). Four saved RidgeLine answers (price, comparison, self-approval, architecture) had 20 citations; all 20 exact normalized quotations matched their stored chunks and their current source versions/page numbers. The conversations searched all documents, including a partial HUSH document and a failed assignment document, explaining the workspace coverage warning. The architecture response was useful but did not fully describe interactions; this is not a complete answer-quality pass.

Source review found that the UI rendered background query failures as answer failures and remounted the workspace on a failed session refresh, while a successful POST followed by a failed history read could also be presented as a failed answer. The Next.js development rewrite uses the framework's default proxy timeout unless configured. A proxy timeout is a plausible contributor, not a proven diagnosis of the user's exact HTTP failure without the original request logs. The revision sets explicit proxy timeouts, separates loading/recovery/actual errors, reconciles an uncertain POST using its existing client request ID in authorized history, coalesces concurrent same-ID requests in a single API process, preserves cached UI during background refresh failures, and clarifies per-scope coverage. Added response-disconnect and post-commit correlation logs. No document records or database schema were modified.

62/62 unit and transport tests and 16/16 native PDF/OCR tests passed; 19 new chat reliability cases include a real loopback socket disconnect after simulated persistence. Strict standalone typechecking of the new client helper and in-flight helper passed, as did syntax transpilation of the changed TS/TSX integration files. Full dependency-aware application typecheck/build and browser behavior remain unverified because npm installation timed out in the authoring environment. This design is bounded recovery for the existing synchronous API, not a durable asynchronous chat queue; a multi-instance deployment may still do duplicate inference work across instances, although durable message identity is unique.

### Library-aware questions
Added deterministic metadata routing, prior-source resolution, bounded per-document discovery and separate library provenance. Tested actual inventory/acceptance timestamp SQL and discovery ranking on the development database using read-only queries and an existing vector, not a fresh model embedding. Synthetic model-response tests cover duplicate matches, fabricated quotes and rejected verification. Live API/browser tests remain pending. No database rows changed.

## 2026-12-11 — Discovery and referential scope regression

- User acceptance showed correct inventory and accepted-upload timestamp, but no verified topical match and a report-specific answer citing unrelated RidgeLine facts. Read-only Neon queries confirmed the answer records and page-one measurement summary.
- Discovery now samples more semantic, stemmed-keyword and opening-page evidence; document groups are interleaved within the existing context budget. Proposal output selects evidence IDs only; original excerpts are server-owned. Independent claim outcomes retain valid matches even when another document fails verification.
- Scope resolution ignores inventory as a referent, stops at failed discovery, clarifies unresolved singular references, honors explicit known filenames within authorized scope, and restricts query rewriting history when a single document is resolved.
- Verification: 74/74 unit/transport tests; 16/16 parser/OCR tests; 8 changed TS files transpile without syntax diagnostics. Read-only Neon SQL test with a stored proxy vector returned the measurement summary. Full dependency-aware typechecking and actual Cloudflare classification/browser acceptance are pending. No live records mutated. Stemming is computed at query time; for larger libraries use an indexed document summary rather than increasing scan costs indefinitely.

## Conversation history retention fix

Live inspection confirmed RidgeLine internal version 3 is active and contains CEDAR-92; versions 1 and 2 are superseded and have no message dependencies. The previous invalidation implementation deleted whole affected conversations. Replaced it with transactionally scoped history invalidation: preserve chat identity and safe earlier history, clear potentially stale assistant replies and source references, retain user prompts on replacement, scrub affected prompts/titles and dependency rows on deletion, and remove invalidated history from query rewriting. The frontend now preserves the selected chat across document mutations and reloads history using a new revision/epoch key. Added regression tests and updated the opt-in live lifecycle scenario. No live rows were modified by the development inspection. PostgreSQL EXPLAIN validated the statement's plan; actual lifecycle execution remains to be verified in the user's app.

### Hosted reviewer deployment preparation

The user explicitly required no billing activation or payment method. An earlier R2 recommendation was incorrect for this constraint (R2 can require billing setup). The revised design uses a private Supabase bucket, an empty Neon reviewer project, Cloudflare AI and a single Render Free Docker web service. The client-only Next.js page is statically exported to avoid a third runtime process; the existing Express authorization path protects all originals. Added immutable Supabase storage transport, private bucket check, bounded range streaming fallback, sanitized failures, separate deployment environment template and synthetic storage connectivity check. The free profile tightens upload/workspace/document/page/chunk limits and connection pool size, and rejects paid AI/layout services. The two Node processes are supervised with graceful termination. No development database, existing object or cloud account settings were changed. Unit/transport 89/89, PDF/OCR 16/16 passed. Standalone storage adapter and smoke test TypeScript check passed with the available Node typings. npm DNS lookup returned EAI_AGAIN, so full application dependency-aware typechecking, Next build, Docker image and actual Render memory/OCR behavior are unverified. The local lockfile must be generated and committed before deploying. The user must keep the review database isolated and configure all credentials privately.


## Consolidated zero-payment reviewer release

User decision: reuse the existing Neon project rather than provision a second database; retain existing data until an explicit deletion request. The existing schema checksums match all three migrations. The restricted runtime principal has no owner or RLS-bypass privileges and switches to existing scoped roles. We changed the deployment plan to checksum-verified opt-in copying of existing originals from Azurite to private Supabase (no local deletion) and require local writers to stop during cutover. A one-pass operator script preserves Git history, scans for obvious credential leaks, generates a runtime-only environment file, and pushes to a dedicated private repository.

A practical failure was detected: a missing Supabase bucket originally surfaced as STORAGE_UNAVAILABLE; the operator used the raw read-only bucket probe to diagnose NoSuchBucket, created the private bucket, and confirmed upload/read/range/delete. The storage adapter now also recognizes specific missing-object error codes for idempotent cutover, with a regression test; a generic HTTP 400 still fails closed.

90 deterministic and 16 native parser/OCR tests passed; the source history and staged release tree passed the basic Git scan. The npm dependency install again failed with EAI_AGAIN; do not claim a full build or hosted deployment. Runtime password generation and local Azurite copying remain on the operator's machine. The hosted smoke is intentionally limited to synthetic accounts and a tiny known-answer fixture; the earlier broader acceptance suite remains deferred.


## Final Git push-protection correction

The local release completed the runtime login, three migration checks, six original PDF checksum verifications, production TypeScript/static build and all 90 deterministic tests. GitHub then rejected the unpublished source because the initial AI-generated Compose/configuration embedded a deterministic Azurite emulator key, which the first credential scanner missed. The key was a local development credential, not a cloud Azure key. Move the emulator configuration to an ignored environment variable, remove the literal from every published ancestor, and extend the credential scanner. Keep the original local history backup offline; preserve commit messages and authors while changing commit hashes. Never bypass push protection. No database rows, cloud credentials or uploaded PDFs are changed by this repair. Hosted verification is still pending.
