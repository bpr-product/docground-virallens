# Conversation intelligence

The semantic planner is an ordinary stage of the document-answer workflow, not a list of repaired user phrases. Exact inventory/capability operations, explicit provenance requests, greetings and the existing safely equivalent SKU-rate fast path stay inexpensive. Content-filtered document selection and other natural-language requests pass through a bounded structured intent plan, even with no searchable PDFs. The prior introduction/session-help phrase patch was removed.

## Execution boundary

1. Authenticate, apply the existing input/request limits, read the authorized current workspace and invalidation-bounded recent conversation.
2. Plan intent, reference, answer mode and search expansion through the shared AI gateway. The model sees the user request, up to eight recent user questions, their reply status and eligible source names, not PDF passages or database IDs. It cannot execute SQL, grant access or choose arbitrary document/version identifiers.
3. Execute a typed operation: conversation, recall, capability, clarification, prior-answer citations, accepted-version metadata, closed library aggregation/sort/filter, document discovery or content RAG.
4. For document content, resolve the reference on the server. Explicit filenames and the selected scope are authoritative. A semantic independent topic does not get pinned to the previous document merely because its wording begins with a follow-up phrase. Add search hints without replacing the original request. Re-read current evidence.
5. Use the requested mode to organize explanation, comparison, analysis, arithmetic, overview or reformulation. Preserve exact source quotations, check all claims and arithmetic, independently review support, and perform at most one draft repair. A broad synthesis may retain only independently approved portions with an explicit coverage qualification; exact totals, comparisons and conflicts cannot be silently reduced to one side.
6. Save verified claims, citations and version dependencies under the existing final revision fence. Conversation roles distinguish source-navigation or aggregate-record replies from a new factual subject. Library extrema and limited lists keep selected subject references separately from the full records that establish the computation.

Conversation-only recall requires a verbatim quote from the selected current user-authored turn. Social responses are explicitly non-document guidance and contain no PDF evidence. A model can still misclassify intent; this is not an adversarial-proof semantic security boundary. Authorization, scope, arithmetic, database values and citations are server-owned. Unknown evidence is not converted into a fabricated answer. Provider/protocol failures remain honest errors rather than invented fallback facts.

## Resource and lifecycle impact

No new services, dependencies, schema migrations or paid provider. The planner consumes the existing per-request call/token budget and global/workspace admission ledger. Its flat structured protocol has one bounded repair on invalid response; quota and provider failures propagate. The original exact-price/cache fast path remains available without an additional planning call. Other independent answer cache keys include the interpretation and resolved retrieval query; contextual answers remain uncached. Existing query-vector caching, TTL, document-revision invalidation and deletion policies continue to apply.

## Evaluation

The normal regression suite covers typed intent validation, current/obsolete references, independent topic changes, user-authored recall, source attribution, deterministic library aggregates (including incomplete records and ties), and partial independently reviewed answers. These are deterministic execution tests, not proof of live model quality.

After the verified release is live, run:

    node scripts/verify-system.mjs https://docground-review.onrender.com --run --conversation

The opt-in conversation probes exercise previously unseen social wording, recall with no PDFs, source attribution, rephrasing, page totals and evidence-backed practical analysis in isolated synthetic accounts, as well as the existing concurrency, cache, calculation, injection, replacement and deletion checks. They use real provider quota; run once, not repeatedly against an exhausted allowance. A failure is a release blocker or explicit limitation, not an excuse to hardcode the expected fixture response. Review actual results and logs before claiming hosted behavior. Synthetic account records may remain; existing user documents are not modified.

This is still a bounded document assistant, not unrestricted general-purpose ChatGPT. External knowledge, arbitrary database queries, arbitrary file actions, exhaustive understanding of incomplete extraction and every possible mixed request are not promised.

## Document selection protocol

The planner uses one typed library-query operation for selecting document sets. Ordinary inventory and metadata-only operations carry no PDF-content predicate and execute against accepted-version library records. The optional content predicate must be a verbatim user-authored span from the current request or an explicitly referenced prior user turn. Before PDF retrieval, a separate bounded semantic check must establish that the span really restricts PDF subject matter; an invalid plan may be repaired once with protocol feedback. A failed relevance search is never converted into a full-library result. Legacy exact inventory fast paths remain, but regex discovery is no longer an execution shortcut. Content-filtered selection currently supports unbounded list/count; unsupported combined operations must be clarified, not silently simplified. The hosted conversation verifier now tests empty and populated inventory with natural wording and typos, then a genuine topic restriction. These tests still require execution against the live model.
