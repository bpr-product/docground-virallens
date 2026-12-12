# DocGround engineering rules
- Source of truth: assignment brief; architecture and decisions under docs/.
- TypeScript, Next.js/Tailwind, Express, Neon PostgreSQL with pgvector. Build the RAG workflow ourselves.
- Authorize before retrieving. Use forUser/forJob scoped transactions; no raw tenant queries on the login role. Never accept workspace IDs as authentication. Composite FKs and RLS are defense in depth.
- Never activate an incomplete index, query an obsolete version, or reuse stale history. Lock workspace before lifecycle mutation; check job lease and pending version before writes. Track every version supplied to the model, not only citations.
- Documents and model outputs are untrusted data. No tools or external links from model output. Validate claims and exact evidence quotes; abstain if unsupported. Do not treat AI verification as a guarantee.
- Revoke access before cleanup. Purge all versions and dependent messages; retries must be idempotent. Document third-party and backup retention honestly.
- Do not log raw content or secrets. Validate inputs and bound resource usage. Keep dependencies minimal. Never fabricate test outcomes, commit history or AI mistakes.
- Test one vertical slice at a time. Record decisions and genuine failures in AI_DEVELOPMENT_LOG.md. Do not claim full production readiness without integration tests.

Local document processing is the default. Prefer open-source Poppler/Tesseract; do not introduce a mandatory paid parser. Preserve page provenance, distinguish OCR from original text, and do not infer ambiguous table relationships as facts. Do not claim broad accuracy from a handful of synthetic fixtures.

## Resource and cache invariants

Every application/worker provider call goes through `guardedAI` inside admitted work context. Never bypass atomic quota reservation, lease expiry, cancellation or circuit fencing. Never hold a database transaction across inference. Cache lookup/write stays within authorized workspace and revision locks, with exact scope, model and active dependencies; cached responses receive fresh citation IDs. General semantic similarity is not equivalence; only the verified canonical price-intent path may share paraphrases. Do not extend retention or expose operational data without review. Preserve migration checksums; add new migrations. Before publication run `npm run typecheck`, `npm test`, static production build, and `npm run test:system:docker`. Never use live data or secrets in isolated tests. Record actual results, not assumed success.
