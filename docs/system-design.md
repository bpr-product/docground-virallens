# System design: bounded, evidence-first document intelligence

## Status and scope

Integrated candidate based on the operator's latest UI commit `e2ded4061614675bd970871ca12915b82412753a`. Existing application, accounts, history, active versions, private originals, embeddings, hosting and lockfile retained. Migration 004 adds only resource-control and cache tables, indexes, policies and a revision-invalidation trigger. Migrations 001–003 are unchanged. No new managed infrastructure or paid provider. Full compilation, isolated PostgreSQL integration and hosted acceptance remain explicit release gates.

## Architecture and request flow

```mermaid
flowchart TD
  U[Next.js reviewer UI] --> A[Express: auth, validation, IP limits]
  A --> W[Workspace request quota and scoped transaction]
  W --> M{Metadata / guidance?}
  M -->|Yes| R[Deterministic records or guidance]
  M -->|No| C[Chat admission: global and per workspace]
  C --> S[Resolve scope and active versions]
  S --> H{Current verified answer cache?}
  H -->|Hit| F[Final revision / dependency fence]
  H -->|Miss| E[Exact query vector cache or embedding]
  E --> D[Hybrid retrieval: vector + FTS + exact identifiers]
  D --> P[Bounded evidence, instruction screening]
  P --> Q{Proven unit rate / calculation?}
  Q -->|Yes| F
  Q -->|No| G[Draft, exact citations, independent review, bounded repair]
  G --> F
  R --> F
  F --> O[Save message, dependencies, optional cache]
  E -. inference .-> X[Shared AI gateway]
  G -. inference .-> X
  J[Durable ingestion queue / parser / OCR] --> K[Bounded embedding batches]
  K --> X
  X --> N[Short PG reservation and settlement transactions]
  X --> B[Existing Cloudflare Workers AI or optional OpenAI]
```

Actual ordering: authenticate and validate; content requests check request-ID recovery before chat admission, then consume the workspace request quota during the scoped snapshot transaction. Metadata/guidance bypass chat admission but still consume the workspace quota. The provider gateway is invoked for every application/worker generation or embedding call; operator connectivity diagnostics are intentionally outside it. API/worker never hold a database transaction open across external inference. Final publication still locks the workspace, compares the revision, verifies active dependencies, checks conversation existence and saves atomically. Idempotency and per-process duplicate request coalescing remain intact.

## Resource limits (free profile defaults)

| Control | Default | Enforcement |
|---|---|---|
| API IP throttle | 180/minute, process-local | Express middleware |
| Workspace requests | 20 answers/hour, 6 uploads/hour | Durable usage buckets |
| Content chat slots | 2 global/provider, 1 per workspace | PostgreSQL expiring leases |
| Concurrent provider calls | 3 global/provider, at most 1 ingestion | Atomic reservations |
| Daily shared AI allowance | 9,000 estimated/reconciled Cloudflare neurons | UTC provider ledger |
| Daily workspace allowance | 4,500 estimated/reconciled neurons | Same atomic transaction |
| Ingestion headroom | 300 neurons protected from chat | Admission budget |
| Per inference work context | 120 seconds, 10 calls, 64,000 estimated input and 8,500 reserved output tokens | AsyncLocalStorage + cancellation/deadline checks |
| Generation call | 16,000 estimated input, up to 3,000 output, combined estimate at most 22,000 | Includes system/user messages, schema and framing |
| Evidence | 10,500 estimated tokens plus existing character and retrieval caps | Whole chunks/rows only |
| Embedding call | max 16 texts, each <=7,800 estimated tokens | Gateway before external call |
| Provider call | 45 seconds, or remaining work deadline | AbortSignal |
| Cache | 15 minutes; 64 entries of each kind/workspace | RLS, expiry, bounded insertion and janitor |
| Free PDF envelope | 25 MiB, 200 pages, 2,500 chunks, 20 documents, 100 MiB per workspace | Existing upload/parser/index limits |
| Native parser subprocess | Linux address-space 384 MiB, CPU timeout, 64 MiB file-size, 64 file descriptors, bounded stdout | prlimit + existing timeout |

Exact provider tokenizer is not bundled. UTF-8-weighted estimates include schema/framing overhead. Reserve worst-case requested output before each call, then reconcile against valid provider-reported input/output usage on success. Missing usage, timeouts, errors and expired leases retain the reservation. Actual reported usage can exceed the estimate; the application budget is not a billing guarantee. Provider quota is account-wide and may include external callers. Rates are model-specific and configurable policy limits are validated; review pricing/model changes before updating the charge function. OpenAI uses a separate milli-token ledger, not a cost estimate. The free profile does not use the paid alternative automatically.

Provider rows serialize reservations across API, worker and overlapping deployments. Admission rejects excess work quickly (no unbounded in-memory queue); callers can retry with a delay. Lease expiry enables crash recovery, not cancellation of a remotely abandoned request. Circuit opens after repeated transient failures or explicit rate/quota/auth/model errors, allows one half-open probe and fences stale successful calls. Worker defers temporary capacity/quota errors without burning ordinary ingest attempts; extraction/embedding checkpoints remain reusable. Metadata, verified cache hits and library navigation do not require a successful AI provider response (content cache hits still use chat admission and workspace request limits).

## Caching without stale or cross-tenant answers

1. Exact answer cache: references a previously verified message rather than copying answer text. Key includes exact question, active source set/status/version/model, original and effective scope, workspace revision, model identity and algorithm version. No cache reuse for contextual follow-ups or non-answered states. Read under the authorized workspace revision lock; require current source dependencies and valid claims/citations. Each new saved message gets fresh citation IDs and dependency rows.
2. Semantic reuse: deliberately narrow, canonical equivalence of an explicit single SKU unit-price question (e.g. “What is the price of RF-240?” / “How much does RF-240 cost?”). One fully searchable selected source, one proven rate and UOM, no qualifiers, ambiguity, instruction contamination or incompatible evidence. A general vector similarity threshold is NOT an answer-equivalence proof. Other questions use exact cache or fresh RAG.
3. Query embeddings: exact derived query/model/scope/revision key within the current conversation; validate vector dimensions and finite, nonzero vector. Avoid redundant embedding calls without caching another copy of the prompt. Ingestion reuses existing completed batches, not a global cross-tenant content cache.
4. Invalidation: replacement, deletion and index publication bump workspace revision. Trigger clears both cache families in the same transaction. Composite workspace/message/conversation FKs cascade on deletion. Expired entries are unreadable immediately and physically swept by the worker; per-workspace limits also prune on write. Provider/algorithm upgrades require key-version change. Optional cache errors roll back only the cache savepoint, not the verified response.

Cache dependency sets include retrieved versions (not just visible citations), intentionally conservative. No cross-workspace reuse. The queue role can delete expired cache rows and read only expiry timestamps, not answers, cache keys or vectors. Expiry sweep is best effort when the free service is awake. Global quota tables store opaque workspace IDs, counts and provider status, no document text or vectors; approximately 14 days of old daily rows retained. Operational logs must not contain source text in production.

## Intelligence improvements

Preserve direct library routing, retrieval of current versions, exact quote verification, independent semantic review, comparison coverage, decimal arithmetic and abstention. Direct price questions with a proven single-source rate can be answered without generative inference. Chained quantities (10, then 25, then 50 units) use current cited unit rates, never the previous total as a rate. Reduce repeated claims and summary verbosity. Do not turn a missing search result into a cited assertion about an entire corpus. Explicit, supported negative facts in a specific report remain admissible. Reject narrow requests to reveal application secrets or override instructions, including deceptive control characters; do not block normal questions about technical topics. Document prompt injection remains untrusted content and is screened before all provider operations that use evidence. This is a defense-in-depth heuristic, not a perfect injection detector.

## Operations and security trade-offs

- One free Render web service supervises API and worker, private Supabase originals, Neon Postgres with pgvector; no Redis, broker or Kubernetes. Existing transaction boundaries, RLS and composite keys remain primary security controls.
- Queue, quota and cache coordination use short durable PG transactions. Exact vector search is reasonable for a bounded library; measure larger collections and model-specific index needs before introducing ANN. No claim of horizontal scale from a two-account probe.
- The API and worker currently share a restricted runtime login with two scoped roles; a stronger production separation uses distinct logins/services. Application code is trusted to assign workspace context correctly. No public metrics endpoint or admin console.
- Linux parser limits and stripped subprocess environment reduce damage, but do not provide a malicious-file sandbox. Free 512 MiB hosting can still OOM during difficult PDFs. Separate hardened parser workers, memory isolation, malware scanning, multilingual/complex-table extraction and backpressure at the load balancer are future work.
- TLS, same-origin cookies, request validation, tenant RLS, active-version fences, history redaction and logical revocation remain unchanged. Account recovery, account deletion workflow, provider-side retention, physical backup erasure, distributed IP abuse protection, alerting and representative load/penetration testing remain explicit limits.

## Verification and measurement

- `npm run typecheck`, `npm test`, `npm run build`: release gates. Candidate authored with no new npm dependencies. All 144 deterministic tests and 16 native PDF/OCR tests passed in authoring environment. Full dependency-aware build cannot be claimed until run on operator machine or CI.
- `npm run test:system:docker`: creates its own local disposable PG16/pgvector container, migrates 001–004, exercises actual PostgreSQL atomic reservations, RLS, expiry and revision fences, then removes only its own test container. Does not touch the live database. CI runs the equivalent gate with a service container. This integration suite has not been executed in the authoring environment (Docker unavailable). Do not deploy without passing it.
- `npm run check:schema -- --pre` and `--post`: operator-only, requires explicit verified review environment. The integrated installer checks the old three migration hashes and runtime role, applies migration 004 using the owner URL only locally, verifies the new schema under the restricted login. Never upload owner URL to Render.
- `node scripts/verify-system.mjs https://docground-review.onrender.com --run`: after deployment, synthetic two-reviewer acceptance, bounded burst, price/cache scenarios, follow-ups, abstention, prompt override, replacement and deletion. Uses actual provider quota; do not repeatedly run against exhausted free allowance. Existing `verify-quality.mjs` still covers broader quality cases. Synthetic accounts may remain. This is a small acceptance probe, not a load certification. Inspect logs to establish actual cache hits.
- `npm run metrics:review`: local aggregate ledger, reported versus estimated usage, current circuit, in-flight counts and job status. Run in existing `.env.render.local`; no document names/content or workspace IDs printed. Report application estimate, compare actual provider dashboard.
- `node scripts/analyze-system-logs.mjs <application-jsonl>`: aggregate stage p50/p95/p99, cache hits, reported usage and failures. Report sample counts and time window. Do not present synthetic test values as measured hosted latency.

## Release acceptance

Preserve existing UI and records. Local deterministic, typecheck, static build, isolated migration/system suite and tracked-file/history scan must pass before publishing. Apply additive migration to existing reviewer DB only after local gates, then deploy the exact new Git commit in Render. Verify readiness, login, library, a fresh synthetic PDF, citations, contextual arithmetic, invalidation, two-account isolation and error behavior. Record real results and demo. Avoid unnecessary redeploys, migrations or repeated quota-consuming acceptance tests. Do not claim production readiness or universal correctness from static tests.
