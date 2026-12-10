import type { Tx } from './db.ts';
import { AppError } from '../core/errors.ts';
export async function consume(tx: Tx, workspaceId: string, kind: string, limit: number) { const { rows: [row] } = await tx.query<{
    count: number;
}>(`INSERT INTO docground.usage_buckets(workspace_id,kind,bucket,count) VALUES($1,$2,date_trunc('hour',now()),1) ON CONFLICT(workspace_id,kind,bucket) DO UPDATE SET count=docground.usage_buckets.count+1 RETURNING count`, [workspaceId, kind]); if ((row?.count ?? 0) > limit)
    throw new AppError(429, 'USAGE_LIMIT', 'Hourly workspace limit reached. Please try again later.', true); }
