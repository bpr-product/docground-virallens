# Product specification

Audience: individuals who keep important information in private contracts, policies, manuals and reports. Job: find and verify answers without reading every page. Product promise: source-backed, private, current information; abstain when evidence is insufficient.

## User journeys

- Account: sign up with name/email/password, log in, open personal workspace, sign out. Email verification, recovery and account deletion are deferred and required before general public release.
- Library: upload one or more PDFs (one HTTP request per file); see uploading, queued, extracting, indexing, ready, partial, failed, updating and deleting states. Search by filename, preview an authorized active original, start a chat scoped to a document, retry failed work, replace explicitly or delete with confirmation. Same filenames are independent documents. Restore a suspended old version only by explicit action after failed replacement.
- Chat: all or a selected set of documents; scope fixed per conversation. Ask natural-language questions, including follow-ups. The app retrieves only eligible current versions and displays claims with citation IDs, document/page labels and source quotes. Conflict and clarification states are explicit; missing evidence returns an abstention. Documents still processing are excluded and surfaced to users. Replacement in a selected scope blocks answering rather than silently serving old versions.
- Source: open a citation, confirm it against the server, inspect extracted source context and open original PDF at the page. No unsafe model-generated HTML or arbitrary source links. The original is accessed through an authorized endpoint.
- Lifecycle: immediately revoke access on delete; remove all version files/chunks via durable jobs. The UI shows deleting until purge completes. Keep conversation entries; clear affected answers on replacement and also affected questions/titles on deletion. Invalidated turns are excluded from query-rewriting history. Historical answers from unrelated documents may remain and are not authoritative for new questions.

## Acceptance criteria

Registration works for a new user. Unknown PDFs are ingested. Correct answers point to supporting pages. Unanswerable questions abstain. Unauthorized users cannot read files, chunks, conversations or citations. Updated documents supersede old knowledge. Deletion revokes access and purges active stored data. Document content cannot grant privileges. Table rows retain headers and units where parsing is reliable. Error states explain corrective actions. The product is responsive and operable without developer assistance after configuration.

## Deliberate exclusions

Teams, collaboration, billing, public sharing, arbitrary file formats, autonomous agents, fine-tuning, web search, guaranteed exhaustive document summaries, exact bounding-box highlights and enterprise compliance claims. A real release additionally requires the security and operations gates in README. Design boundaries support extension without rewriting the core lifecycle.
