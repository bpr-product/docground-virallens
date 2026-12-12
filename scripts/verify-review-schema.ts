/** Read-only operator check. Uses only the explicitly supplied migration/runtime URLs. */
import pg from 'pg';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { config } from '../packages/core/config.ts';
import { pool } from '../packages/database/db.ts';
import { checkAiSchema } from '../packages/database/ai-admission.ts';
const phase=process.argv[2];
const host='ep-lively-wind-awow3789.c-12.us-east-1.aws.neon.tech';
let owner:pg.Client|undefined;let runtime:pg.Client|undefined;let stage='environment';
function checked(value:string|undefined,role:string):string{
    if(!value)throw new Error('Missing database URL');const u=new URL(value);
    if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!==host||!['','5432'].includes(u.port)||decodeURIComponent(u.username)!==role||decodeURIComponent(u.pathname)!=='/docground'||!u.password||u.hash||u.searchParams.get('sslmode')!=='verify-full'||[...u.searchParams.keys()].some(k=>!['sslmode','channel_binding','connect_timeout','application_name'].includes(k)))throw new Error('Unexpected review database target');
    return value;
}
try{
    if(!['--pre','--post'].includes(phase??''))throw new Error('Missing verification phase');
    const a=checked(config.MIGRATION_DATABASE_URL,'docground_owner'),b=checked(config.DATABASE_URL,'docground_runtime');
    stage='owner connection';owner=new pg.Client({connectionString:a,connectionTimeoutMillis:15000});await owner.connect();
    const {rows:[who]}=await owner.query('SELECT current_database() AS db,current_user AS role');
    if(who?.db!=='docground'||who.role!=='docground_owner')throw new Error('Unexpected owner');
    stage='migration checksums';
    const dir=new URL('../packages/database/migrations/',import.meta.url);
    const files=(await readdir(dir)).filter(f=>f.endsWith('.sql')).sort();
    const applied=(await owner.query<{name:string;checksum:string}>('SELECT name,checksum FROM public.docground_migrations ORDER BY name')).rows;
    if(files.length!==5||applied.length<4||applied.length>files.length||(phase==='--post'&&applied.length!==files.length))throw new Error('Unexpected migration history');
    for(const [i,row] of applied.entries())if(row.name!==files[i]||row.checksum!==createHash('sha256').update(await readFile(new URL(row.name,dir),'utf8')).digest('hex'))throw new Error('Migration mismatch');
    stage='runtime role';runtime=new pg.Client({connectionString:b,connectionTimeoutMillis:15000});await runtime.connect();
    const {rows:[r]}=await runtime.query(`SELECT current_database() AS db,current_user AS role,pg_has_role(current_user,'docground_app','SET') AS app,pg_has_role(current_user,'docground_queue','SET') AS queue,pg_has_role(current_user,'docground_owner','MEMBER') AS owner,pg_has_role(current_user,'neon_superuser','MEMBER') AS elevated,has_table_privilege(current_user,(SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='docground' AND c.relname='documents'),'SELECT') AS direct_read,has_schema_privilege(current_user,'docground','USAGE') AS direct_schema_usage,rolbypassrls,rolsuper,rolcreatedb,rolcreaterole FROM pg_roles WHERE rolname=current_user`);
    if(r?.db!=='docground'||r.role!=='docground_runtime'||!r.app||!r.queue||r.owner||r.elevated||r.direct_read!==false||r.direct_schema_usage!==false||r.rolbypassrls||r.rolsuper||r.rolcreatedb||r.rolcreaterole)throw new Error('Unsafe runtime role');
    await runtime.query('BEGIN READ ONLY');try{await runtime.query('SET LOCAL ROLE docground_app');const {rows:[visible]}=await runtime.query('SELECT count(*)::int AS count FROM docground.documents');if(visible?.count!==0)throw new Error('Unscoped access');}finally{await runtime.query('ROLLBACK');}
    if(applied.length===files.length){stage='new schema and restricted roles';await checkAiSchema();}
    console.log(JSON.stringify({check:'review_schema',phase,applied:applied.map(r=>r.name),runtimeRole:'verified',status:'passed'}));
}catch{console.error(`Review schema verification failed at ${stage}. No credentials printed. Do not deploy until resolved.`);process.exitCode=1;}
finally{await owner?.end().catch(()=>{});await runtime?.end().catch(()=>{});await pool.end();}
