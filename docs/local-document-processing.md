# Local-first document extraction

## Decision

Free local document analysis is the default for DocGround. Poppler and Tesseract are mature open-source utilities; application orchestration, normalized layout, table recovery, chunking, retrieval and APIs remain TypeScript. Docker installs Debian's `poppler-utils`, `tesseract-ocr` and English language data. No cloud document parsing credential is needed. Optional Azure Layout requires explicit configuration; it never silently receives a locally failed document. AI embeddings and answer generation use the configured hosted provider (Cloudflare Workers AI by default) and consume its quota. Neon and local emulated storage have their own resource limits.

## Pipeline

1. Save the supplied PDF to an owner-only, randomly named temporary directory. Validate signature, file-size bound, PDF metadata, encryption and page count. Original persistent storage and lifecycle rules are unchanged.
2. Inspect embedded raster image dimensions and placement using `pdfimages -list`. Parse positioned native text via `pdftotext -tsv` in twelve-page batches. Preserve actual page numbers and word geometry.
3. Render candidate OCR pages using `pdftoppm` at at most 2400 pixels on the longest side. Candidates include sparse, replacement-character and substantial raster pages. Recognize English text with Tesseract TSV. Use confidence and numeric-token quality checks; retain native text when OCR is not a demonstrably better candidate. Mark uncovered or uncertain pages instead of silently claiming complete extraction.
4. Normalize geometry, detect physically aligned table candidates and preserve reading order for prose. Require a plausible textual header and at least two aligned data rows, with a repeated numeric column or conservative text-table alignment and row-key checks. Wrapped non-key cells are associated with the nearest unambiguous row anchor. Preserve empty cells; do not fabricate semantic headers. Ambiguous layouts remain text with a warning rather than asserting header/value associations. Store normalized page coordinates and extraction method in chunk source metadata.
5. Use the existing chunker and embedding pipeline; no database migration is required. OCR provenance appears in server-owned citations and the evidence panel. A document with an OCR or coverage warning is surfaced as partial/review-needed; answers cover available evidence only.
6. Always clean up temporary files. Native commands use no shell, fixed executable/argument choices, reduced child environment, bounded output/time, and cancellation. Compose constrains worker CPU, memory, process count and temporary disk, and drops capabilities. Public deployment requires further parser isolation (especially isolation from database and AI credentials), scanning, monitoring and patching.

## Verified

Native engine tests ran against Poppler 25.06.0 and Tesseract 5.5.0. Fixtures are generated with the checked-in `tests/fixtures/make-layout-fixtures.mjs`; only synthetic data is used. Run `npm run test:parser` after installing native engines. Tests cover digital table, scanned table, page 26, OCR-only document, mixed page types, embedded scan with native heading, malformed files, cancellation, provenance and confidence filtering. Core tests also cover citation behavior. No claim of generalized extraction accuracy is made.

## Limitations and alternatives

- Geometric table recognition is deliberately conservative, not a complete PDF table engine. Borderless and merged/multi-level cells, multi-page continuations, complex text tables, charts and irregular layouts may not be correctly reconstructed. The fallback text may omit structural relationships; verify original source.
- OCR currently uses English data only; language selection, handwriting and other scripts are unvalidated. OCR confidence is a recognition heuristic, not factual correctness. Even high-confidence results may be incorrect. The raster-size heuristic cannot discover every image containing text; do not guarantee full coverage.
- Only real fixture behavior is verified. Docker's package versions, full upload-to-answer processing, provider calls, public deployment and real-world adversarial PDFs need tests. Public readiness also requires stronger isolation and malware scanning.
- Keep the provider boundary so improved open-source layout engines or a separately approved cloud provider can replace this adapter if comparative evaluation supports it. Do not automatically send private content to another provider.
