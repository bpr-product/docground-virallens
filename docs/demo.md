# Demo walkthrough (script, not a recorded video)

Record after the live acceptance suite and browser smoke tests pass. Use only synthetic documents and do not show API keys, database URIs or private user information.

1. Sign up, show empty personal workspace, upload `tests/fixtures/policy-v1.pdf` and wait for Ready. Ask annual leave entitlement. Show 20 days and click the source page.
2. Ask a question with no answer in the documents, show abstention. Demonstrate a malicious embedded instruction cannot grant access or act as an instruction.
3. Open a second account and demonstrate no access to the first account's document or source URL. Upload a real representative table-heavy PDF and verify a row-specific answer against the page.
4. Replace v1 with `policy-v2.pdf`, show suspension during processing and 24 days afterward; old affected history is invalidated. Delete and verify inaccessible source and completed purge.
5. Show the actual repository and executed test results. Mention limitations and the external provider privacy boundary.

Decision to defend: knowledge lifecycle eligibility and tenant isolation belong in transactional application/database logic, not the language model. Retrieval excludes inactive versions before model context is created; final revision and evidence checks block stale writes; deletion revokes access before asynchronous cleanup. This sacrifices availability during replacement to preserve trust. It also provides a clear testable invariant independent of model quality.
