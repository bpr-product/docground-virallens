// Run from the DocGround project root with Node 22 and existing npm dependencies.
// No credentials are printed. This is a pre-deploy operator-only tool.
import { readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { parseEnv } from 'node:util';
import pg from 'pg';

const host = 'ep-lively-wind-awow3789.c-12.us-east-1.aws.neon.tech';
const pooledHost = host.replace('.', '-pooler.');
const database = 'docground';
const ownerRole = 'docground_owner';
const runtimeRole = 'docground_runtime';
const renderFile = '.env.render.local';
const allowRepair = process.argv.includes('--repair-runtime');
let stage = 'read local environment files';
let owner;
let runtime;
let passwordRepaired = false;

function databaseUrl(value, expectedRole) {
    try {
        if (typeof value !== 'string') return null;
        let candidate = value.trim();
        // Neon may copy a psql command rather than just its URL.
        const snippet = candidate.match(/^psql\s+(['"])(postgres(?:ql)?:\/\/[^\r\n]+)\1\s*$/i);
        if (snippet) candidate = snippet[2];
        const url = new URL(candidate);
        if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
            ![host, pooledHost].includes(url.hostname) ||
            decodeURIComponent(url.username) !== expectedRole ||
            decodeURIComponent(url.pathname) !== `/${database}` || !url.password ||
            /^\*+$/.test(decodeURIComponent(url.password))) return null;
        url.hostname = host;
        url.searchParams.set('sslmode', 'verify-full');
        url.searchParams.delete('uselibpqcompat');
        return url;
    } catch { return null; }
}

// A missing or incorrect runtime URL can be repaired during initial deployment.
// Generate the random password inside PostgreSQL and return it only to this local
// operator connection. No plaintext password literal appears in the SQL we send.
// Do not run while a deployed service is using this runtime role.
async function repairRuntimeCredential(client, direct) {
    await client.query('BEGIN');
    let password;
    try {
        await client.query(`DO $docground$ DECLARE
            new_password text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
            BEGIN
                EXECUTE format('ALTER ROLE %I WITH PASSWORD %L', 'docground_runtime', new_password);
                PERFORM set_config('docground.release_runtime_password', new_password, true);
            END $docground$;`);
        const {rows: [result]} = await client.query("SELECT current_setting('docground.release_runtime_password', true) AS password");
        password = result?.password;
        if (!/^[a-f0-9]{64}$/.test(password ?? '')) throw new Error('Password initialization did not return a credential');
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    }
    const url = new URL(direct.toString());
    url.username = runtimeRole;
    url.password = password;
    passwordRepaired = true;
    return url;
}

async function connectRuntime(url) {
    const client = new pg.Client({connectionString: url.toString(), connectionTimeoutMillis: 15000});
    try { await client.connect(); return client; }
    catch (error) { await client.end().catch(() => {}); throw error; }
}

function validEnv(text) { return parseEnv(text.replace(/^\uFEFF/, '')); }

// Normalize assignments (including spaces, export prefixes and duplicate keys).
// Preserve unrelated settings/comments; no credentials enter terminal output.
function setEnv(text, key, value) {
    const line = new RegExp(`^[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=[^\\r\\n]*`, 'gm');
    return `${text.replace(line, '').trimEnd()}\n${key}=${JSON.stringify(value)}\n`;
}

async function verifyRuntime(client) {
    const { rows: [r] } = await client.query(`SELECT current_database() AS db, current_user AS role,
        pg_has_role(current_user, 'docground_app', 'SET') AS app,
        pg_has_role(current_user, 'docground_queue', 'SET') AS queue,
        pg_has_role(current_user, 'docground_owner', 'MEMBER') AS owner,
        pg_has_role(current_user, 'neon_superuser', 'MEMBER') AS elevated,
        has_table_privilege(current_user, (
            SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='docground' AND c.relname='documents'
        ), 'SELECT') AS direct_read,
        (SELECT count(DISTINCT c.oid)=4 AND bool_and(has_table_privilege(current_user,c.oid,p.priv))
            FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE')) p(priv)
            WHERE n.nspname='public' AND c.relname IN ('user','session','account','verification')) AS auth,
        rolbypassrls, rolsuper, rolcreatedb, rolcreaterole
        FROM pg_roles WHERE rolname=current_user`);
    if (r?.db !== database || r?.role !== runtimeRole || !r.app || !r.queue || !r.auth ||
        r.owner || r.elevated || r.direct_read || r.rolbypassrls || r.rolsuper || r.rolcreatedb || r.rolcreaterole) {
        throw new Error('Runtime role permission verification failed');
    }
    await client.query('BEGIN READ ONLY');
    try {
        await client.query('SET LOCAL ROLE docground_app');
        const { rows: [visible] } = await client.query('SELECT count(*)::int AS count FROM docground.documents');
        if (visible.count !== 0) throw new Error('Unscoped document access was not blocked');
        await client.query('SET LOCAL ROLE docground_queue');
        await client.query('SELECT count(*) FROM docground.jobs');
    } finally { await client.query('ROLLBACK'); }
}

try {
    const renderText = await readFile(renderFile, 'utf8');
    const localText = await readFile('.env', 'utf8');
    const render = validEnv(renderText);
    const local = validEnv(localText);
    const direct = [local.MIGRATION_DATABASE_URL, local.DATABASE_URL, render.MIGRATION_DATABASE_URL]
        .map(value => databaseUrl(value, ownerRole)).find(Boolean);
    if (!direct) throw new Error('Expected existing DocGround owner URL not found');
    stage = 'verify owner connection';
    owner = new pg.Client({ connectionString: direct.toString(), connectionTimeoutMillis: 15000 });
    await owner.connect();
    const { rows: [identity] } = await owner.query('SELECT current_database() AS db, current_user AS role');
    if (identity?.db !== database || identity?.role !== ownerRole) throw new Error('Wrong owner/database');
    const { rows: [role] } = await owner.query(`SELECT rolcanlogin, rolbypassrls, rolcreatedb, rolcreaterole, rolsuper, rolreplication,
        pg_has_role(rolname, 'docground_owner', 'MEMBER') AS owner_member,
        pg_has_role(rolname, 'neon_superuser', 'MEMBER') AS elevated,
        pg_has_role(rolname, 'docground_app', 'SET') AS app,
        pg_has_role(rolname, 'docground_queue', 'SET') AS queue
        FROM pg_roles WHERE rolname=$1`, [runtimeRole]);
    if (!role?.rolcanlogin || role.rolbypassrls || role.rolcreatedb || role.rolcreaterole || role.rolsuper || role.rolreplication || role.owner_member || role.elevated || !role.app || !role.queue) throw new Error('Expected restricted role not found');
    stage = 'read existing Neon runtime credential from .env.render.local';
    let url = databaseUrl(render.DATABASE_URL, runtimeRole);
    if (url) {
        stage = 'verify runtime login';
        try { runtime = await connectRuntime(url); }
        catch (error) {
            // Never rotate passwords for network, TLS or unknown server failures.
            if (!['28P01','28000'].includes(error?.code)) throw error;
            url = null;
        }
    }
    if (!url) {
        if (!allowRepair) {
            stage = 'runtime credential missing or invalid';
            throw new Error('Initial deployment credential repair requires explicit authorization');
        }
        stage = 'repair missing or rejected runtime credential (pre-deployment only)';
        console.log(JSON.stringify({check:'runtime_credential_repair',status:'started'}));
        url = await repairRuntimeCredential(owner, direct);
        // Save the repaired credential immediately so that a transient connection
        // failure or interruption does not cause another unnecessary rotation.
        await writeFile(renderFile,setEnv(renderText.replace(/^\uFEFF/, ''),'DATABASE_URL',url.toString()),{mode:0o600});
        stage = 'verify repaired runtime login';
        runtime = await connectRuntime(url);
        console.log(JSON.stringify({check:'runtime_credential_repair',status:'passed'}));
    }
    stage = 'verify runtime login and permissions';
    await verifyRuntime(runtime);
    console.log(JSON.stringify({check:'runtime_login_and_scoped_roles',status:'passed'}));
    stage = 'update .env.render.local';
    const updates = {
        DATABASE_URL: url.toString(),
        MIGRATION_DATABASE_URL: direct.toString(),
        BETTER_AUTH_SECRET: render.BETTER_AUTH_SECRET?.length >= 32 && !render.BETTER_AUTH_SECRET.startsWith('replace-with')
            ? render.BETTER_AUTH_SECRET : randomBytes(32).toString('hex'),
    };
    for (const key of ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN']) {
        if (!render[key] && local[key]) updates[key] = local[key];
    }
    let updated = renderText.replace(/^\uFEFF/, '');
    for (const [key, value] of Object.entries(updates)) updated = setEnv(updated, key, value);
    const verified = validEnv(updated);
    if (Object.entries(updates).some(([key,value]) => verified[key] !== value)) throw new Error('Failed to normalize deployment configuration');
    await writeFile(renderFile, updated, { mode: 0o600 });
    console.log(JSON.stringify({check:'render_env_configured',status:'passed'}));
    console.log('Existing .env and document data unchanged. Never commit .env.render.local.');
} catch (error) {
    // Do not dump connection URLs, queries, password verifiers or stack traces.
    const code = typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'SETUP_FAILED';
    const detail = stage === 'runtime credential missing or invalid'
        ? 'For initial deployment only, run node scripts/setup-docground-runtime.mjs --repair-runtime. Do not use this flag on an active deployment.'
        : stage.startsWith('repair missing') ? 'Neon credential repair failed; no owner role was modified.'
        : ['28P01','28000'].includes(code) ? 'The database rejected authentication. Check that the existing owner credential is current.'
        : 'Review the reported stage. No owner passwords or document data were changed.';
    console.error(JSON.stringify({status:'failed',stage,code,detail,passwordRepaired}));
    process.exitCode = 1;
} finally {
    if (runtime) await runtime.end().catch(() => {});
    if (owner) await owner.end().catch(() => {});
}
