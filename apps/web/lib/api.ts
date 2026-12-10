export class ApiError extends Error {
    constructor(public status: number, public code: string, message: string) { super(message); this.name = 'ApiError'; }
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
        } = {};
        try {
            data = await res.json();
        }
        catch { }
        throw new ApiError(res.status, data.code ?? 'REQUEST_FAILED', data.detail ?? data.message ?? 'Something went wrong. Please try again.');
    }
    if (res.status === 204)
        return undefined as T;
    return res.json() as Promise<T>;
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
    status: 'answered' | 'insufficient_evidence' | 'conflicting_evidence' | 'clarification_required';
    claims: {
        text: string;
        citationIds: string[];
    }[];
    explanation: string;
    citations: Citation[];
};
export type Message = {
    id: string;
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
