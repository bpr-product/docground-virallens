import { randomUUID } from 'node:crypto';
import { supabaseStorage } from './supabase-storage.ts';
import { AppError } from '../core/errors.ts';
const key = `storage-check/${randomUUID()}/original.pdf`;
try {
    const storage = supabaseStorage({ url: process.env.SUPABASE_URL ?? '', secret: process.env.SUPABASE_SECRET_KEY ?? '', bucket: process.env.SUPABASE_BUCKET ?? 'documents', maxBytes: 25 * 1024 * 1024 });
    await storage.init();
    console.log(JSON.stringify({ check: 'private_bucket', status: 'passed' }));
    // Synthetic bytes for storage transport only, not a document-parser test.
    const bytes = Buffer.from('%PDF-1.4\nDocGround synthetic storage connectivity probe\n%%EOF');
    try {
        await storage.put(key, bytes);
        if (!(await storage.read(key)).equals(bytes)) throw new Error('Storage round-trip mismatch');
        const result = await storage.open(key, 1, 7);
        const chunks: Buffer[] = [];
        for await (const chunk of result.readableStreamBody) chunks.push(Buffer.from(chunk));
        if (!Buffer.concat(chunks).equals(bytes.subarray(1, 8))) throw new Error('Storage range mismatch');
        console.log(JSON.stringify({ check: 'upload_read_range', status: 'passed' }));
    } finally {
        await storage.remove(key);
        console.log(JSON.stringify({ check: 'probe_cleanup', status: 'passed' }));
    }
} catch (error) {
    console.error(JSON.stringify({ status: 'failed', code: error instanceof AppError ? error.code : 'STORAGE_CONFIGURATION_OR_CHECK_FAILED' }));
    process.exitCode = 1;
}
