# Quality upgrade: grounded answers and evidence inspector

## Release context

The original reviewer release at commit `b47119f` was deployed on Render Free. The operator completed the production typecheck/build, verified copying six existing PDF versions to Supabase, passed 90 deterministic tests, and reported all six hosted smoke checks passing (signup, empty workspaces, ingestion, file and citation isolation, known answer, cleanup). This upgrade is a source patch on top of that release, not a claim that the new version is deployed. It requires no database migration, dependency addition, new provider, or paid service.

## Observed problems and decisions

- The operator's question `what can you do ?` fell into content retrieval. System capability questions now receive a deterministic answer rather than asking a model to search PDFs.
- `what are the fils i have how many files and how many pages of each files ?` failed. Combined inventory requests now route to scoped library records, with count, filename, page count and processing state; unknown page counts remain unknown. Normalization is limited to common library words rather than rewriting document content or identifiers.
- The roof measurement answer repeated a source and surfaced eight claims for an existence question. Prompts now request a concise direct answer; the right-side inspector groups identical citations and associates them with the supported claims. Quote highlighting operates on authorized extracted text, not PDF coordinates. The original PDF view opens the cited page using the browser's page fragment; browser behavior must be checked. All source authorization and current-version checks remain server-side.
- Explicit filenames (including quoted names with spaces) narrow comparison scope; ambiguous or unknown names require clarification. Follow-up references use verified current sources. Broad comparisons and overviews receive document/page diversity in the bounded evidence budget. This does not guarantee exhaustive coverage.
- Explicit supported binary arithmetic is checked using scaled integer arithmetic before publication; wrong equations trigger bounded repair or abstention. This is not a general-purpose numerical reasoning engine or proof that operands came from correct evidence. Citation validation remains mandatory.
- The UI removes duplicated evidence cards from the chat and provides a clickable answer and accessible Answer details action, passage/claim relationships, extracted context, document-page view, metadata records and invalidation handling. Library search/status filtering, batch progress and quicker polling of active processing are included. Mobile uses a full-width evidence view. Actual desktop/mobile browser checks remain necessary.

## Verification

Authoring environment: 101 deterministic tests passed, 16 native PDF/OCR parser tests passed. The new hosted verifier is syntax-checked, not executed against this candidate. Changed TypeScript source was syntax-checked, and the arithmetic helper passed standalone strict checking. Dependency-aware typecheck, static Next production build, Docker build and actual browser QA must pass before considering this release ready. The authoring environment cannot reach npm or GitHub's network endpoints directly. No changes to live records or services were made.

Read-only Render baseline for the previously deployed release, 2026-12-12 08:38–09:02 UTC: sampled memory 134–145 MiB, configured limit 512 MiB; sampled CPU peak about 0.0097 cores against a reported 0.15-core limit. These are light-usage samples, not a stress benchmark or a guaranteed capacity estimate. Cold-start behavior, concurrent requests, ingestion of complex PDFs and memory under load remain unmeasured for this candidate.

## Hosted acceptance after manual deployment

Run once against the actual candidate URL:

```powershell
node scripts/verify-quality.mjs https://docground-review.onrender.com --run
```

The opt-in test uses new synthetic workspaces and documents only. It measures readiness, ingestion and answer timing, checks capability/inventory routes, numeric answers and cross-document comparisons, attempts an embedded prompt injection, attempts cross-tenant reads/mutations, tests replacement and stale-answer invalidation, and checks deletion and cleanup. It consumes provider quota and can leave synthetic test accounts. It does not certify full security or prove physical erasure from backups. If a test fails, retain the failure and investigate before claiming success. Do not run repeated load tests on the Free plan.

Manual QA: ask the exact operator questions, inspect the evidence panel on desktop and narrow mobile view, select a passage, open the cited original page, verify OCR warnings and insufficient evidence, replace a synthetic document while a panel is open, confirm the old answer cannot reopen its source, and confirm the panel closes on Esc. Test unfamiliar long/table-heavy PDFs and different formulations, not only fixtures. Review Render logs and sampled metrics after the candidate is live.


## Hosted quality-run findings and grounding hotfix (2026-12-12)

The operator successfully published `db6aea8` after dependency-aware typecheck, 101/101 deterministic tests, Next static build, and the Git credential scan. Render deployed the candidate. The subsequent hosted quality run verified readiness (347 ms, not a confirmed cold start), isolated signups, capability routing (372 ms), three small-PDF ingestions (5.9, 10.2, 9.7 seconds), compound inventory (354 ms), isolated empty inventory (363 ms), and cross-account access denial. The prompt-injection case failed: the app abstained rather than return the legitimate 125 INR unit price. Later cases were not reached. No wrong injected price was published by that test. This is an availability/grounding failure, not a passing injection-resistance evaluation.

Read-only Render logs identified three retrieved chunks, one generated claim with zero supports in each of two attempts, and rejection by `invalid_claim_shape`. Semantic verification was never reached. Native parsing of the exact generated synthetic PDF produced three distinct text chunks: vendor heading, factual price, and the model-directed instruction. The same logs confirmed that `helloo` and `any updated on the documents ?` incorrectly entered content retrieval.

Changes: tolerate stretched standalone greetings without intercepting document questions; route recognizable library activity questions to accepted version metadata, ordered newest first, with status and upload time. This reports current records, not unseen edits outside the app or a diff since the last visit. Keep activity out of referential document resolution. Conservatively screen strong model-directed override instructions before answering or discovery: keep a contiguous clean prefix when safe, exclude flagged table rows whole, and disclose filtering. Original storage/indexes and citation authorization are unchanged. No content or secrets are added to production logs. This heuristic can miss attacks and omit legitimate content; it is not a complete prompt-injection defense. A legitimate question about screened content may require consulting the original PDF. Preserve exact quote checks and independent semantic verification. For bounded repair of a short direct fact, use a simpler evidence-first flat response instead of repeating an empty-support draft. Never fabricate a support or relax authorization. A failed repair still abstains.

Authoring checks: 109/109 deterministic tests and 16/16 actual native PDF/OCR tests passed. The expanded hosted verifier checks clean price retrieval before the injection case, the exact greeting/activity questions, empty activity isolation, genuine citation quotes and activity after replacement. No new database, migrations, re-indexing or dependencies. Full dependency-aware typecheck and hosted model behavior are still release gates for this patch; direct npm/GitHub network resolution is unavailable in the authoring container. Unit tests use mocked answer providers, not live model inference. Run the expanded hosted verifier once after deploying the new commit. Do not describe this patch as production-certified or claim later lifecycle checks passed before their actual results.
