# Reviewer experience and recovery

Research: Adobe Acrobat AI Assistant documentation emphasizes source links, follow-up questions, copy and specific technical requirements; NotebookLM separates source selection and evidence review; ChatPDF uses side-by-side chat and PDF; Nielsen Norman Group recommends actionable errors and visible system status. References:
- https://helpx.adobe.com/acrobat/desktop/use-acrobat-ai/generative-ai-features/ai-get-answers.html
- https://helpx.adobe.com/acrobat/desktop/troubleshoot/performance-issues/generative-ai-errors.html
- https://support.google.com/notebooklm/answer/16179559
- https://www.chatpdf.com/
- https://www.nngroup.com/articles/error-message-guidelines/
- https://www.nngroup.com/articles/visibility-system-status/

## Product changes

Library: exact accepted PDF status, pages with extracted chunks, distinguish OCR advisory from extraction gaps and missing index entries. Explain each stored warning, give appropriate action (retry index, retry processing, replace clearer PDF, upload corrected PDF, restore previous version). A failed upload accepted into storage may be previewed by its authenticated explicit version; suspended/superseded/deleted versions remain inaccessible. Sort existing records by name, size or page count. No extra model calls.

Same-version repair: reuse the existing durable ingest queue, lease and workspace lock. Only a current partial version with missing compatible embeddings can be queued. Active chunks and original PDF stay searchable. Repair cannot overwrite text, replace file or create a version. Coalesce duplicate jobs, cancel on accepted replacement/deletion, retain partial status on failure, and bump knowledge revision after completing the index to fence stale caches. Preserve previous citations because content did not change. Unknown extraction problems still require source review/replacement. OCR-only caution is not an extraction failure. No migration or paid service.

Chat: display actual server stages via bounded, session-scoped in-memory progress telemetry; no fake percentages. Poll while an answer is in flight. It is advisory and process-local; if unavailable, use a neutral working state. Existing durable request-id reconciliation remains authoritative. Capacity wait is actual admission wait. Error recovery preserves the question, provides edit/retry/library actions and a reference. Metadata operation groups render from server-owned claim ranges. Copy includes existing claims and citation numbers/file pages. Suggested next questions use the current verified source identity and result type; they do not predict document content or incur AI until submitted. They fill the composer for editing rather than automatically firing a request.

## What to test

1. Upload a clear PDF, then a scan with unreadable pages. Open processing details; verify OCR and unreadable-page warnings differ.
2. With embedding service unavailable and generation backup enabled, upload a text PDF. Preview and ask using text. Retry indexing from its details; verify same version and citations, automatic capacity retry, complete index after capacity returns.
3. Upload an encrypted/unreadable PDF: view actionable reason; preview accepted original if supported by the browser; correct the file or restore an earlier version.
4. Ask a compound library question; check separate result groups and underlying library records. Ask a PDF question; copy the response and verify source references. Try a suggested follow-up.
5. Confirm real progress stages and capacity waiting; no fake completion. Check cross-tenant preview and repair isolation, delete/replacement invalidation and stale request recovery.

Remaining constraints: local OCR supports English; diagrams/complex layout can be incomplete, provider quota affects latency, no universal coverage guarantee. Actual browser/hosted acceptance is distinct from automated tests.
