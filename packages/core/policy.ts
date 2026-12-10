/** Product limits, not deployment secrets. Tune from measured usage and fixtures. */
export const policy = Object.freeze({
    uploadBytes: 50 * 1024 * 1024, maxPages: 500, maxDocuments: 100,
    workspaceBytes: 1024 * 1024 * 1024, questionChars: 4000, maxScope: 100,
    answerRequestsPerHour: 60, uploadRequestsPerHour: 20,
    embeddingDimensions: 1536, embeddingModel: 'text-embedding-3-small',
    generationModel: 'gpt-4.1-mini', chunkChars: 2400, overlapChars: 240,
    maxChunks: 10000, candidatesPerSearch: 35, evidenceChars: 36000,
    maxAttempts: 4, leaseSeconds: 90, uploadExpiryMinutes: 30,
    providerTimeoutMs: 45000, parserTimeoutMs: 15 * 60000,
});
export const statuses = ['queued', 'extracting', 'embedding', 'indexing', 'ready', 'partial', 'failed', 'deleting', 'uploading', 'updating'] as const;
export type DocumentStatus = typeof statuses[number];
