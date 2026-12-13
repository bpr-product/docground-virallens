import type { Answer,AnswerDraft } from '../core/contracts.ts';
import { screenEvidence,validateDraft,type Evidence } from './evidence.ts';
import { oneEdit } from './document-requests.ts';

/** Recognize an explicit search for files by subject, separately from library
 * inventory, comparisons, references and requests for facts inside a PDF.
 * The topic remains the user's own words, not a fabricated file name. */
export function documentSearchTopic(question:string):string|undefined{
    if(question.length>220||/[\r\n;.!?].+[\p{L}\p{N}]/u.test(question.trim()))return;
    const q=question.normalize('NFKC').trim().replace(/[.!?]+$/,'').trim().replace(/\s+/g,' ')
        // Normalize only an explicit relation operator. The subject words and
        // original question remain unchanged for semantic retrieval.
        .replace(/\b([a-z]{6,9})\s+to\b/gi,(whole,word:string)=>oneEdit(word.toLowerCase(),'related')?'related to':whole);
    const noun='(?:documents?|pdfs?|files?|reports?|docs?)';
    const prefix='(?:do (?:i|we) have|are there|have (?:i|we) uploaded|give me|show(?: me)?|find(?: me)?|list)';
    const subject=new RegExp('^(?:please )?'+prefix+' (?:any |all |the |my |our |some )?(.+?) '+noun+'(?: (?:in (?:my|our|the) (?:library|workspace)|please))?$','iu').exec(q)?.[1];
    const predicate=new RegExp('^(?:which|what|find|show me|list) (?:of )?(?:my |our |the )?'+noun+' (?:contain(?:s|ing)?|mention(?:s|ing)?|discuss(?:es|ing)?|describe(?:s)?|about) (.+?)$','iu').exec(q)?.[1];
    const relation=new RegExp('^(?:please )?(?:'+prefix+'|which|what|how many) (?:of )?(?:any |all |the |my |our |some )?'+noun+' (?:(?:are|that are) )?(?:related to|about|regarding|concerning|on) (.+?)$','iu').exec(q)?.[1];
    const topic=(subject??predicate??relation)?.trim();
    if(!topic||topic.length>100||!/^[\p{L}\p{N}][\p{L}\p{N}\s_/-]*$/u.test(topic))return;
    const tokens=topic.split(/\s+/);
    if(tokens.length>7||tokens.some(t=>/^(?:all|any|some|every|each|both|other|another|this|that|these|those|it|its|their|my|our|the|a|an|of|for|in|from|with|without|about|related|and|or|not|no|except|only|more|less|than|most|least|largest|smallest|latest|newest|oldest|first|last|previous|current|uploaded|updated|replaced|searchable|partially|partial|ready|failed|processing|queued|pending|unreadable|unindexed|status|size|page|pages|count|total|when|where|who|why|how|what|which|have|has|is|are|was|were|do|does|did|show|give|list|find|explain|summarize|compare|contain|contains|say|says|support|supports|answer|answers|citation|citations|source|sources|document|documents|pdf|pdfs|file|files|report|reports|doc|docs)$/i.test(t)))return;
    return topic;
}

/** This is literal passage retrieval, not an inference that a document is
 * substantially about the topic. Require every word in the same quoted
 * passage (allowing only simple plural inflection). */
const terms=(s:string)=>(s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]);
const singular=(s:string)=>s.length>3&&s.endsWith('s')&&!/(?:ss|us|is)$/u.test(s)?s.slice(0,-1):s;
export function literalDocumentMatches(topic:string,retrieved:Evidence[]):Answer|undefined{
    const wanted=[...new Set(terms(topic).map(singular))];
    if(!wanted.length)return;
    const screened=screenEvidence(retrieved);
    const best=new Map<string,Evidence>();
    for(const e of screened.evidence){
        const quote=e.content.normalize('NFKC').replace(/\s+/gu,' ').trim();
        if(quote.length<16||quote.length>1200)continue;
        const have=new Set(terms(quote).map(singular));
        if(!wanted.every(w=>have.has(w)))continue;
        const prior=best.get(e.documentId);
        // Prefer substantive passages over a detached heading.
        if(!prior||Math.min(quote.length,500)>Math.min(prior.content.length,500))best.set(e.documentId,e);
    }
    const claims:AnswerDraft['claims']=[...best.values()].slice(0,12).map(e=>({text:e.documentName+' — matching text on page '+e.pageNumber+'.',supports:[{evidenceId:e.id,quote:e.content}]}));
    if(!claims.length)return;
    const answer=validateDraft({status:'answered',claims,explanation:''},screened.evidence);
    if(answer.status!=='answered'||answer.claims.length!==claims.length)return;
    return {...answer,contextRole:'discovery',explanation:'Showing '+claims.length+' '+(claims.length===1?'document':'documents')+' with matching extracted text for “'+topic+'”. Open Answer details to inspect the passages. This is a text search; files using different wording may be missed.'+(screened.flagged?' Potential model-directed instructions were excluded.':'')};
}

/** Resolve the discourse topic, not a document ID or an earlier fact.
 * A failed discovery has no verified source, but the user's immediately
 * preceding request can still identify what they want to learn about.
 * Fresh retrieval and normal claim verification are mandatory. */
export function continuationTopic(question:string,history:{question:string;status?:string;contextRole?:string}[]):string|undefined{
    const q=question.normalize('NFKC').trim().replace(/[.!?]+$/,'').trim().replace(/\s+/g,' ')
        .replace(/^(?:okay|ok|sure|yes|alright)[,\s]+/i,'');
    if(!/^(?:(?:give|show|provide)(?: me)? (?:all |the |some |more )?(?:information|details|facts|(?:a )?summary|(?:an )?overview)(?: (?:that )?you have)? (?:about|on|of|from)|tell me (?:more )?about|summari[sz]e|explain) (?:the |this |that |these |those )?(?:documentation|documents?|reports?|pdfs?|files?|docs?)$/i.test(q))return;
    const latest=history.at(-1);
    if(!latest||latest.contextRole!=='discovery'||!['answered','insufficient_evidence'].includes(latest.status??''))return;
    // A successful singular file reference belongs to documentSummaryScope.
    if(latest.status==='answered'&&/\b(?:summari[sz]e|summary|overview)\b/i.test(q)&&/\b(?:this|that|the) (?:document|pdf|report|file)\b/i.test(q))return;
    return documentSearchTopic(latest.question);
}
