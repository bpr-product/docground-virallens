import { answerLimits } from '../core/contracts.ts';
import type { AnswerDraft } from '../core/contracts.ts';
import type { Evidence } from './evidence.ts';
import { AppError } from '../core/errors.ts';
import { trace } from '../core/trace.ts';

type Claim = AnswerDraft['claims'][number];
export type Verdict = 'supported' | 'unsupported';
export type ReviewInput = {
    question: string;
    claims: (Claim & { verdictKey: string })[];
    sources: Pick<Evidence, 'id' | 'documentName' | 'pageNumber' | 'content'>[];
};
type Request = (input: ReviewInput) => Promise<unknown>;
const key = (index: number) => `claim_${index + 1}`;
const maxClaims = answerLimits.claims;
const maxIndividualFallback = 3;

/** No implicit approval, positional guesses, or coercion of model output. */
function verdicts(value: unknown, keys: string[]): boolean[] | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (Object.keys(record).length !== keys.length || keys.some(k => !Object.hasOwn(record, k) || !['supported', 'unsupported'].includes(record[k] as string))) return null;
    return keys.map(k => record[k] === 'supported');
}

/** The provider's nested-array reviewer returned empty arrays on real, cited
 * answers. Use server-assigned flat keys. Only malformed protocol responses
 * receive bounded recovery; a valid negative verdict is never retried here. */
export async function reviewWithVerdicts(draft: AnswerDraft, evidence: Evidence[], question: string, request: Request): Promise<boolean[]> {
    const count = draft.claims.length;
    if (!count || count > maxClaims) return draft.claims.map(() => false);
    const all = draft.claims.map((claim, i) => ({ ...claim, verdictKey: key(i) }));
    async function run(claims: ReviewInput['claims']): Promise<boolean[] | null> {
        const ids = new Set(claims.flatMap(c => c.supports.map(s => s.evidenceId)));
        const sources = evidence.filter(e => ids.has(e.id)).map(({ id, documentName, pageNumber, content }) => ({ id, documentName, pageNumber, content }));
        // The main answer path validates exact citations before invoking us.
        // Defend the independent discovery caller as well.
        if (claims.some(c => !c.supports.length || c.supports.some(s => !sources.some(e => e.id === s.evidenceId)))) return claims.map(() => false);
        try { return verdicts(await request({ question, claims, sources }), claims.map(c => c.verdictKey)); }
        catch (error) {
            // Authentication, quota, outages and timeouts are NOT verdicts.
            if (error instanceof AppError && error.code === 'AI_INVALID_RESPONSE') return null;
            throw error;
        }
    }
    const batch = await run(all);
    if (batch) return batch;
    trace('answer.review_protocol_invalid', { expected: count, fallback: count <= maxIndividualFallback });
    if (count > maxIndividualFallback) return all.map(() => false);
    // Keep API calls sequential and bounded under the shared free AI quota.
    const recovered: boolean[] = [];
    for (const claim of all) recovered.push((await run([claim]))?.[0] === true);
    return recovered;
}
