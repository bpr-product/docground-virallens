// Fail-closed path and basic credential-pattern scan. Not a complete secret audit.
import { spawnSync } from 'node:child_process';
const git = args => {
    const result = spawnSync('git', args, {encoding:'utf8', maxBuffer:32*1024*1024});
    if(result.status!==0) throw new Error('Git inspection failed');
    return result.stdout;
};
const allowed = path => {
    if (/^(?:\.env\.example|\.env\.render\.example)$/.test(path)) return true;
    if (/(^|\/)\.env(?:\.|$)|(^|\/)(node_modules|\.next|out)(\/|$)|\.(?:zip|bundle|pem|pfx|key|sqlite|db|bak)$/i.test(path)) return false;
    if (/\.pdf$/i.test(path)) return /^tests\/fixtures\/(?:layout-(?:columns|hybrid|long|mixed|scan|scanned-table|table)|policy-v[12]|supplier|ridgeline-(?:ocr|v1|v2))\.pdf$/.test(path);
    return /^(?:apps\/|packages\/|tests\/|scripts\/|docs\/|infrastructure\/|\.github\/|README\.md$|CLAUDE\.md$|AI_DEVELOPMENT_LOG\.md$|DEPLOY_NOW\.md$|Dockerfile(?:\.render)?$|compose(?:\.dev)?\.yaml$|render\.yaml$|\.dockerignore$|\.gitignore$|\.gitattributes$|package(?:-lock)?\.json$|tsconfig\.json$|prepare-release\.ps1$)/.test(path);
};
try {
    const staged = git(['ls-files','-z']).split('\0').filter(Boolean);
    const history = git(['rev-list','--objects','HEAD']).split('\n').map(line=>line.match(/^[a-f0-9]+ (.+)$/)?.[1]).filter(Boolean);
    // Tree entries appear in rev-list, so allow the known source directories.
    const bad = [...new Set([...staged,...history])].filter(p=>!allowed(p) && !/^(?:apps|packages|tests|scripts|docs|infrastructure|\.github)(?:\/[^.][^/]*)*$/.test(p));
    const forbidden = [...new Set([...staged,...history])].filter(p=>!allowed(p) && (/(^|\/)\.env(?:\.|$)|\.(?:pdf|zip|bundle|pem|pfx|key|sqlite|db|bak)$/i.test(p)));
    if(bad.length || forbidden.length || staged.some(p=>!allowed(p))) throw new Error('Unexpected tracked files or historical objects. Review repository before publishing.');
    // Use only actual local secret values, never put them into command arguments or print them.
    const { readFileSync } = await import('node:fs');
    const { parseEnv } = await import('node:util');
    const vars = ['.env','.env.render.local'].flatMap(file=>{try{return Object.entries(parseEnv(readFileSync(file,'utf8')))}catch{return []}});
    const secretValues = new Set();
    for (const [name,value] of vars) {
        if (!value) continue;
        if (/^(?:DATABASE_URL|MIGRATION_DATABASE_URL)$/.test(name)) {
            try {const url=new URL(value);const pw=decodeURIComponent(url.password);if(pw.length>=12 && !/placeholder|password|replace/i.test(pw)) secretValues.add(pw);} catch {}
        } else if (/SECRET|TOKEN|API_KEY|INTELLIGENCE_KEY|LOCAL_STORAGE_KEY/.test(name) && value.length>=16 && !/replace|your-|placeholder|example|fake|sample/i.test(value)) secretValues.add(value);
    }
    const list = git(['rev-list','HEAD']).trim().split('\n').filter(Boolean);
    // Scan only text files, not synthetic fixture PDFs. Check current index and all reachable commits.
    const patterns = [/(?:AccountKey=|AZURITE_ACCOUNTS:\s*[^\s:]+:)[A-Za-z0-9+/]{40,}={0,2}(?=[;\s'"`]|$)/gi,/sb_secret_[A-Za-z0-9_-]{28,}/g,/ghp_[A-Za-z0-9]{30,}/g,/github_pat_[A-Za-z0-9_]{35,}/g,/postgres(?:ql)?:\/\/[^\s"'<>/:@]+:[^\s"'<>/@]+@[^\s"'<>/]+\.neon\.tech/gi,/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g];
    for(const ref of ['--cached',...list]) {
        const result=spawnSync('git',['grep','-I','-h','-E','-e','.',ref,'--',':!tests/fixtures/*.pdf'],{encoding:'utf8',maxBuffer:32*1024*1024});
        if(![0,1].includes(result.status)) throw new Error('Git text scan failed');
        const contents=result.stdout;
        // Scanner source contains detection regex literals, not real keys; the regex matches only concrete values.
        if([...secretValues].some(v=>contents.includes(v)) || patterns.some(p=>{p.lastIndex=0;return p.test(contents)})) throw new Error('Possible credential in tracked content or history; do not push.');
    }
    console.log(JSON.stringify({check:'git_release_scan',status:'passed',tracked:staged.length,commits:list.length}));
}catch(error){console.error(error.message);process.exitCode=1}
