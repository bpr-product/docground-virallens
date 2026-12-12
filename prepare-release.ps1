[CmdletBinding()]
param(
    [string]$RepositoryUrl = 'https://github.com/bpr-product/docground.git',
    [switch]$CopyExistingPdfs,
    [switch]$SkipPush
)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
function Run-Checked([string]$Program, [string[]]$Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program failed (exit $LASTEXITCODE). Resolve the reported error and rerun; deployment was not completed." }
}
if (!(Test-Path '.env') -or !(Test-Path '.env.render.local')) { throw 'Keep the original .env and the working .env.render.local in this folder.' }
if ($RepositoryUrl -notmatch '^https://github\.com/bpr-product/docground(?:-review)?\.git$') { throw 'Use a dedicated DocGround repository owned by bpr-product.' }
$version = (& node --version)
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v(\d+)\.(\d+)\.') { throw 'Node.js 22.16 or newer is required.' }
if ([int]$Matches[1] -lt 22 -or ([int]$Matches[1] -eq 22 -and [int]$Matches[2] -lt 16)) { throw 'Node.js 22.16 or newer is required.' }
Write-Host '1/5 Installing locked dependencies and checking the production build'
Run-Checked npm.cmd @('install','--no-audit','--no-fund')
Run-Checked npm.cmd @('run','typecheck')
$env:DOCGROUND_STATIC_EXPORT = '1'
try { Run-Checked npm.cmd @('run','build') } finally { Remove-Item Env:DOCGROUND_STATIC_EXPORT -ErrorAction SilentlyContinue }
if (!(Test-Path 'apps/web/out/index.html')) { throw 'Static production UI is missing.' }
Write-Host '2/5 Preparing the shared Neon database and private PDF storage'
# Local frontend/API terminals must already be stopped. Do not stop unrelated processes or remove volumes.
Run-Checked docker @('compose','-f','compose.yaml','-f','compose.dev.yaml','stop','worker','api','web','proxy')
if (Get-NetTCPConnection -State Listen -LocalPort 3000,4000 -ErrorAction SilentlyContinue) { throw 'Stop the local DocGround frontend/API on ports 3000 and 4000 (Ctrl+C), then rerun.' }
if ($CopyExistingPdfs) { Run-Checked docker @('compose','-f','compose.yaml','-f','compose.dev.yaml','up','-d','--no-deps','storage') }
Run-Checked node @('scripts/setup-docground-runtime.mjs')
$cutoverArgs = @('--experimental-strip-types','scripts/prepare-review.ts')
if ($CopyExistingPdfs) { $cutoverArgs += '--copy-existing-pdfs' }
Run-Checked node $cutoverArgs
Write-Host '3/5 Running deterministic release checks'
Run-Checked npm.cmd @('test')
Write-Host '4/5 Preserving Git history and preparing a private repository commit'
if (!(Test-Path '.git')) {
    if (!(Test-Path 'release-history.bundle')) { throw 'Missing prior project Git history bundle.' }
    Run-Checked git @('init','-b','main')
    Run-Checked git @('fetch','release-history.bundle','refs/heads/main:refs/remotes/docground-seed/main')
    Run-Checked git @('reset','--mixed','refs/remotes/docground-seed/main')
}
$repoRoot = (& git rev-parse --show-toplevel).Trim().Replace('/','\')
if ($LASTEXITCODE -ne 0 -or $repoRoot -ne $PSScriptRoot) { throw 'Wrong Git repository root.' }
$paths = @('apps','packages','tests','scripts','docs','infrastructure','.github','README.md','CLAUDE.md','AI_DEVELOPMENT_LOG.md','DEPLOY_NOW.md','Dockerfile','Dockerfile.render','compose.yaml','compose.dev.yaml','render.yaml','.gitignore','.dockerignore','.gitattributes','.env.example','.env.render.example','package.json','package-lock.json','tsconfig.json','prepare-release.ps1')
Run-Checked git (@('add','--') + $paths)
Run-Checked node @('scripts/check-release-git.mjs')
& git diff --cached --quiet
$diffExit = $LASTEXITCODE
if ($diffExit -eq 1) { Run-Checked git @('commit','-m','Prepare zero-payment reviewer deployment and verified storage cutover') }
elseif ($diffExit -ne 0) { throw 'Unable to inspect staged changes.' }
Run-Checked node @('scripts/check-release-git.mjs')
Write-Host '5/5 Publishing source (private dedicated repository; no force push)'
if (!$SkipPush) {
    $currentRemote = & git remote get-url docground-review 2>$null
    if ($LASTEXITCODE -eq 0) {
        if ($currentRemote -ne $RepositoryUrl) { throw 'Existing docground-review remote points to a different repository.' }
    } else { Run-Checked git @('remote','add','docground-review',$RepositoryUrl) }
    Run-Checked git @('push','-u','docground-review','HEAD:main')
}
Write-Host 'Release preparation complete. Import .env.render.upload into Render only; NEVER commit/share it.'
Write-Host 'Read DEPLOY_NOW.md for the final free web-service setup and public smoke check.'
Write-Host 'Keep local DocGround API/worker stopped while the cloud service uses the shared database.'
