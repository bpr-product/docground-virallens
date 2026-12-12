import { config } from '../core/config.ts';
import { supabaseStorage } from './supabase-storage.ts';
import { policy } from '../core/policy.ts';
const containerName = 'private-documents';
async function client() { if (!config.BLOB_CONNECTION_STRING)
    throw new Error('Blob Storage not configured'); const { BlobServiceClient } = await import('@azure/storage-blob'); return BlobServiceClient.fromConnectionString(config.BLOB_CONNECTION_STRING, { retryOptions: { maxTries: 3, tryTimeoutInMs: 60000 } }).getContainerClient(containerName); }
const cloud = () => supabaseStorage({ url: config.SUPABASE_URL!, secret: config.SUPABASE_SECRET_KEY!, bucket: config.SUPABASE_BUCKET, maxBytes: policy.uploadBytes });
export async function initStorage() { if (config.STORAGE_PROVIDER === 'supabase') return cloud().init(); await (await client()).createIfNotExists(); }
export function storageKey(workspaceId: string, documentId: string, versionId: string) { return `${workspaceId}/${documentId}/${versionId}/original.pdf`; }
export async function putFile(key: string, bytes: Buffer) { if (config.STORAGE_PROVIDER === 'supabase') return cloud().put(key, bytes); await (await client()).getBlockBlobClient(key).uploadData(bytes, { conditions: { ifNoneMatch: '*' }, blobHTTPHeaders: { blobContentType: 'application/pdf', blobCacheControl: 'private, no-store' }, abortSignal: AbortSignal.timeout(120000) }); }
export async function readFile(key: string) { if (config.STORAGE_PROVIDER === 'supabase') return cloud().read(key); const blob = (await client()).getBlockBlobClient(key); const properties = await blob.getProperties({ abortSignal: AbortSignal.timeout(30000) }); if ((properties.contentLength ?? 0) > policy.uploadBytes)
    throw new Error('Stored object exceeds upload policy'); return blob.downloadToBuffer(0, undefined, { abortSignal: AbortSignal.timeout(120000) }); }
export async function openFile(key: string, offset?: number, count?: number) { if (config.STORAGE_PROVIDER === 'supabase') return cloud().open(key, offset, count); return (await client()).getBlockBlobClient(key).download(offset ?? 0, count, { abortSignal: AbortSignal.timeout(120000) }); }
export async function removeFile(key: string) { if (config.STORAGE_PROVIDER === 'supabase') return cloud().remove(key); await (await client()).getBlockBlobClient(key).deleteIfExists({ deleteSnapshots: 'include', abortSignal: AbortSignal.timeout(30000) }); }
