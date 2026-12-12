import pg from 'pg';
import type { PoolClient } from 'pg';
import { freeHosting } from '../core/policy.ts';
import { config } from '../core/config.ts';
import { notFound } from '../core/errors.ts';
export const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: freeHosting ? 4 : 10, connectionTimeoutMillis: 10000, idleTimeoutMillis: 30000 });
pool.on('error', () => console.error('Database idle connection failed'));
export type Tx = PoolClient;
export async function transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const tx = await pool.connect();
    try {
        await tx.query('BEGIN');
        await tx.query("SET LOCAL statement_timeout='30s'");
        const value = await fn(tx);
        await tx.query('COMMIT');
        return value;
    }
    catch (e) {
        await tx.query('ROLLBACK').catch(() => { });
        throw e;
    }
    finally {
        tx.release();
    }
}
/** Context is derived only from the authenticated session, never from a request workspace ID. */
export async function forUser<T>(userId: string, fn: (tx: Tx, workspaceId: string) => Promise<T>): Promise<T> {
    return transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE docground_app');
        await tx.query("SELECT set_config('docground.user_id',$1,true)", [userId]);
        await tx.query('INSERT INTO docground.workspaces(owner_id) VALUES($1) ON CONFLICT(owner_id) DO NOTHING', [userId]);
        const { rows: [ws] } = await tx.query<{
            id: string;
        }>('SELECT id FROM docground.workspaces WHERE owner_id=$1', [userId]);
        if (!ws)
            throw notFound();
        await tx.query("SELECT set_config('docground.workspace_id',$1,true)", [ws.id]);
        return fn(tx, ws.id);
    });
}
/** Worker-only entry point: workspace comes from a durably claimed queue row. */
export async function forJob<T>(workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE docground_app');
        await tx.query("SELECT set_config('docground.workspace_id',$1,true)", [workspaceId]);
        return fn(tx);
    });
}
export async function lockWorkspace(tx: Tx, id: string): Promise<string> {
    const { rows: [row] } = await tx.query<{
        revision: string;
    }>('SELECT revision FROM docground.workspaces WHERE id=$1 FOR UPDATE', [id]);
    if (!row)
        throw notFound();
    return row.revision;
}
export async function bumpRevision(tx: Tx, id: string) { await tx.query('UPDATE docground.workspaces SET revision=revision+1 WHERE id=$1', [id]); }
export async function queueTransaction<T>(fn: (tx: Tx) => Promise<T>) { return transaction(async (tx) => { await tx.query('SET LOCAL ROLE docground_queue'); return fn(tx); }); }
