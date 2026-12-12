# Engineered release validation — 2026-12-12

Baseline: `e2ded4061614675bd970871ca12915b82412753a` (latest supplied UI source archive). Original source files retained; dependency lockfile and prior three migrations unchanged. One additive migration is required. No production data or hosting settings modified by the authoring environment.

| Gate | Evidence |
|---|---|
| Deterministic regression | 144 passed, including original 130 and 14 new resource/cache/intelligence cases |
| PDF/OCR parser | 16 passed, including free-hosting Linux resource controls |
| TypeScript/TSX syntax | 75 files transpile-checked without syntax errors; full typecheck must run with installed dependencies |
| Snapshot release scan | Passed on synthetic Git baseline + exact 42 changed paths; real operator history/credential scan still required |
| Full TypeScript/build | Pending; npm registry inaccessible in authoring environment |
| PostgreSQL migration/integration | Pending; no Docker/PostgreSQL in authoring environment; disposable runner and CI added |
| Hosted acceptance and visual UI | Pending; must run after successful deployment |

Use the one-command engineered installer for gated build, DB integration, publication and optional review migration. Then deploy the exact commit and run `node scripts/verify-system.mjs https://docground-review.onrender.com --run`. Retain actual terminal evidence, check live logs and record a short reviewer demo. Do not claim live capacity from deterministic tests or a synthetic two-account probe. Full design, limits and verification instructions: [system design](system-design.md).

## Historical consolidated release notes

The following material describes the prior release, not the new candidate's verification status.

# Consolidated conversational grounding release

Candidate based on reviewed Git commit `1f2ab4223dcfd4ba81da7f6a6166af9054ebe6ec`. The previous live service remains unchanged until this candidate is deployed. No new dependencies, infrastructure, database migration, credentials or re-indexing.

## One conversation flow

1. Authenticate, lock workspace revision, read conversation, current document states and bounded recent history inside a tenant-scoped transaction.
2. Route genuine application metadata and social messages deterministically. A metadata answer is a library record, not a PDF citation.
3. Resolve an explicit filename, unambiguous document alias or a genuine reference to the most recent eligible verified turn. A failed or invalidated content turn cannot silently become an older unrelated subject. Named/selected scopes never escape the authenticated library or explicit conversation scope.
4. Retain the current question and augment its retrieval query with bounded reference context. Re-read prior cited chunk IDs only through the same active-version/tenant/model predicate as ordinary retrieval. Rank semantic, lexical, exact identifiers, and these verified current reference chunks. Apply bounded per-document or per-page coverage for comparisons and summaries.
5. Screen high-confidence model-directed instructions. For a strictly supported quantity × unit-rate operation, prove the rate and UOM from current cited source text and the quantity from the user's question, then use decimal arithmetic in code. For a named price comparison, require one compatible listed rate for every requested document. No conversion or invented operands. Otherwise generate a cited draft, check exact quotations and server-owned provenance, verify arithmetic equations where supported, and independently review every factual claim. Malformed or incomplete responses receive bounded repair; reject unsupported output. Prior answer text is context, never sufficient evidence.
6. Recheck workspace revision and active-version eligibility before saving the answer and every retrieved version dependency. Replacement or deletion invalidates affected history; deletion clears derived references and queues original/index cleanup. Client cache keys and source inspection remain scoped to the current account and revision.

## Verification evidence

- Prior live baseline: 115 deterministic tests passed on operator machine; service live, core metadata and injection fixture checked. User's manual UI reproduction: guidance, metadata, overview and 1,450 INR rate correct; natural follow-up clarification incorrect. The comparison test also returned clarification with sentence punctuation. These are the regressions addressed here, not claims that the earlier release passed all tests.
- Candidate: 130 deterministic tests and 16 native PDF/OCR tests passed. TypeScript parser-only checks passed. No provider secrets, network access to npm or live candidate backend were available in the authoring environment; full dependency-aware typecheck, production build, real model/hosted acceptance and visual browser checks are release gates, not claimed results.
- Expanded hosted runner uses fresh synthetic accounts, tests metadata and greetings, separate-account access, plain and malicious-document pricing, exact follow-up arithmetic, cross-document comparison, old citation revocation, replacement/deletion and a real table-heavy all-document conversation matching the manual UI reproduction. Independent scenarios continue after a failure; cleanup is scoped to created test documents and chats. Synthetic accounts may remain. The test uses the existing free AI quota. It is not a load or penetration test.

## Reviewer UI walkthrough

Use a fresh account and synthetic fixtures in `tests/fixtures`. Upload `policy-v1.pdf` and `ridgeline-v2.pdf`. Verify file counts, page counts, local upload dates and processing labels. Ask about RidgeLine, then RF-240, then “What would 10 units of that product cost?” Expect the current V2 rate of 1,450 INR per sheet and 14,500 INR total. Click a numbered source marker to inspect its quote and open page 3 of the original. Compare known named documents, including a trailing period; do not expect an answer unsupported by both requested sources. Ask an unknown fact and expect abstention. Replace the synthetic policy and verify old citations/history are unavailable; then delete it. Repeat evidence opening at desktop/mobile widths.

## Boundaries

The deterministic price path recognizes explicit structured unit-price rows or explicit declarative per-unit price sentences with proven item, amount and UOM. It is not a general SQL/financial calculation engine; unsupported rates, quantities, conversions, tax or discount requests, multiple items, OCR uncertainty, and conflicting retrieved rates fall back to evidence-verified RAG or clarification. Other summaries are bounded by retrieved evidence and extraction coverage. This is a production-oriented first release, not a guarantee of arbitrary-document accuracy or a universal injection defense. Exact PDF page navigation and extracted-context highlighting are implemented; PDF-coordinate overlay highlighting is not. Existing 512 MiB free compute limits, cold starts, daily AI quota, bounded parsing, provider privacy/retention, backups and lack of a malicious-PDF sandbox remain real operational constraints. Read `security.md` for the trust model.
