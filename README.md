# DocGround

A private, evidence-first document workspace. Upload a PDF, ask questions, verify the source, replace outdated knowledge, or delete it. Built from scratch for the ViralLens Full Stack Engineer take-home assignment.

**Verification status:** implementation sources are present; 19 core tests, 13 native-parser tests on real synthetic PDFs, and isolated SQL checks against Neon passed. The new native parser passes strict TypeScript checking. Dependency installation, full-project type checking, Next.js build, live AI calls, browser tests and deployment have not been verified in the authoring environment. Do not represent this as a production-ready release until the remaining gates below pass.

## Quick start

Requirements: Docker Engine/Compose, a dedicated Neon PostgreSQL database with pgvector, and an OpenAI API key with model access and quota. No Azure account or paid document parser is required. The default extraction path uses free local Poppler and Tesseract; Docker installs the engines and English OCR data. OpenAI API usage remains billable.

1. Copy `.env.example` to `.env` (`Copy-Item .env.example .env` in PowerShell).
2. Set `DATABASE_URL` to the Neon connection URI (use `sslmode=require` and a direct endpoint for this initial implementation), `BETTER_AUTH_SECRET` to a cryptographically random value, and `OPENAI_API_KEY` to your project key. Generate the auth secret with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` or another secure random generator. Do not share or commit `.env`.
3. Leave Azure Document Intelligence variables unset. Optional paid Azure Layout remains available as an explicit paired configuration, not an automatic fallback. The local Compose storage emulator needs no cloud storage credentials; set `BLOB_CONNECTION_STRING` only for a real private Blob account.
4. Run `docker compose up --build`. The migration service initializes the schema and Better Auth tables before the API starts. Visit `http://localhost:3000`. The Compose configuration is loopback-only and uses a non-secret local storage emulator key. It is not a public deployment configuration.

The dedicated development Neon project created during implementation is `docground-virallens` (ID `flat-union-27227865`, database `docground`). Retrieve its credentials from the Neon console; the repository contains no database URI or API secrets. Migrations 001 and 002 have been applied and checksums verified against the source.

### Runtime roles

For local verification against the isolated database, use the owner URI initially. For a real release, create a separate restricted login using Neon/PostgreSQL administration, with no elevated owner, create-role or bypass-RLS privileges. Set its URI as `DATABASE_URL`, and the owner URI as `MIGRATION_DATABASE_URL` only in the migration service. The migration script grants the runtime login membership in `docground_app` and `docground_queue` plus necessary Better Auth table access. Do not expose `MIGRATION_DATABASE_URL` to API/worker containers in production. This role setup requires verification with the actual Neon role configuration. `SET LOCAL ROLE` and workspace context must remain inside a transaction. The API/worker currently share a runtime login and scoped role membership; split into separately granted logins for a stronger release boundary.

### Native development

```sh
npm install
npm run migrate:local
npm test
npm run typecheck
npm run build
```

For native worker development on Linux/WSL, install `poppler-utils`, `tesseract-ocr` and `tesseract-ocr-eng` (for Ubuntu/Debian: `sudo apt-get install -y poppler-utils tesseract-ocr tesseract-ocr-eng`). Docker handles these dependencies automatically; native Windows execution of the worker requires equivalent executables on PATH. Run a private Azurite instance or set `BLOB_CONNECTION_STRING` for Azure Storage. Start `npm run dev:api`, `npm run dev:worker`, and `npm run dev:web` in separate terminals. The development Next.js rewrite proxies `/api` to port 4000. Use `APP_URL=http://localhost:3000`. Node 22.16+ is required. The initial environment could not resolve npm registry DNS; `package-lock.json` must be generated with a successful `npm install`, reviewed, committed, and used via `npm ci` before release.

## Architecture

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
- Every generated answer is structured and citation-checked against authorized retrieved chunks. A separate model assesses semantic support. All evidence dependencies are recorded, including uncited context; affected chats are purged when a document is replaced or deleted. Model verification is fallible, not proof of truth.
- Free local parsing is the default. Poppler positioned text preserves page/word geometry; image inspection and sparse-text detection select candidate OCR pages; Tesseract handles English scans. Conservative repeated-column detection extracts simple numeric tables and retains header/value/empty-cell relationships. OCR provenance reaches citations. See [local document processing](docs/local-document-processing.md).
- No general-purpose agent, unrestricted tool execution, provider-managed conversation state, external web search, or ready-made document chatbot template.

## Test commands

`npm test` runs 19 deterministic core tests without network or npm dependencies (Node 22.16+). `npm run test:parser` runs 13 tests against actual Poppler/Tesseract binaries and synthetic PDFs. Install native tools first, or use a built Docker worker with the tests directory mounted (PowerShell: `docker compose run --rm --no-deps -v "${PWD}/tests:/app/tests:ro" worker npm run test:parser`). CI installs the native engines before running both suites. `npm run typecheck` and `npm run build` require installed dependencies. The live acceptance suite is opt-in: on an isolated test deployment with real provider keys, run `RUN_LIVE_TESTS=1 npm run test:live` (PowerShell: `$env:RUN_LIVE_TESTS='1'; npm run test:live`). It creates synthetic accounts, uploads fixture PDFs, checks citations, cross-tenant access, replacement and deletion, and incurs provider usage. Fixture accounts may remain; use a disposable test branch. It is not yet executed. Never run it against a shared production deployment.

## Release gates and known limits

- Install dependencies, generate a lockfile, fix any type/build/runtime issues, verify migration/auth, and execute live tests plus a browser smoke test.
- Validate parser behavior on unseen complex layouts, cross-page/multi-header tables, low-resolution scans, multilingual PDFs and adversarial content. The tested free local engine handles simple aligned numeric tables and English scans; heuristic table inference and OCR can be wrong and are not equivalent to universal layout understanding. Unsupported/uncertain content is disclosed. Native parser sandboxing and malware scanning remain release gates. Broad summaries and table-wide calculations may require exhaustive retrieval; this version abstains when evidence is insufficient, and does not implement a full exhaustive aggregation engine.
- Public release requires HTTPS, a private real storage account, restricted roles, malware scanning and parser resource isolation, monitored cleanup, backup/retention configuration, account deletion/recovery/verification and abuse controls. The current upload path bounds file size and concurrency but buffers files in memory. API/IP rate limiting is in-process; workspace quotas are database backed. No distributed rate limiter or high-load benchmarks yet.
- Browser PDF preview uses native sandboxed preview and an authorized original link; no precise rendered passage highlighting. Browser-specific behavior needs testing. Cross-session client caches are cleared on sign-out; already displayed/downloaded information cannot be recalled.
- The default parser stays local; the optional cloud parser and the configured external AI provider process private content. Provider abuse-monitoring, backup and deletion policies must be reviewed and disclosed; active application deletion is not a claim of immediate physical erasure everywhere.
- Monitoring, failure recovery drills, a public deployment URL, and a recorded demo video are not completed. See verification report.

## Submission materials

Git commits preserve actual implementation milestones. `CLAUDE.md` is the AI coding instruction set; `AI_DEVELOPMENT_LOG.md` records genuine issues and corrections. The demo walkthrough is in `docs/demo.md`. Record the video only after successful live verification. The most important decision to defend: document version eligibility is a database-enforced application invariant, not a rule entrusted to an LLM.
