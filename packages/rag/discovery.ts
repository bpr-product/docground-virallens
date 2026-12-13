import type { Answer, AnswerDraft } from '../core/contracts.ts';
import { validateDraft, screenEvidence, screenedEvidenceNotice, type Evidence } from './evidence.ts';
import { trace, traced, traceContent } from '../core/trace.ts';
import { AppError } from '../core/errors.ts';
import {citationWindows} from './draft-protocol.ts';
export type DiscoveryMatch={evidenceId:string;quote:string;reason?:string};
export type DiscoveryGroup={key:string;evidence:Evidence[]};
/** Every sampled document receives a server-owned response key. An optional
 * nested matches array previously collapsed into an empty successful response. */
export function discoveryGroups(evidence:Evidence[]):DiscoveryGroup[]{
    const groups=new Map<string,DiscoveryGroup>();
    for(const e of evidence){
        const current=groups.get(e.documentId);
        if(current)current.evidence.push(e);
        else if(groups.size<12)groups.set(e.documentId,{key:'document_'+(groups.size+1),evidence:[e]});
    }
    return [...groups.values()];
}
const normal=(s:string)=>s.normalize('NFKC').replace(/\s+/gu,' ').trim();
export function decodeDiscoverySelections(value:unknown,groups:DiscoveryGroup[]):DiscoveryMatch[]{
    const bad=():never=>{throw new AppError(503,'AI_INVALID_RESPONSE','Invalid document relevance result. Retry the request.',true);};
    if(!value||typeof value!=='object'||Array.isArray(value))return bad();
    const response=value as Record<string,unknown>;
    if(Object.keys(response).length!==groups.length*3)return bad();
    const result:DiscoveryMatch[]=[];
    for(const g of groups){
        const id=response[g.key],quote=response[g.key+'_quote'],reason=response[g.key+'_reason'];
        if(typeof id!=='string'||typeof quote!=='string'||typeof reason!=='string'||quote.length>700||reason.length>300)return bad();
        if(id==='not_established'){
            if(quote.trim()||reason.trim())return bad();
            continue;
        }
        const item=g.evidence.find(e=>e.id===id);
        if(!item||normal(quote).length<5||!normal(item.content).includes(normal(quote))||!reason.trim())return bad();
        result.push({evidenceId:id,quote,reason:reason.trim()});
    }
    return result;
}
type Provider = { propose: (topic: string, evidence: Evidence[]) => Promise<DiscoveryMatch[]>; verify: (draft: AnswerDraft, evidence: Evidence[], question: string) => Promise<boolean>; review?: (draft: AnswerDraft,evidence: Evidence[],question: string)=>Promise<boolean[]>; confirm?:(topic:string,evidence:Evidence[])=>Promise<DiscoveryMatch[]> };
/** Count distinct verified documents on the server. Never turn a sample into an exact total. */
export async function discover(topic: string, retrieved: Evidence[], searchable: number, provider: Provider): Promise<Answer> {
    const screened = screenEvidence(retrieved);
    const evidence = provider.confirm?citationWindows(screened.evidence):screened.evidence;
    const examined = new Set(evidence.map(e => e.documentId)).size;
    const coverage = `Examined candidate excerpts from ${examined} of ${searchable} searchable documents. This is a relevance search, not an exhaustive classification or exact library count.`;
    const none = (reason: string): Answer => ({ status: 'insufficient_evidence', claims: [], citations: [], explanation: `${reason} ${coverage}` });
    if (!evidence.length) return none(screened.flagged ? 'No usable factual excerpts remained after screening model-directed instructions.' : 'No candidate documents were available.');
    const matches = await traced('discovery.propose', { examined, topic: traceContent(topic) }, () => provider.propose(topic, evidence));
    if(provider.confirm){
        // Independent relevance selection considers all excerpts of each
        // proposed document. It can choose stronger original evidence, but
        // cannot approve a document outside the first candidate set.
        const proposedIds=new Set(matches.filter(m=>normal(m.quote).length>=16&&evidence.some(e=>e.id===m.evidenceId&&normal(e.content).includes(normal(m.quote)))).map(m=>evidence.find(e=>e.id===m.evidenceId)!.documentId));
        if(!proposedIds.size)return none('No matching documents could be verified from the sampled excerpts.');
        const candidates=evidence.filter(e=>proposedIds.has(e.documentId));
        const confirmed=await traced('discovery.confirm',{proposed:proposedIds.size},()=>provider.confirm!(topic,candidates));
        const seen=new Set<string>(),claims:AnswerDraft['claims']=[];
        for(const match of confirmed){
            const e=candidates.find(row=>row.id===match.evidenceId);
            if(!e||seen.has(e.documentId)||normal(match.quote).length<16)continue;
            const claim={text:e.documentName+' contains information relevant to '+topic+'.',supports:[{evidenceId:e.id,quote:match.quote}]};
            if(!validateDraft({status:'answered',claims:[claim],explanation:''},candidates).claims.length)continue;
            seen.add(e.documentId);claims.push(claim);
        }
        trace('discovery.independent_selection',{proposed:proposedIds.size,confirmed:seen.size,selectedEvidence:confirmed.map(m=>m.evidenceId)});
        if(!claims.length)return none('The proposed document matches could not be verified reliably.');
        const draft:AnswerDraft={status:'answered',claims,explanation:''};
        const question='Does each cited passage establish substantive relevance to the requested topic '+JSON.stringify(topic)+'? Reject unrelated subject matter, generic shared words, and isolated labels. The filename is only a source label. Judge the exact cited passage, not the previous selection.';
        const checks=await traced('discovery.verify',{proposed:claims.length},async()=>provider.review?provider.review(draft,candidates,question):(await provider.verify(draft,candidates,question))?claims.map(()=>true):claims.map(()=>false));
        if(checks.length!==claims.length)return none('The proposed document matches could not be verified reliably.');
        const verified=claims.filter((_,i)=>checks[i]===true);
        if(!verified.length)return none('No sampled passages independently established relevance to the requested topic.');
        const answer=validateDraft({...draft,claims:verified},candidates);
        if(!answer.claims.length)return none('The proposed document matches could not be verified reliably.');
        return {...answer,explanation:'Found '+verified.length+' independently verified matching '+(verified.length===1?'document':'documents')+'. '+coverage+(screened.flagged?' '+screenedEvidenceNotice:'')};
    }
    const seen = new Set<string>();
    const claims: AnswerDraft['claims'] = [];
    for (const match of matches.slice(0, 12)) {
        const e = evidence.find(item => item.id === match.evidenceId);
        if (!e || seen.has(e.documentId)) continue;
        // Use a server-owned file name; model-supplied identifiers are not trusted.
        const claim = { text: match.reason?`${e.documentName} — ${match.reason}`:`${e.documentName} is related to ${topic}.`, supports: [{ evidenceId: e.id, quote: match.quote }] };
        if (!validateDraft({ status: 'answered', claims: [claim], explanation: '' }, evidence).claims.length) continue;
        seen.add(e.documentId);
        claims.push(claim);
    }
    trace('discovery.proposed_matches', { proposed: matches.length, valid: claims.length, matchedDocuments: [...seen] });
    if (!claims.length) return none('No matching documents could be verified from the sampled excerpts.');
    const draft: AnswerDraft = { status: 'answered', claims, explanation: '' };
    const question = `Which documents are substantially related to the topic ${JSON.stringify(topic)}? A mere isolated label is not enough. Relevant concrete examples, measurements or procedures establish a relationship even if the exact topic words are absent. Verify each document-topic relationship and the stated reason independently using its exact citation.`;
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
