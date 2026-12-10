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
