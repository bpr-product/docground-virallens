export class ApiError extends Error {
    readonly status: number;
    readonly code: string;
    readonly requestId?: string;
    readonly retryable?: boolean;
    readonly retryAfter?: number;
    constructor(status: number, code: string, message: string, requestId?: string, retryable?:boolean, retryAfter?:number) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
        this.code = code;
        this.requestId = requestId;
        this.retryable=retryable;this.retryAfter=retryAfter;
    }
}
export async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
    const headers = new Headers(options.headers);
    if (options.body && !(options.body instanceof FormData))
        headers.set('Content-Type', 'application/json');
    const res = await fetch(url, { ...options, headers, credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) {
        let data: {
            code?: string;
            detail?: string;
            message?: string;
            requestId?: string;
            retryable?:boolean;
        } = {};
        try {
            const value = await res.json();
            if (value && typeof value === 'object') data = value;
        }
        catch { }
        throw new ApiError(res.status, data.code ?? 'REQUEST_FAILED', data.detail ?? data.message ?? `The server did not return a valid response (HTTP ${res.status}).`, data.requestId ?? res.headers.get('X-Request-ID') ?? undefined, data.retryable, Number(res.headers.get('Retry-After'))||undefined);
    }
    if (res.status === 204)
        return undefined as T;
    try { return await res.json() as T; }
    catch { throw new ApiError(res.status, 'RESPONSE_INVALID', 'The server response could not be read.', res.headers.get('X-Request-ID') ?? undefined); }
}
export const api = <T>(path: string, options?: RequestInit) => request<T>(`/api/v1${path}`, options);
export type Session = {
    user: {
        id: string;
        name: string;
        email: string;
    };
    workspace: {
        id: string;
        revision: string;
    };
    layoutEnabled: boolean;
    limits: {
        uploadBytes: number;
        maxPages: number;
        maxDocuments: number;
    };
};
/** An absent session is a normal application state, not a failed query. */
export async function readSession(signal?: AbortSignal): Promise<Session | null> {
    try {
        return await api<Session>('/me', { signal });
    } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
    }
}
export type DocumentItem = {
    id: string;
    name: string;
    status: string;
    activeVersionId: string | null;
    pendingVersionId: string | null;
    versionId: string | null;
    versionNumber: number | null;
    versionStatus: string | null;
    pageCount: number | null;
    byteSize: string | null;
    warnings: string[];
    errorCode: string | null;
    readablePages?: number;
    chunkCount?: number;
    indexedChunks?: number;
    canRetryIndex?: boolean;
    canPreview?: boolean;
    jobStatus?: string | null;
    retryAt?: string | null;
    createdAt: string;
    updatedAt: string;
};
export type Conversation = {
    id: string;
    title: string;
    documentIds: string[] | null;
    createdAt: string;
    updatedAt: string;
};
export type Citation = {
    id: string;
    chunkId: string;
    documentId: string;
    versionId: string;
    documentName: string;
    pageNumber: number;
    quote: string;
    claimIndex: number;
    extractionMethod?: 'pdf_text' | 'ocr';
};
export type Answer = {
    status: 'answered' | 'insufficient_evidence' | 'conflicting_evidence' | 'clarification_required' | 'guidance' | 'metadata' | 'invalidated';
    invalidationReason?: 'replaced' | 'deleted';
    clarificationKind?:'document';
    claims: {
        text: string;
        citationIds: string[];
    }[];
    explanation: string;
    citations: Citation[];
    metadataSources?: { documentId: string; versionId: string; documentName: string; field: string; value: string }[];
    contextRole?:'auxiliary'|'discovery'|'provenance'|'subject';
    subjectSources?:{documentId:string;versionId:string;documentName:string}[];
    catalogSections?:{label:string;start:number;end:number}[];
};
export type Message = {
    id: string;
    requestId: string;
    question: string;
    answer: Answer;
    createdAt: string;
    knowledgeRevision: string;
};
export type Chat = Conversation & {
    messages: Message[];
};
export type Source = Citation & {
    content: string;
    source: unknown;
};
export const messageOf = (e: unknown) => e instanceof Error ? e.message : 'Something went wrong. Please try again.';
export const isReady = (d: DocumentItem) => d.status === 'ready' || d.status === 'partial';
export const fileUrl = (id: string, versionId: string, page = 1) => `/api/v1/documents/${encodeURIComponent(id)}/file?versionId=${encodeURIComponent(versionId)}#page=${page}`;

/** Friendly document error descriptions; server codes remain stable for diagnostics. */
export function processingError(code: string | null): string {
    const messages: Record<string, string> = {
        PDF_ENCRYPTED: 'This PDF is password protected. Remove protection if you have permission, then upload the unlocked PDF.',
        PDF_UNREADABLE: 'The PDF could not be read. Open it on your device and export a fresh PDF before uploading again.',
        NO_TEXT: 'No reliable text was found. Upload a text-based PDF or a clearer scan.',
        PAGE_LIMIT: 'The PDF exceeds the page limit. Split it into smaller files and upload them.',
        PARSER_LIMIT: 'The document is too complex to process within the extraction limit. Split or simplify the PDF.',
        TOO_MANY_CHUNKS: 'The document contains more text than can be indexed. Split it into smaller PDFs.',
        PARSER_TIMEOUT: 'Reading this PDF took too long. Retry once, or split the file into smaller PDFs.',
        PARSER_UNAVAILABLE: 'PDF reading tools are temporarily unavailable. Contact the administrator.',
        AI_PROVIDER_LIMIT: 'AI requests are restricted by the provider. Retry later; no new upload is needed.',
        AI_PROVIDER_WINDOW: 'The shared AI request window is full. Retry when capacity becomes available.',
        AI_BUSY: 'Waiting for shared AI capacity. Processing resumes automatically.',
        AI_BUDGET_EXHAUSTED: 'Waiting for the shared AI allowance. Processing resumes automatically when available.',
        AI_CIRCUIT_OPEN: 'AI service temporarily paused. Processing resumes automatically.',
        AI_DEADLINE: 'Processing exceeded its time budget. Retry with a smaller PDF.',
        AI_INPUT_BUDGET: 'The extracted content exceeds the AI input budget.',
        AI_AUTHORIZATION_FAILED: 'AI service credentials or model access need attention. Contact the administrator.',
        AI_QUOTA_EXHAUSTED: 'The AI service has reached its usage quota. Retry when the quota resets.',
        AI_RATE_LIMITED: 'The AI service is busy. Retry processing shortly.',
        AI_MODEL_UNAVAILABLE: 'The configured AI model is unavailable. Contact the administrator.',
        AI_REQUEST_REJECTED: 'The AI service rejected processing. Contact the administrator.',
        AI_INVALID_RESPONSE: 'The AI service returned an invalid result. Retry processing.',
        AI_SERVICE_UNAVAILABLE: 'The AI service is temporarily unavailable. Retry processing.',
    };
    return code ? messages[code] ?? 'Processing could not finish. Retry if the file is valid, or contact the administrator with the error reference.' : 'Processing failed';
}
