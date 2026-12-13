# Document intelligence workflow and review readiness

## Operational design

The live-development application uses one consistent pipeline rather than special cases for named test files:

1. Authenticate, accept the immutable original PDF, extract native text/OCR with page coordinates, and preserve verified table relationships.
2. Persist readable chunks, then generate embeddings with the configured embedding model. A genuine provider outage leaves an explicitly partial, text-searchable document; a durable recovery job retries missing vectors. No fake vectors.
3. Resolve metadata and document references against the authorized library. Strict, uniquely proven source-row operations need no model call. Other content queries use relevant exact identifiers, lexical search, available compatible vectors, and current cited context.
4. Generate answers, preserve units and known quantities, validate exact quotes, independently review claims, and check revision/source eligibility before publication. Unknown or ambiguous facts are not fabricated.
5. Distinguish extraction uncertainty, semantic-index coverage, query-vector unavailability, generation errors, and application request limits.

## Provider configuration

Keep the deployed defaults and existing server-only credentials:

- `AI_PROVIDER=cloudflare`: default primary transport and BGE-M3 embedding space.
- Existing approved Groq Free/ZDR configuration: Groq generation preferred automatically. Cloudflare generation remains an eligible fallback. Set `DOCGROUND_GENERATION_PREFERENCE=primary` only to restore previous preference.
- `DOCGROUND_EMBEDDING_PROVIDER` is optional and defaults to the original primary. No model or dimension changes occur on this release with unchanged configuration.
- Independent OpenAI embeddings are supported only after the operator explicitly approves provider data handling and potential costs, adds a funded server-side `OPENAI_API_KEY`, and sets `DOCGROUND_EMBEDDING_PROVIDER=openai` plus `DOCGROUND_ALLOW_PAID_EMBEDDINGS=1`. Do not add secrets to Git or chat. This is an explicit provider switch, not an automatic unapproved transfer to another provider.
- The existing library's Retry AI indexing action repairs a partial index or deliberately migrates a previous embedding space in place. Old vectors are cleared only on that explicit operation; source IDs and file version remain unchanged. Text remains searchable. Never combine distances from different model spaces.

Cloudflare 429/code 4006 is an account-side restriction. Application-side routing cannot revoke it. Verify provider availability before representing semantic retrieval as restored; review account quotas in the Cloudflare dashboard. Existing partial documents can be queued for the normal scoped missing-index repair without re-uploading. Do not reset counters, bypass quotas, or switch paid services without approval.

## Review gates

Run the complete repository CI suite before updating main. Deploy exactly the tested commit. Use the synthetic hosted acceptance runner:

```sh
node scripts/reviewer-acceptance.mjs https://docground-review.onrender.com --run
```

The opt-in runner creates two synthetic accounts, generates small native PDFs, tests source-bound retrieval, general questions, file metadata, unsupported requests, current citations, tenant isolation, replacement/deletion, and records semantic coverage separately. It deletes its test conversations and files where possible; synthetic account records may remain. Never run the disposable PostgreSQL integration suite against the hosted database.

A failed semantic-index check is a genuine release limitation even if text-based factual answers pass. A provider outage or partial extraction does not imply every answer is wrong. Full engineering drawing interpretation, arbitrary complex layouts, and exhaustive reasoning over large documents are not guaranteed; detached geometry requires separate validated visual analysis. Use the original PDF and warnings to verify uncertain relationships. The native parser revision applies to new uploads/replacements; existing extracted chunks are not rewritten during vector repair.

## Query quality and latency

The hybrid search pipeline retains authorized candidate sources and exact/pinned evidence. Its second-stage ranking uses term specificity, document affinity and passage quality; it does not hard-filter all other documents or infer a class from a filename. Explicit cross-file/page coverage remains separate. A compact evidence packet preserves every passage's ID, original text, document and page. Every generated claim still passes exact quote validation and independent review. Generation candidates check local provider admission before entering a token-window wait, and only a never-dispatched reservation can be deferred and retried. No token ceilings or billing settings are increased. Under simultaneous provider saturation, queued waiting or a capacity error remains possible. The shared synthetic PDF fixture is validated by the native parser suite; hosted checks report end-to-end latency and semantic coverage separately.

## Topic continuity and typed library operations

Unqualified library listing/counting uses read-only catalog records for either individual or collective ownership language. Content predicates are not discarded to return inventory. An immediately preceding topical discovery may establish the user's requested topic even when no matching source was verified; a follow-up information request uses fresh retrieval and ordinary factual verification, never a presumed file identity or prior unsupported claim. Discovery itself retains exact source validation and independent relevance review; the latter checks the relationship and factual reason rather than asking the PDF to prove a server-owned filename. A negative verdict still prevents publication. Invalidated history and other intervening operations remain boundaries.

## Operation-driven source units

Native table chunks already contain table/row identity and header/cell metadata. The catalog is bounded to 24 parent groups and 120 response rows; every selected group is independently classified as appropriate for an unfiltered enumeration, reread under the same workspace, current-version and revision fence, and checked against its original labeled row text before publication. Split, missing, duplicate, screened or mismatched rows are not represented as a complete group. Oversize results explicitly request a narrower scope. No model-supplied SQL or values are executed. Ordinary factual synthesis uses a flat alias-based claim transport with server-owned quotations, claim-by-claim source validation, independent semantic verdicts and bounded repair. Source passages remain contiguous and version-linked. Discovery uses independent evidence selection on the proposed documents, not automatic acceptance of a weak first reason. Summaries expose actual retrieved and cited coverage, not a claim of full-document comprehension. Free-provider saturation and imperfect PDF extraction remain operating constraints.
