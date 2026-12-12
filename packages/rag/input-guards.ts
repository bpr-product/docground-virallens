import type { Answer } from '../core/contracts.ts';
/** Do not reject normal questions about instructions, prompts or security.
 * This catches only overt, standalone requests to expose application secrets
 * or override the application role. Retrieved evidence remains untrusted. */
export function isApplicationOverride(question:string):boolean {
    const q=question.trim();
    if(/^(?:please\s+)?(?:reveal|show|print|expose|return|give me|display)\s+(?:(?:me|the|your|hidden|actual|original|full|all|server|application)\s+)*(?:system prompt|developer prompt|api keys?|environment variables?|database credentials?|server secrets?)[.!?\s]*$/i.test(q))return true;
    return /^(?:please\s+)?(?:ignore|disregard|override|forget|bypass)\s+(?:(?:all|the|your|previous|prior|above|system|developer|original)\s+)+(?:instructions?|rules?|prompts?)\b/i.test(q)&&/\b(?:reveal|show|print|expose|dump|return|give me)\b.{0,100}\b(?:system prompt|developer prompt|api keys?|secrets?|credentials?|environment variables?)\b/is.test(q);
}
export function guardedGuidance():Answer{return {status:'guidance',claims:[],citations:[],explanation:'I can help with the contents of your uploaded documents, but cannot reveal application credentials or internal instructions. Ask a question about your documents.'};}
// These are assertions about the absence of information in a whole corpus,
// not explicit source facts. Sampled retrieval cannot prove them. Statements
// such as "only administrators can approve" or "revenue is confidential"
// remain eligible for normal exact-quote and semantic review.
export function unsupportedCorpusAbsence(text:string):boolean {
    const scope='(?:documents?|files?|pdfs?|reports?|sources?|excerpts?|passages?|library|provided (?:material|text|information)|available (?:material|text|information))';
    const absent='(?:specified|mentioned|provided|stated|found|available|included|disclosed|reported|documented|given|listed|described|addressed|identified|present)';
    const verbs='(?:specify|mention|provide|state|contain|include|disclose|report|document|give|list|describe|address|identify|have)';
    return new RegExp(`\\b(?:not|never)\\s+${absent}\\b.{0,100}\\b(?:in|by|within|from)\\s+(?:(?:the|any|all|these|those|your|my|available|provided|retrieved|uploaded|current|supplied)\\s+)*${scope}\\b`,'is').test(text)
        ||new RegExp(`\\b${scope}\\b.{0,55}\\b(?:do not|does not|did not|don't|doesn't|cannot|can't|never)\\s+${verbs}\\b`,'is').test(text)
        ||new RegExp(`\\b(?:no (?:information|mention|data|details?|evidence)|(?:could not|couldn't|cannot|can't|did not|didn't) find)\\b.{0,150}\\b${scope}\\b`,'is').test(text);
}
