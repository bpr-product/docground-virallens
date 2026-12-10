# AI-assisted development log

The user directed production-oriented architecture, explicit requirement coverage, Neon PostgreSQL, a premium responsive UI, systematic testing, no unnecessary environment variables or overengineering, and meaningful Git history. `CLAUDE.md` records the main engineering constraints used during implementation.

## Actual AI-generated issue and correction

During reviewing the AI-generated upload expiry worker, we found a race: the worker read an `uploading` reservation under a database lock, released it, and deleted the blob. An upload acceptance could commit between that read and external deletion, making a newly accepted document point to a missing file. The fix marks the reservation failed with `UPLOAD_EXPIRED` in the fenced transaction *before* removing the object. Acceptance requires `uploading`; therefore, a late acceptance is rejected. Cleanup retries recognize the expired marker. This correction was made from reviewing transaction boundaries, not from inventing an observed production incident. A dedicated concurrent integration test remains required to confirm the full fix.

Another actual issue was identified by the partial TypeScript check: `Object.freeze` preserved literal numeric policy types, causing test calls such as `chunkText(text,100,10)` to be rejected as not assignable to the inferred `2400` parameter. Explicit `number` parameter types fixed the overly narrow interface. Unit tests passed and syntax checks were rerun; full dependency-aware typechecking remains blocked.

## Development record

- Established schema and scoped roles; applied migrations in isolated Neon project.
- Added normalized extraction, table-aware chunks and deterministic citation validation.
- Added durable jobs, version transitions, deletion and lease fencing.
- Implemented hybrid retrieval, structured answer workflow, final revision checks and API.
- Implemented responsive library, auth, scoped chats and source viewer.
- Added actual unit tests, live acceptance test scaffold, deployment composition and documentation; validated Neon RLS using rolled-back fixtures.

No AI failure is represented as a live failure unless it was actually observed; no unexecuted tests are recorded as passing.
