import { BlobServiceClient } from '@azure/storage-blob';
import { config } from '../core/config.ts';
import { policy } from '../core/policy.ts';
const containerName = 'private-documents';
function client() { if (!config.BLOB_CONNECTION_STRING)
    throw new Error('Blob Storage not configured'); return BlobServiceClient.fromConnectionString(config.BLOB_CONNECTION_STRING, { retryOptions: { maxTries: 3, tryTimeoutInMs: 60000 } }).getContainerClient(containerName); }
export async function initStorage() { await client().createIfNotExists(); }
export function storageKey(workspaceId: string, documentId: string, versionId: string) { return `${workspaceId}/${documentId}/${versionId}/original.pdf`; }
export async function putFile(key: string, bytes: Buffer) { await client().getBlockBlobClient(key).uploadData(bytes, { conditions: { ifNoneMatch: '*' }, blobHTTPHeaders: { blobContentType: 'application/pdf', blobCacheControl: 'private, no-store' }, abortSignal: AbortSignal.timeout(120000) }); }
export async function readFile(key: string) { const blob = client().getBlockBlobClient(key); const properties = await blob.getProperties({ abortSignal: AbortSignal.timeout(30000) }); if ((properties.contentLength ?? 0) > policy.uploadBytes)
    throw new Error('Stored object exceeds upload policy'); return blob.downloadToBuffer(0, undefined, { abortSignal: AbortSignal.timeout(120000) }); }
export async function openFile(key: string, offset?: number, count?: number) { return client().getBlockBlobClient(key).download(offset ?? 0, count, { abortSignal: AbortSignal.timeout(120000) }); }
export async function removeFile(key: string) { await client().getBlockBlobClient(key).deleteIfExists({ deleteSnapshots: 'include', abortSignal: AbortSignal.timeout(30000) }); }
