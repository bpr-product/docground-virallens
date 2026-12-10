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
