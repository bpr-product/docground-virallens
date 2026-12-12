import { z } from 'zod';
import { policy } from './policy.ts';
export const uuid = z.string().uuid();
export const createConversationSchema = z.object({ documentIds: z.array(uuid).max(policy.maxScope).nullable().default(null) });
export const askSchema = z.object({ question: z.string().trim().min(1).max(policy.questionChars), requestId: uuid });
export const answerSchema = z.object({ status: z.enum(['answered', 'insufficient_evidence', 'conflicting_evidence', 'clarification_required']), claims: z.array(z.object({ text: z.string(), supports: z.array(z.object({ evidenceId: z.string(), quote: z.string() })) })), explanation: z.string() });
export type AnswerDraft = z.infer<typeof answerSchema>;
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
export type MetadataSource = { documentId: string; versionId: string; documentName: string; field: string; value: string };
export type Answer = {
    status: AnswerDraft['status'] | 'guidance' | 'metadata' | 'invalidated';
    invalidationReason?: 'replaced' | 'deleted';
    claims: {
        text: string;
        citationIds: string[];
    }[];
    explanation: string;
    citations: Citation[];
    metadataSources?: MetadataSource[];
};
