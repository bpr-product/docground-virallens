import type { Answer, AnswerDraft } from '../core/contracts.ts';
import { trace, traceContent, traced } from '../core/trace.ts';
import { abstain, validateDraft, type Evidence } from './evidence.ts';
import { checkExplicitCalculations } from './calculations.ts';

/** Only fixed, non-factual greetings bypass document retrieval. */
export function isGreeting(question: string): boolean {
    return /^(?:hi|hello|hey|good morning|good afternoon|good evening)[!.?\s]*$/i.test(question.trim());
}
export function greeting(): Answer {
    return { status: 'guidance', claims: [], citations: [], explanation: 'Hi! I can summarize your documents, explain concepts, and answer questions with source citations. What would you like to know?' };
}
/** Broad requests can be answered with the supported subset, not invented coverage. */
export function isOverviewQuestion(question: string): boolean {
    return /\b(?:summari[sz]e|summary|overview|archi?tecture|architectural|explain|describe|key points|main points|what .{0,100} about)\b/i.test(question);
}
export type DraftReason = 'missing_evidence' | 'invalid_citations' | 'unsupported_claims';
type AnsweringProvider = {
    draft: (question: string, evidence: Evidence[], reason?: DraftReason) => Promise<AnswerDraft>;
    verify: (draft: AnswerDraft, evidence: Evidence[], question: string) => Promise<boolean>;
};
type Outcome = { answer: Answer; stage: string; attempts: number; draftClaims: number };

/** At most one repair. Every published factual claim must pass both checks. */
export async function answerFromEvidence(question: string, evidence: Evidence[], provider: AnsweringProvider): Promise<Outcome> {
    if (!evidence.length) return { answer: abstain(), stage: 'no_retrieved_chunks', attempts: 0, draftClaims: 0 };
    let reason: DraftReason | undefined;
    let conflictSeen = false;
    let draftClaims = 0;
    for (let attempt = 1; attempt <= 2; attempt++) {
        const draft = await provider.draft(question, evidence, reason);
        draftClaims = draft.claims.length;
        trace('answer.draft', { attempt, status: draft.status, claims: draft.claims.map((c,i) => ({ index: i, text: traceContent(c.text), supports: c.supports.map(s => ({ evidenceId: /^E\d{1,5}$/.test(s.evidenceId) ? s.evidenceId : 'invalid', quote: traceContent(s.quote) })) })) });
        conflictSeen ||= draft.status === 'conflicting_evidence';
        const answer = validateDraft(draft, evidence);
        trace('answer.citation_validation', { attempt, draftClaims, validClaims: answer.claims.length, status: answer.status });
        if (answer.claims.length) {
            // Repair must not silently resolve a previously reported conflict.
            if (!checkExplicitCalculations(question,answer.claims.map(c=>c.text))) {
                trace('answer.calculation_rejected',{attempt});
                reason='unsupported_claims';
            } else if (conflictSeen && answer.status !== 'conflicting_evidence') {
                reason = 'unsupported_claims';
            } else if (await traced('answer.verify', { attempt, claims: draftClaims }, () => provider.verify(draft, evidence, question))) {
                const explanation = [answer.explanation, isOverviewQuestion(question) ? 'This overview is limited to the information supported by the retrieved excerpts.' : ''].filter(Boolean).join(' ');
                return { answer: { ...answer, explanation }, stage: attempt === 1 ? 'verified' : 'verified_after_repair', attempts: attempt, draftClaims };
            } else {
                reason = 'unsupported_claims';
            }
        } else if (draft.status === 'clarification_required') {
            return { answer, stage: 'clarification_required', attempts: attempt, draftClaims };
        } else if (draft.status === 'answered' || draft.status === 'conflicting_evidence') {
            reason = 'invalid_citations';
        } else {
            reason = 'missing_evidence';
            if (!isOverviewQuestion(question) || attempt === 2) return { answer, stage: 'model_abstained', attempts: attempt, draftClaims };
        }
        trace('answer.repair_decision', { attempt, reason });
    }
    return { answer: abstain('I found potentially relevant excerpts, but could not verify a reliable answer against them. Try a more specific question or select the relevant document.'), stage: reason ?? 'unverified', attempts: 2, draftClaims };
}
