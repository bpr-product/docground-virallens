/** Product limits, not deployment secrets. Tune from measured usage and fixtures. */
export const freeHosting = process.env.DOCGROUND_FREE_HOSTING === '1';
export const policy = Object.freeze({
    uploadBytes: (freeHosting ? 25 : 50) * 1024 * 1024, maxPages: freeHosting ? 200 : 500, maxDocuments: freeHosting ? 20 : 100,
    workspaceBytes: (freeHosting ? 100 : 1024) * 1024 * 1024, questionChars: 4000, maxScope: 100,
    answerRequestsPerHour: freeHosting ? 20 : 60, uploadRequestsPerHour: freeHosting ? 6 : 20,
    chunkChars: 2400, overlapChars: 240,
    maxChunks: freeHosting ? 2500 : 10000, candidatesPerSearch: 35, evidenceChars: 24000,
    maxAttempts: 4, leaseSeconds: 90, uploadExpiryMinutes: 30,
    providerTimeoutMs: 45000, parserTimeoutMs: 15 * 60000,
});
export const statuses = ['queued', 'extracting', 'embedding', 'indexing', 'ready', 'partial', 'failed', 'deleting', 'uploading', 'updating'] as const;
export type DocumentStatus = typeof statuses[number];
