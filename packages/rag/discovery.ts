import type { Answer, AnswerDraft } from '../core/contracts.ts';
import { validateDraft, screenEvidence, screenedEvidenceNotice, type Evidence } from './evidence.ts';
import { trace, traced, traceContent } from '../core/trace.ts';
type Provider = { propose: (topic: string, evidence: Evidence[]) => Promise<{evidenceId: string; quote?: string}[]>; verify: (draft: AnswerDraft, evidence: Evidence[], question: string) => Promise<boolean>; review?: (draft: AnswerDraft,evidence: Evidence[],question: string)=>Promise<boolean[]> };
/** Count distinct verified documents on the server. Never turn a sample into an exact total. */
export async function discover(topic: string, retrieved: Evidence[], searchable: number, provider: Provider): Promise<Answer> {
    const screened = screenEvidence(retrieved);
    const evidence = screened.evidence;
    const examined = new Set(evidence.map(e => e.documentId)).size;
    const coverage = `Examined candidate excerpts from ${examined} of ${searchable} searchable documents. This is a relevance search, not an exhaustive classification or exact library count.`;
    const none = (reason: string): Answer => ({ status: 'insufficient_evidence', claims: [], citations: [], explanation: `${reason} ${coverage}` });
    if (!evidence.length) return none(screened.flagged ? 'No usable factual excerpts remained after screening model-directed instructions.' : 'No candidate documents were available.');
    const matches = await traced('discovery.propose', { examined, topic: traceContent(topic) }, () => provider.propose(topic, evidence));
    const seen = new Set<string>();
    const claims: AnswerDraft['claims'] = [];
    for (const match of matches.slice(0, 12)) {
        const e = evidence.find(item => item.id === match.evidenceId);
        if (!e || seen.has(e.documentId)) continue;
        // Use a server-owned file name; model-supplied identifiers are not trusted.
        const claim = { text: `${e.documentName} is related to ${topic}.`, supports: [{ evidenceId: e.id, quote: match.quote ?? e.content.slice(0,1000) }] };
        if (!validateDraft({ status: 'answered', claims: [claim], explanation: '' }, evidence).claims.length) continue;
        seen.add(e.documentId);
        claims.push(claim);
    }
    trace('discovery.proposed_matches', { proposed: matches.length, valid: claims.length, matchedDocuments: [...seen] });
    if (!claims.length) return none('No matching documents could be verified from the sampled excerpts.');
    const draft: AnswerDraft = { status: 'answered', claims, explanation: '' };
    const question = `Which documents are substantially related to the topic ${JSON.stringify(topic)}? A mere isolated label is not enough. Relevant concrete examples, measurements or procedures establish a relationship even if the exact topic words are absent. Verify each document-topic relationship independently.`;
    const checks = await traced('discovery.verify', { proposed: claims.length }, async () => provider.review ? provider.review(draft,evidence,question) : (await provider.verify(draft,evidence,question)) ? claims.map(()=>true) : claims.map(()=>false));
    if (checks.length !== claims.length) return none('The proposed document matches could not be verified reliably.');
    const verified = claims.filter((_,i)=>checks[i]===true);
    if (!verified.length) return none('The proposed document matches could not be verified reliably.');
    const answer = validateDraft({...draft,claims:verified}, evidence);
    if (!answer.claims.length) return none('The proposed document matches could not be verified reliably.');
    const count = new Set(answer.citations.map(c => c.documentId)).size;
    trace('discovery.completed', { examined, searchable, confirmedDocuments: count });
    return { ...answer, explanation: `Found ${count} verified matching ${count === 1 ? 'document' : 'documents'}. ${coverage}${screened.flagged ? ` ${screenedEvidenceNotice}` : ''}` };
}
