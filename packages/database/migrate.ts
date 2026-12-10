import pg from 'pg';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { getMigrations } from 'better-auth/db/migration';
import { config } from '../core/config.ts';
import { authOptions } from './auth.ts';
import { pool } from './db.ts';
const owner = new pg.Pool({ connectionString: config.MIGRATION_DATABASE_URL ?? config.DATABASE_URL, max: 2 });
const client = await owner.connect();
try {
    await client.query('SELECT pg_advisory_lock(61931495)');
    await client.query('CREATE TABLE IF NOT EXISTS public.docground_migrations (name text PRIMARY KEY,checksum text NOT NULL, applied_at timestamptz DEFAULT now())');
    const dir = new URL('./migrations/', import.meta.url);
    for (const name of (await readdir(dir)).filter(s => s.endsWith('.sql')).sort()) {
        const sql = await readFile(new URL(name, dir), 'utf8');
        const checksum = createHash('sha256').update(sql).digest('hex');
        const { rows: [previous] } = await client.query('SELECT checksum FROM public.docground_migrations WHERE name=$1', [name]);
        if (previous) {
            if (previous.checksum !== checksum)
                throw new Error(`Migration checksum changed: ${name}`);
            continue;
        }
        await client.query('BEGIN');
        try {
            await client.query(sql);
            await client.query('INSERT INTO public.docground_migrations(name,checksum) VALUES($1,$2)', [name, checksum]);
            await client.query('COMMIT');
        }
        catch (e) {
            await client.query('ROLLBACK');
            throw e;
        }
        console.log(`Applied ${name}`);
    }
    const { runMigrations } = await getMigrations({ ...authOptions, database: owner });
    await runMigrations();
    // If using a distinct login, grant only auth-table DML and scoped role membership.
    const runtime = new URL(config.DATABASE_URL).username;
    const quoted = '"' + decodeURIComponent(runtime).replaceAll('"', '""') + '"';
    await client.query(`GRANT docground_app, docground_queue TO ${quoted}`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${quoted}`);
    await client.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE public."user",public."session",public."account",public."verification" TO ${quoted}`);
    console.log('Database and authentication schema ready.');
}
finally {
    await client.query('SELECT pg_advisory_unlock(61931495)').catch(() => { });
    client.release();
    await owner.end();
    await pool.end();
}
