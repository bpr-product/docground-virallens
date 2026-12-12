// Creates an isolated throwaway local PostgreSQL/pgvector container. Never uses
// .env, .env.render.local, the existing Compose project or a hosted database.
import {spawnSync} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
const name=`docground-system-${randomUUID().slice(0,8)}`;
const password=randomBytes(24).toString('hex');
let created=false;
function docker(args,{capture=false,timeout=300000}={}){
    const r=spawnSync('docker',args,{stdio:capture?'pipe':'inherit',encoding:'utf8',timeout,windowsHide:true});
    if(r.status!==0)throw new Error(`Docker ${args[0]} failed. Start the local Docker engine and check image access.`);
    return r.stdout?.trim()??'';
}
function npm(script,env){
    const npmCli=process.env.npm_execpath;
    const command=npmCli?process.execPath:process.platform==='win32'?'npm.cmd':'npm';
    const args=npmCli?[npmCli,'run',script]:['run',script];
    const result=spawnSync(command,args,{env,stdio:'inherit',shell:!npmCli&&process.platform==='win32',windowsHide:true,timeout:180000});
    if(result.status!==0)throw new Error(`Isolated database gate failed: ${script}.`);
}
try{
    docker(['info','--format','{{.ServerVersion}}'],{capture:true,timeout:15000});
    console.log('Starting disposable pgvector test container (no application data or credentials).');
    docker(['run','--detach','--rm','--name',name,'-e',`POSTGRES_PASSWORD=${password}`,'-e','POSTGRES_DB=docground_system_test','-p','127.0.0.1::5432','pgvector/pgvector:pg16']);created=true;
    let ready=false;
    for(let i=0;i<60;i++){
        const result=spawnSync('docker',['exec',name,'pg_isready','-h','127.0.0.1','-U','postgres','-d','docground_system_test'],{stdio:'ignore',timeout:5000,windowsHide:true});
        if(result.status===0){ready=true;break;}await sleep(1000);
    }
    if(!ready)throw new Error('Disposable database did not become ready.');
    const port=docker(['port',name,'5432/tcp'],{capture:true,timeout:10000}).match(/^127\.0\.0\.1:(\d+)$/)?.[1];
    if(!port)throw new Error('The isolated loopback database port could not be confirmed.');
    const env={...process.env};
    // Discard application credentials and deployment overrides before testing.
    for(const key of Object.keys(env))if(/^(?:DATABASE_URL|MIGRATION_DATABASE_URL|BETTER_AUTH_SECRET|APP_URL|AI_PROVIDER|OPENAI_API_KEY|CLOUDFLARE_|GROQ_SUPABASE_|AZURE_DOCUMENT_INTELLIGENCE_|STORAGE_PROVIDER|BLOB_CONNECTION_STRING|DOCGROUND_|NODE_OPTIONS|PG)/i.test(key))delete env[key];
    Object.assign(env,{DATABASE_URL:`postgresql://postgres:${password}@127.0.0.1:${port}/docground_system_test`,BETTER_AUTH_SECRET:randomBytes(32).toString('hex'),APP_URL:'http://localhost:3000',NODE_ENV:'test',AI_PROVIDER:'cloudflare',DOCGROUND_SYSTEM_TEST:'1',DOCGROUND_FREE_HOSTING:'1'});
    npm('migrate',env);npm('test:system',env);
    console.log('Disposable database migration and integration checks passed.');
}catch(error){console.error(error instanceof Error?error.message:'Database gate failed.');process.exitCode=1;}
finally{if(created)try{docker(['stop','--time','3',name],{capture:true,timeout:15000});}catch{console.error(`Remove only the disposable test container ${name} if it still exists.`);process.exitCode=1;}}
