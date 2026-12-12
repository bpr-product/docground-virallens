# Existing reviewer deployment — engineered release

The free reviewer service already exists at https://docground-review.onrender.com/ and uses `bpr-product/docground-virallens`, main. Do not create another database, bucket or service, rotate credentials, rerun cutover, or reset existing data. The integrated release installer is distributed outside the repository in `DocGround-engineered-release.zip`. From the existing `D:\leap\docground` checkout, with Docker Desktop running:

```powershell
node ..\DocGround-engineered-release\install-engineered-release.mjs --publish --migrate-review
```

It verifies the exact baseline or identical installed candidate, copies only intended changes, runs dependency-aware typecheck, 144 regression tests, static build, disposable PG16/pgvector integration, and credential/history scan. It commits and pushes without force. With the explicit migration flag, it verifies the existing review DB identity, role and original checksums, applies additive 004 and verifies runtime permissions. Owner credentials stay local. Do not deploy unless the installer succeeds. It preserves ignored environment files, data, Git history and existing infrastructure. In Render, manually deploy the new exact commit; check readiness and run the synthetic hosted acceptance test once. See `docs/system-design.md` and `docs/release-validation.md` for limits. No hosted deployment or provider migration has been performed by this source package.

The provisioning instructions below are **historical/recovery-only**, not the current upgrade workflow.
---

# DocGround: one-pass, zero-payment reviewer release

## Already complete

- Existing Neon project `docground-virallens`, database `docground`. On the Free organization. All three migration checksums match the source. A restricted `docground_runtime` login was created with no owner, admin or bypass-RLS privileges; password setup and actual login verification run locally. All nine application tables have RLS. No data was deleted. A second empty Neon project was created earlier but is deliberately not used.
- Cloudflare AI and Supabase private bucket `documents` connectivity were confirmed by the operator. No Azure cloud subscription or R2 billing activation.
- Single free Docker web service: static Next.js export served by Express, separate supervised PDF worker, private Supabase originals, existing Neon metadata/vector index, Cloudflare Workers AI.

## Only remaining operator actions

1. Extract this archive **over** `D:\leap\docground` (not a fresh nested folder). Preserve `.env`, `.env.render.local`, `.git`, `package-lock.json`, and the Azurite volume. Stop the two development terminals (Ctrl+C). Start Docker Desktop. Confirm you want existing PDF originals copied from Azurite into your private Supabase bucket; originals are not deleted. Keep the local worker/API stopped after the cutover, since the shared database cannot safely use two storage backends at once. Do not run `down -v`. If the Supabase secret previously pasted in chat was real rather than a sample, rotate it in Supabase and update `.env.render.local` before continuing.
2. At https://github.com/new create an **empty private** repository `bpr-product/docground-virallens` (no README, license or gitignore). Then run this one command from the project root:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\prepare-release.ps1 -CopyExistingPdfs
```

The explicit flag authorizes copying existing version files to the private cloud bucket. The script installs dependencies, generates/updates the lockfile, runs typecheck and static build, stops the Compose worker/API/web/proxy but keeps storage, generates and verifies the restricted runtime password, checks migration hashes, copies existing originals without overwrites and verifies SHA-256, runs unit tests, prepares a safe-to-upload env file, preserves existing Git history (restores supplied seven-commit bundle only if none exists), scans tracked files and reachable commit text for obvious credential leaks, commits and pushes to the dedicated repository. It stops on a failed check. Git may prompt for authentication or your commit identity. If a native API/worker is running on other ports, stop it too. The script cannot inspect arbitrary local processes or guarantee a complete secret audit. It does not run migrations, remove database rows or delete local files. If a required original is missing, it fails rather than silently deploy broken citations. A missing superseded/expired version may be skipped if it is no longer readable/retryable. If you do NOT want your existing PDFs copied, omit the flag: the script stops when existing records are found; use the local-only delivery or an explicitly approved clean database strategy instead. The user who owns the current workspace can still sign in; new reviewer accounts should be empty.
3. At https://dashboard.render.com choose **New > Web Service**, connect the dedicated GitHub repo (authorize Render for only that repo if prompted), select branch `main`, and set:

| Setting | Value |
|---|---|
| Name | `docground-review` (or an available name) |
| Runtime | Docker |
| Region | Virginia, US East (near existing Neon) |
| Instance type | **Free** |
| Root directory | leave blank (repo root) |
| Dockerfile path | `./Dockerfile.render` |
| Docker build context | `.` |
| Health check path | `/api/health/ready` |
| Auto-deploy | Off initially |
| Environment | import `.env.render.upload` in bulk via Add from .env; if only individual entries are offered, copy the values locally |

Use `.env.render.upload`, NOT `.env.render.local` or `.env`. It contains only runtime secrets/settings, no owner URL. Render supplies `PORT` and `RENDER_EXTERNAL_URL`; do not hardcode the guessed URL in `APP_URL`. Review the cost summary; do not add a card, paid plan, trial, persistent disk, extra worker or database. Deploy. The alternative is **New > Blueprint**, using `render.yaml`; it prompts for the five provider/DB secret values and generates its own auth secret. Only create one service, not both.
4. After Render reports Live, open its real HTTPS URL in a private browser window. Verify UI loads. Run the hosted smoke command once (replace example URL with the actual origin):

```powershell
node scripts/verify-review.mjs https://docground-review.onrender.com
```

It waits for readiness, creates two synthetic accounts, checks empty libraries and unauthenticated access, uploads one tiny fixture, waits for ingestion, verifies original PDF bytes, cross-account PDF and citation isolation, a known 20-day answer, and removes the synthetic document/chat. Accounts may remain. It uses free AI quota; do not run repeatedly if quota is exhausted. This is a release smoke check, not a substitute for the deferred replacement/history/deletion/injection/OCR acceptance tests. Record the demo using `docs/demo.md`. Grant the reviewer access to the private GitHub repo or make it public only after checking the source/history; never publish local PDF data or credential files.

## Important limits

No paid service or automatic upgrade. Keep the provider accounts on Free without a payment method. Render free compute has 512 MB RAM and 0.1 CPU, cold starts, sleeps when idle, an ephemeral filesystem and account-wide quotas; PDF OCR and background job completion are not guaranteed while sleeping. Keep the app for a short reviewer evaluation, not a high-load production system. If Render fails due to quota or resource limits, submit the local one-command Docker option documented in README using an empty/disposable database and local storage, rather than adding billing or running a second worker against the shared hosted database. Build, Docker runtime, actual browser and hosted smoke still require your machine/Render; this environment cannot reach npm's registry. Never treat these as passed without results.

Official docs: https://render.com/docs/free ; https://render.com/docs/web-services ; https://render.com/docs/configure-environment-variables ; https://render.com/docs/blueprint-spec
