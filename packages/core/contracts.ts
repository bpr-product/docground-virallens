import { z } from 'zod';
import { policy } from './policy.ts';
export const uuid = z.string().uuid();
export const createConversationSchema = z.object({ documentIds: z.array(uuid).max(policy.maxScope).nullable().default(null) });
export const askSchema = z.object({ question: z.string().trim().min(1).max(policy.questionChars).refine(value=>!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value),'Question contains unsupported control characters.'), requestId: uuid });
/** A single bound shared by the generation protocol and both verification stages. */
export const answerLimits = Object.freeze({claims:16,supports:6,claimChars:2200,quoteChars:1200});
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
    clarificationKind?:'document';
    /** Server-owned discourse role, persisted in the existing answer JSON. */
    contextRole?: 'auxiliary' | 'discovery' | 'provenance' | 'subject';
    /** Result subjects may be narrower than the records used to compute them. */
    subjectSources?: Pick<MetadataSource,'documentId'|'versionId'|'documentName'>[];
    claims: {
        text: string;
        citationIds: string[];
    }[];
    explanation: string;
    citations: Citation[];
    metadataSources?: MetadataSource[];
    /** Server-computed display groups over the existing claims, not model markup. */
    catalogSections?: {label:string;start:number;end:number}[];
};
