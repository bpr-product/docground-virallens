import type {AnswerDraft} from '../core/contracts.ts';
import {answerLimits} from '../core/contracts.ts';
import type {Evidence} from './evidence.ts';
/** Provider-neutral, flat claim transport. Models choose existing passage
 * aliases; the server owns every actual quotation and citation identifier.
 * The wire contract has no nested arrays to silently drop. */
export function draftSlotCount(question:string):number{
    if(/\b(?:all|every|each|complete|entire|full|summari[sz]e|summary|overview|compare|comparison|across|both)\b/i.test(question))return answerLimits.claims;
    return 8;
}
/** Large chunks become contiguous, individually citable windows. Original
 * text and chunk identity are preserved; no concatenation across sources.
 * Called only AFTER instruction screening. */
export function citationWindows(rows:Evidence[]):Evidence[]{
    const result:Evidence[]=[];let next=Math.max(0,...rows.map(e=>Number(/^E(\d+)$/.exec(e.id)?.[1]??0)));
    const limit=answerLimits.quoteChars;
    for(const row of rows){
        if(row.content.length<=limit){result.push(row);continue;}
        let start=0;
        while(start<row.content.length){
            let end=Math.min(row.content.length,start+limit);
            if(end<row.content.length){
                const part=row.content.slice(start,end);
                const boundary=Math.max(part.lastIndexOf('\n'),part.lastIndexOf('. '),part.lastIndexOf(' '));
                if(boundary>limit*.65)end=start+boundary+1;
            }
            const content=row.content.slice(start,end).trim();
            if(content.length>=5)result.push({...row,id:'E'+(++next),content});
            if(end===row.content.length)break;
            start=Math.max(start+1,end-100);
        }
    }
    return result;
}
/** Malformed slots remain invalid claims for claim-level validation, not
 * silently accepted or discarded. Exact quote validation still runs later. */
export function decodeClaimSlots(value:Record<string,unknown>,evidence:Evidence[],slots:number):AnswerDraft{
    const raw=value.status;
    const status=raw==='answered'||raw==='conflicting_evidence'||raw==='clarification_required'||raw==='insufficient_evidence'?raw:'insufficient_evidence';
    const claims:AnswerDraft['claims']=[];
    if(status==='answered'||status==='conflicting_evidence'){
        const sources=new Map(evidence.map(e=>[e.id,e]));
        for(let i=1;i<=slots;i++){
            const v=value['claim_'+i];
            if(typeof v!=='string'||!v.trim())continue;
            const text=v.trim();
            const primary=value['source_'+i];
            const secondary=value['source_'+i+'_b'];
            const aliases=typeof primary==='string'&&primary!=='none'&&primary.trim()?[primary.trim()]:[];
            if(aliases.length&&typeof secondary==='string'&&secondary!=='none'&&secondary.trim())aliases.push(secondary.trim());
            const valid=aliases.length>0&&aliases.length<=answerLimits.supports&&new Set(aliases).size===aliases.length&&aliases.every(id=>/^E\d{1,5}$/.test(id)&&sources.has(id));
            claims.push({text,supports:valid?aliases.map(id=>({evidenceId:id,quote:sources.get(id)!.content})):[]});
        }
    }
    return {status,claims,explanation:''};
}
