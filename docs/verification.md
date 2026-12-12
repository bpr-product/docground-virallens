# Verification report

Executed in authoring environment:

- Neon project `flat-union-27227865`, PostgreSQL 17.12, vector extension available 0.8.7. Initial 38 SQL initialization statements succeeded. Migration file checksums match the recorded initialization values.
- All nine application tables have forced RLS enabled, confirmed with PostgreSQL catalog queries.
- Isolated Neon SQL fixture checks succeeded: authorized vector/lexical search; suspended version excluded by eligibility predicate; cross-workspace document/chunk reads blocked; cross-workspace references rejected by composite foreign keys; cross-workspace insert rejected by RLS. Test fixtures were rolled back inside a PL/pgSQL subtransaction. This does not validate the complete HTTP authentication path.
- `npm test`: 19 passed, 0 failed (18 prior tests plus OCR citation provenance). Covers normalization, chunk bounds/overlap, table row preservation, empty extraction rejection, rank fusion, lexical query, context budget, source IDs, quotes, missing citations and error contracts.
- `npm run test:parser`: 13 passed, 0 failed on Poppler 25.06.0 and Tesseract 5.5.0. Real synthetic PDFs cover page references, an aligned table with an empty cell, independent prose columns, 26 pages, image-only OCR, mixed pages, a scanned table, an embedded raster plus native heading, malformed PDFs, cancellation and OCR quality gating.
- Strict TypeScript check passed for local-parser, layout, content and native parser tests using installed global Node type definitions. Docker uses Debian-packaged engines; actual image build and tests against its versions are still pending.
- TypeScript compiler `transpileModule` syntax-only check: 32 TS/TSX files, zero syntax errors. This is not full type checking.
- Compose YAML parsed, six services present. Docker runtime is unavailable here.
- Live HTTP acceptance suite is written; it was skipped (no running application/provider credentials). Full integration tests, browser visual verification, broader real-world parser/LLM evaluation, dependency audit, load tests and deployment are unverified.

Blockers: npm registry DNS resolution fails in the authoring container; no installed application packages, so a lockfile, full typecheck and build cannot be produced here. An attempted `npm run typecheck` failed due to missing Node type definitions. A supplementary compiler pass using globally bundled Node types identified literal numeric parameter types in chunking; these were explicitly widened. The remaining missing-dependency diagnostics cannot validate library APIs. Verify with a network-enabled local/CI environment.

No load benchmark, live model response, generalized parser accuracy claim, production security guarantee or demo video is fabricated. The release gates in README remain mandatory.


## Signup and development update

- 23/23 unit tests passed, including four new mocked authentication-client tests: signed-out normalization, same-origin session request, server error propagation and network error propagation. This is not a browser or real Better Auth integration test.
- User confirmed the initial Compose services are running and API readiness returns HTTP 200. Signup resets were reported; the source-level session polling issue has been corrected, but the browser behavior has not been retested.
- Added native frontend/API development workflow with Docker worker/storage. Actual native startup is pending local verification; npm DNS remains unavailable in authoring environment.

## Hosted AI provider migration

- User's actual OpenAI smoke tests returned `401 invalid_api_key`, then `429 credit_balance_exhausted`/`insufficient_quota` after correcting the key. The new provider is Cloudflare Workers AI, with OpenAI retained as an explicit optional configuration.
- 31/31 deterministic tests pass (including 8 new Cloudflare/mock/error tests); 13/13 real native PDF/OCR regression tests pass.
- Strict standalone TypeScript checking of the model registry, Cloudflare REST adapter, error classification, smoke test and its unit tests passed. 39 TS/TSX files passed syntax transpilation. Full dependency-aware typecheck and build still blocked by npm DNS.
- A read-only Neon query with synthetic 1536- and 1024-dimensional vectors returned only the selected 1024-dimensional model, with cosine distance zero for an identical vector. The new dimension migration was not applied to the running development database; apply it locally with the migration script while the old worker is stopped.
- No live Cloudflare requests were performed here: the token remains in the operator's environment. `npm run check:ai` exercises both hosted endpoints without uploading document content.
- Local authenticated HTTP requests and upload behavior were user-confirmed, but live RAG evaluation and public deployment remain pending.

## RidgeLine parser and retrieval diagnostic revision

- Read-only Neon inspection confirmed 137 embedded chunks, zero structured table rows, and layout warnings for all five pages of the active RidgeLine v1 PDF. RF-240 and its price were separated by multiple chunks. No live rows were modified.
- Actual original v1/v2 fixture parsing with v2 yields 91 chunks, 16 complete table rows, no warnings for each. The scanned inspection yields 11 chunks and an expected OCR review warning.
- 43/43 unit and 16/16 native PDF/OCR tests passed; strict standalone parser/layout/tracing typecheck passed; 42 TS/TSX files passed syntax-only transpilation. A read-only synthetic Neon identifier query matched RF-240 and excluded RF-2400 and RF-210.
- Full dependency-aware typecheck, rebuilt Docker worker and new live provider answers remain pending. Detailed local trace event map and re-indexing instructions: `docs/rag-diagnostics.md`.


## Chat reliability and live citation inspection

- Read-only Neon inspection: RidgeLine active index `ready`, 91 chunks/vectors, 16 table rows, zero warnings. Four saved user-tested answers had 20 citations total: 20/20 matching normalized quotations and 20/20 correct pages of active source versions. This checks provenance and the reported facts, not complete semantic accuracy of every possible answer. The broad architecture answer still needs stronger component-interaction coverage.
- The all-document scope includes one partial and one failed document; a clean single-document RidgeLine scope must not display those warnings.
- 62/62 core and chat tests passed (19 newly added), including delayed POST, proxy failure, saved-answer history-read failures, genuine quota errors, safe manual retries, repeated question identity, source deletion, navigation, background polling errors, scope coverage, duplicate in-flight requests and a real loopback connection drop after simulated persistence. 16/16 PDF/OCR parser regressions passed.
- Strict standalone typecheck of dependency-free client/server helper modules and syntax transpilation of the changed integration files passed. Full application typecheck/build and actual browser/Cloudflare QA remain outstanding; dependency installation timed out. No changes to the live database.
- Follow `docs/chat-reliability.md` for local validation.

## Conversation history retention update

- 80/80 core and transport unit tests passed, including six new history tests; 16/16 parser and OCR tests passed.
- TypeScript/TSX transpilation syntax checks passed for 11 changed code files. Full dependency-aware typechecking remains pending on the development machine.
- The invalidation statement was planned with PostgreSQL EXPLAIN on Neon, without ANALYZE or executing writes. Live inspection confirmed active version 3 and zero dependencies on superseded versions. The updated end-to-end lifecycle test is opt-in and has not been executed against the running app.

### Free hosting preparation

- Unit/transport tests: 89 passed (including 9 mocked Supabase transport tests).
- Native PDF/OCR tests: 16 passed.
- Standalone Supabase adapter/check/test TypeScript check: passed.
- Syntax checks of new/changed runtime entry points: passed.
- Live private bucket check, full dependency-aware typecheck, static Next build, Docker build, reviewer schema/role setup, hosted browser smoke, and memory/CPU stress check: pending. The authoring container could not resolve registry.npmjs.org (EAI_AGAIN).


## Consolidated shared-database reviewer release

- 90/90 deterministic tests and 16/16 native PDF/OCR tests executed successfully in the authoring environment. A new mocked storage regression distinguishes missing-object responses from generic failures.
- Node syntax checks of the local credential helper, storage cutover helper, Git scan and hosted smoke script passed. The Git scanner passed against the supplied seven-commit source history and staged release tree. This is not a comprehensive secret audit.
- Live read-only Neon inspection confirmed migration 001–003 checksums match the packaged SQL, all nine application tables enable RLS, and no queued/running jobs at inspection. Four existing documents and six versions remain. A restricted runtime role was created and its metadata/grants checked; its password and actual login remain a local release gate. No documents, versions, conversations or local PDF objects were removed.
- The operator confirmed all three real private Supabase storage checks and prior Cloudflare AI connectivity. Copying existing Azurite files and verifying their hashes requires the operator's local storage, and has not yet run.
- Full typecheck and production build remain blocked here by npm DNS (EAI_AGAIN). Windows PowerShell, live Docker runtime, hosted URL, browser smoke, Render memory/CPU and the deferred acceptance cases remain unverified. No repository push or Render deployment was performed.


## 2026-12-12: hosted baseline and consolidated candidate

The earlier deployment completed on Render Free. The operator confirmed a successful dependency-aware TypeScript/build gate, and a two-account hosted smoke passed signup, ingestion, owner-original access, cross-account denial, cited answers and synthetic fixture cleanup. Subsequent hosted tests confirmed greeting and capability routes, compound inventory, update metadata isolation, and one prompt-injection fixture. Observed tiny-PDF ingest times were 5.8–9.5 s; library answers were about 0.3–0.4 s. These are not stress benchmarks. A calculation failed because the semantic reviewer's nested array was empty; a later flat verdict protocol allowed cited follow-up answers. The operator's manual all-document conversation still failed the exact natural RF-240 quantity follow-up, and comparison with a terminal filename period returned unnecessary clarification. Full acceptance summary for that deployment was not provided.

The consolidated candidate was built from the 1f2ab42 source, retained its exact source and revision protections, and replaces the fragile rewrite path with current-version contextual retrieval and bounded structured calculations. 130/130 deterministic tests and 16/16 native parser/OCR tests passed in the authoring environment. TypeScript syntax checks passed. Dependency installation was unavailable here, so full typecheck/static build and actual hosted acceptance are pending until the installer and deployment run. The historical results above are retained as chronological evidence; older “deployment pending” statements describe earlier stages.

## Engineered release gates

144 deterministic regression tests and 16 native PDF/OCR tests passed in the authoring environment. `npm run test:system:docker` uses a disposable local database; it has not run here. Full dependency-aware typecheck, static build, isolated DB integration, deployment and hosted/visual acceptance remain pending. See `docs/system-design.md` and `docs/release-validation.md`. For actual metrics, use `npm run metrics:review` and the aggregate log analyzer; never present test fixtures as hosted measurements.
