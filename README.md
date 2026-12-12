# DocGround

A private, evidence-first document workspace. Upload a PDF, ask questions, verify the source, replace outdated knowledge, or delete it. Built from scratch for the ViralLens Full Stack Engineer take-home assignment.

**Reviewer deployment:** [DocGround](https://docground-review.onrender.com/). The application uses private Supabase storage, Neon PostgreSQL/pgvector, local Poppler/Tesseract extraction, Cloudflare generation/embeddings and optional independently metered Groq generation. See [system design](docs/system-design.md), [provider resilience](docs/provider-resilience.md) and [reviewer experience](docs/product-experience.md). Database migrations 001–005 are additive; the automated suite covers typed operations, tenant fences, grounded citations, cache invalidation, provider isolation and index recovery. Hosted model quality and latency still require actual provider tests. Free quotas are bounded, not an availability guarantee.

**Deploy the zero-payment reviewer version:** [current release guide](DEPLOY_NOW.md).

## Quick start

Requirements: Docker Engine/Compose, a dedicated Neon PostgreSQL database with pgvector, and a Cloudflare Workers AI account ID and API token (or an optional funded OpenAI key). No Azure account or paid document parser is required. The default extraction path uses free local Poppler and Tesseract; Docker installs the engines and English OCR data. Cloudflare Workers AI has a bounded daily free allocation; do not interpret it as unlimited capacity.

1. Copy `.env.example` to `.env` (`Copy-Item .env.example .env` in PowerShell).
2. Set `DATABASE_URL` to the Neon connection URI (use `sslmode=require` and a direct endpoint for this initial implementation), `BETTER_AUTH_SECRET` to a cryptographically random value, and `AI_PROVIDER=cloudflare`, `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` to your Workers AI credentials. Use `AI_PROVIDER=openai` and `OPENAI_API_KEY` only if you explicitly prefer the paid alternative. Generate the auth secret with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` or another secure random generator. Do not share or commit `.env`.
3. Leave Azure Document Intelligence variables unset. Optional paid Azure Layout remains available as an explicit paired configuration, not an automatic fallback. The local Compose emulator needs no cloud storage account. Generate a local key with `node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"` and set `DOCGROUND_LOCAL_STORAGE_KEY` in the ignored `.env`. Set `BLOB_CONNECTION_STRING` only for a real private Blob account.
4. Run `docker compose up --build`. The migration service initializes the schema and Better Auth tables before the API starts. Visit `http://localhost:3000`. The Compose configuration is loopback-only and uses a local storage emulator key provided through the ignored environment file. It is not a public deployment configuration.

The dedicated development Neon project created during implementation is `docground-virallens` (ID `flat-union-27227865`, database `docground`). Retrieve its credentials from the Neon console; the repository contains no database URI or API secrets. Migrations 001–003 were applied to the existing project before this candidate. Migration 003 removes the fixed vector dimension while preserving existing embeddings. Migration 004 adds resource controls and cache tables; migration 005 adds independent provider accounting. Apply pending migrations before deploying a new environment; the hosted reviewer database has already applied 001–005.

### Runtime roles

For local verification against the isolated database, use the owner URI initially. For a real release, create a separate restricted login using Neon/PostgreSQL administration, with no elevated owner, create-role or bypass-RLS privileges. Set its URI as `DATABASE_URL`, and the owner URI as `MIGRATION_DATABASE_URL` only in the migration service. The migration script grants the runtime login membership in `docground_app` and `docground_queue` plus necessary Better Auth table access. Do not expose `MIGRATION_DATABASE_URL` to API/worker containers in production. This role setup requires verification with the actual Neon role configuration. `SET LOCAL ROLE` and workspace context must remain inside a transaction. The API/worker currently share a runtime login and scoped role membership; split into separately granted logins for a stronger release boundary.

### Development in VS Code (Windows)

The frontend and API run independently with hot reload. Keep Azurite and the document worker in Docker so Poppler/Tesseract run in their tested Linux environment. The worker and storage keep using the same Compose project and existing storage volume. Do not run the Compose proxy/API/web and the native API/web simultaneously.

From the repository root in PowerShell:

```powershell
# Stop the existing all-container stack without removing its data.
docker compose stop
npm install
npm run migrate:local
npm run dev:infra
npm test
```

Keep the existing Neon URL and auth secret. Use `APP_URL=http://localhost:3000`, `AI_PROVIDER=cloudflare`, and the Cloudflare credentials. See the migration procedure below for an existing installation. For the local emulator, retain `DOCGROUND_LOCAL_STORAGE_KEY` in `.env` and leave `BLOB_CONNECTION_STRING` unset. In development, the native API defaults to the loopback-only emulator published by `compose.dev.yaml`. The Docker worker still uses the internal storage address. If you already use a real private Blob account, configure the same `BLOB_CONNECTION_STRING` for both processes.

Open separate integrated terminals in VS Code, all in the repository root:

```powershell
# Terminal 1: backend (Express / hot reload)
npm run dev:api
```

```powershell
# Terminal 2: frontend (Next.js / hot reload)
npm run dev:web
```

```powershell
# Terminal 3: follow the document worker
docker compose -f compose.yaml -f compose.dev.yaml logs -f worker
```

Visit `http://localhost:3000` (not a different port or host). Next.js forwards `/api/*` to Express on `127.0.0.1:4000` in development, preserving the browser's same-origin session and request model. The API listens on loopback outside container production mode. Check `http://localhost:3000/api/health/ready` and `http://127.0.0.1:4000/api/health/ready` when diagnosing routing. For signup, keep the form open for at least 20 seconds, switch browser tabs and return, then submit; the mode and typed values should remain. Check the status of `POST /api/auth/sign-up/email` and the subsequent `GET /api/v1/me` in the browser Network tab. Never share request bodies containing passwords or cookie headers.

To stop development, use Ctrl+C in the frontend/API terminals and `docker compose -f compose.yaml -f compose.dev.yaml stop` for infrastructure. To return to the full stack, stop both native processes first and run `docker compose up --build`. Never use `down -v` unless intentionally removing the local file data. Rebuild the worker with `npm run dev:infra` after changing its backend/shared source.

For fully native worker development on Linux/WSL, install `poppler-utils`, `tesseract-ocr` and `tesseract-ocr-eng`, and run `npm run dev:worker` instead of the Docker worker; do not run both unintentionally. Native Windows execution requires equivalent executables on PATH. Use Node 22.16+. Use the committed package-lock.json and `npm ci` for reproducible installs. The complete-release installer preserves the exact unchanged lockfile from the existing reviewed Git commit. `npm run typecheck` and `npm run build` are separate release checks.

## Switching an existing installation to Cloudflare

1. Stop native API/frontend processes (Ctrl+C) and stop the existing worker: `docker compose -f compose.yaml -f compose.dev.yaml stop worker`. Do not remove the storage volume or reset Neon.
2. Update the source, keeping `.env`, `node_modules`, `package-lock.json` and `.git` intact. No new npm dependencies are required.
3. Add `AI_PROVIDER=cloudflare`, `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` to `.env`. Remove the unused OpenAI key. Do not expose credentials in logs or browser code.
4. Run `npm run check:ai` to test both actual model endpoints using only synthetic inputs. Expected output: two embeddings of dimension 1024 and a successful structured JSON generation check.
5. Run `npm run migrate:local` using the owner migration credentials. Migration 003 preserves prior vectors. Then run `npm test`, `npm run typecheck`, `npm run dev:infra` (which rebuilds the worker). To confirm the container's environment, run `docker compose -f compose.yaml -f compose.dev.yaml exec -T worker npm run check:ai`.
6. Restart `npm run dev:api` and `npm run dev:web` in separate terminals. Retry existing failed documents in the library. Saved extracted chunks can be reused; any old-model vectors for a pending version are cleared transactionally and rebuilt. A previously ready document indexed with a different model must be explicitly replaced/re-indexed; mixed-model retrieval is rejected, not silently performed.

The selected models are BGE-M3 (`@cf/baai/bge-m3`, 1024 dimensions) and Llama 3.3 70B Instruct (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`). Embedding requests use the OpenAI-compatible Workers AI endpoint; generation uses the native schema-constrained JSON endpoint, with local Zod validation and the existing evidence-verification pipeline. No automatic cross-provider fallback. Authentication and quota exhaustion are non-retryable until corrected; transient capacity failures use bounded retry. All operational error messages are sanitized. Cloudflare Free has a shared daily quota; public review use must be monitored, and actual model behavior must be tested. Local Azurite is not cloud storage. Private Supabase and free Render deployment are prepared separately; no R2 subscription is needed.

## Architecture

The deployed reviewer configuration uses the static Next.js export served by Express on the same HTTPS origin, plus a supervised ingestion worker in the existing Render Free Docker service. The local Compose arrangement shown below uses a reverse proxy, Next.js, Express, a worker and an Azurite emulator. Production uses Neon and private Supabase object storage instead of local Blob storage. No new infrastructure is needed for this release.

```mermaid
flowchart LR
  Browser --> Proxy
  Proxy --> Web[Next.js + Tailwind]
  Proxy --> API[Express API]
  API --> DB[(Neon PostgreSQL + pgvector)]
  API --> Storage[(Private Blob)]
  Worker[Ingestion worker] --> DB
  Worker --> Storage
  Worker --> Parser[Local Poppler and Tesseract]
  Worker --> Embed[Embedding provider]
  API --> Embed
  API --> LLM[Generation and verification]
```

See [architecture](docs/architecture.md), [product specification](docs/product.md), [API](docs/api.md), [security and operational limits](docs/security.md) and [verification report](docs/verification.md).

### Engineering decisions

- Neon/PostgreSQL is the application source of truth and search index. Vector and lexical retrieval are merged by reciprocal rank fusion. Exact vector search avoids approximate-filter recall loss at the initial corpus size. Benchmark before introducing HNSW.
- Originals are immutable private Blob objects. Version metadata and normalized evidence chunks are relational. Upload reservation and expiry jobs share a transaction; provider writes cannot participate in that transaction, so cleanup is asynchronous.
- Background jobs use PostgreSQL leases, retry backoff, fencing tokens and `SKIP LOCKED`. Worker checkpointing reuses completed embeddings. Queue state and document state share transactional boundaries. This deliberately constrained queue is not a replacement for a full workflow platform.
- Every tenant read/write uses transaction-local RLS context derived from the authenticated account. Composite foreign keys protect source relationships. Only active, indexed document versions are eligible for RAG.
- Replacement suspends the old index once the new file is accepted. A failed replacement stays suspended until retry or explicit restoration. Deletion immediately revokes access, then asynchronously purges all versions and derived data.
- Every generated answer is structured and citation-checked against authorized retrieved chunks. A separate model assesses semantic support. All evidence dependencies are recorded, including uncited context; affected answers and dependent follow-ups are invalidated when a document is replaced or deleted, while safe history and conversation identity remain. Deletion also scrubs affected prompts and titles. Model verification is fallible, not proof of truth.
- Free local parsing is the default. Poppler positioned text preserves page/word geometry; image inspection and sparse-text detection select candidate OCR pages; Tesseract handles English scans. Conservative repeated-column detection extracts supported aligned numeric and text tables, including conservatively recovered wrapped cells and retains header/value/empty-cell relationships. OCR provenance reaches citations. See [local document processing](docs/local-document-processing.md).
- No general-purpose agent, unrestricted tool execution, provider-managed conversation state, external web search, or ready-made document chatbot template.

## Test commands

`npm test` runs deterministic core, authentication-client, answering, Cloudflare, Supabase, history, routing and chat reliability tests without external services or npm dependencies (Node 22.16+). One transport regression uses an ephemeral loopback HTTP server. `npm run test:parser` runs 16 tests against actual Poppler/Tesseract binaries and synthetic PDFs. Install native tools first, or use a built Docker worker with the tests directory mounted (PowerShell: `docker compose run --rm --no-deps -v "${PWD}/tests:/app/tests:ro" worker npm run test:parser`). CI installs the native engines before running both suites. `npm run typecheck` and `npm run build` require installed dependencies. The live acceptance suite is opt-in: on an isolated test deployment with real provider keys, run `RUN_LIVE_TESTS=1 npm run test:live` (PowerShell: `$env:RUN_LIVE_TESTS='1'; npm run test:live`). It creates synthetic accounts, uploads fixture PDFs, checks citations, cross-tenant access, replacement and deletion, and incurs provider usage. Fixture accounts may remain; use a disposable test branch. It is not yet executed. Never run it against a shared production deployment.

## Release gates and known limits

- Install dependencies, generate a lockfile, fix any type/build/runtime issues, verify migration/auth, and execute live tests plus a browser smoke test.
- Validate parser behavior on unseen complex layouts, cross-page/multi-header tables, low-resolution scans, multilingual PDFs and adversarial content. The tested free local engine handles supported aligned numeric and text tables and English scans; heuristic table inference and OCR can be wrong and are not equivalent to universal layout understanding. Unsupported/uncertain content is disclosed. Native parser sandboxing and malware scanning remain release gates. Broad summaries and table-wide calculations may require exhaustive retrieval; this version abstains when evidence is insufficient, and does not implement a full exhaustive aggregation engine.
- Public release requires HTTPS, a private real storage account, restricted roles, malware scanning and parser resource isolation, monitored cleanup, backup/retention configuration, account deletion/recovery/verification and abuse controls. The current upload path bounds file size and concurrency but buffers files in memory. API/IP rate limiting is in-process; workspace quotas are database backed. No distributed rate limiter or high-load benchmarks yet.
- Browser PDF preview uses native sandboxed preview and an authorized original link; no precise rendered passage highlighting. Browser-specific behavior needs testing. Cross-session client caches are cleared on sign-out; already displayed/downloaded information cannot be recalled.
- The default parser stays local; the optional cloud parser and the configured external AI provider process private content. Provider abuse-monitoring, backup and deletion policies must be reviewed and disclosed; active application deletion is not a claim of immediate physical erasure everywhere.
- Monitoring, failure recovery drills, a public deployment URL, and a recorded demo video are not completed. See verification report.

## Submission materials

Git commits preserve actual implementation milestones. `CLAUDE.md` is the AI coding instruction set; `AI_DEVELOPMENT_LOG.md` records genuine issues and corrections. The demo walkthrough is in `docs/demo.md`. Record the video only after successful live verification. The most important decision to defend: document version eligibility is a database-enforced application invariant, not a rule entrusted to an LLM.

### Debugging answer quality

The API emits a content-free JSON event `rag_answer` after the evidence pipeline: retrieved chunk and version counts, partial-coverage flag, validation stage, number of draft attempts, draft claim count and verified claim count. `no_retrieved_chunks` means no eligible context was selected; `model_abstained` means the model declined to answer the available context; `invalid_citations` means the draft did not pass exact citation checks; `unsupported_claims` means semantic verification or conflict preservation failed. `verified_after_repair` is a successful second attempt. Broad overviews may cover only supported facts and are labeled accordingly. At most one repair is attempted; no unsupported draft is shown. Production logs omit questions and excerpts; optional bounded local QA previews require `DOCGROUND_TRACE_CONTENT=1`. A partial document can still have missing extraction coverage, so inspect its library warnings when an answer abstains. Exact greeting messages use deterministic guidance instead of inference.

See [RidgeLine diagnosis, re-indexing procedure and detailed trace event map](docs/rag-diagnostics.md) for the latest parser and retrieval revision.


### Chat reliability

A chat write uses a stable client request ID; the frontend confirms the exact message against authorized conversation history, rather than displaying a possibly stale POST response. If the connection is interrupted, it checks history for a bounded period without automatically repeating generation. An explicit retry first checks the same request ID. In-process concurrent requests with the same authenticated request key share a single operation, and the existing database uniqueness constraint protects persisted message identity across restarts. The development proxy allows up to 300 seconds for a response; upstream hosting limits can still be shorter. Background refresh failures preserve cached UI data. Document coverage messages distinguish partial extraction from unavailable documents within the selected scope. See [chat reliability and QA](docs/chat-reliability.md).

## Library-aware question routing

See [Library routing and production boundaries](docs/library-routing.md) for routes, timestamp semantics, source dependencies, acceptance tests, and scaling constraints. This update requires no new dependency or database migration.

## Zero-payment hosted reviewer deployment

The optional `Dockerfile.render` and `render.yaml` target a single Render Free web service with a static Next.js export, Express API, durable native PDF worker, private Supabase Storage, the existing Neon database and Cloudflare Workers AI. The operator cutover preserves local Azurite data and copies required files to the private bucket. Do not run the local API or worker using Azurite while the same database is serving the cloud deployment. Read [the one-pass release guide](DEPLOY_NOW.md) before creating resources; keep all plans free and never add a payment method. The production profile has stricter resource limits and still requires a real build and hosted smoke test.


## Conversational and evidence release

A follow-up no longer depends on an LLM rewriting the user's question. A server-owned recent verified turn supplies subject and document references. The original question is retained, prior cited chunks are re-read through the current-version retrieval predicate, and old answer text is never sufficient evidence. When a current source proves a single unit rate and the user supplies a compatible quantity, code evaluates the decimal multiplication; compatible named-source prices can likewise be compared directly. General claims still require exact quotations and independent semantic verification. See [release validation](docs/release-validation.md) for the boundaries, checks and remaining risks.
