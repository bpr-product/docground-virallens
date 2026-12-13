import {AppError} from '../core/errors.ts';
import type {Evidence} from './evidence.ts';
import {discoveryGroups,type DiscoveryMatch} from './discovery.ts';
import {answerLimits} from '../core/contracts.ts';

/** Restricted Damerau-Levenshtein for a corpus-grounded spelling suggestion,
 * not semantic synonym expansion. Never change identifiers or short tokens. */
function distance(a:string,b:string):number{
    const m=Array.from({length:a.length+1},()=>Array<number>(b.length+1).fill(0));
    for(let i=0;i<=a.length;i++)m[i]![0]=i;
    for(let j=0;j<=b.length;j++)m[0]![j]=j;
    for(let i=1;i<=a.length;i++)for(let j=1;j<=b.length;j++){
        m[i]![j]=Math.min(m[i-1]![j]!+1,m[i]![j-1]!+1,m[i-1]![j-1]!+(a[i-1]===b[j-1]?0:1));
        if(i>1&&j>1&&a[i-1]===b[j-2]&&a[i-2]===b[j-1])m[i]![j]=Math.min(m[i]![j]!,m[i-2]![j-2]!+1);
    }
    return m[a.length]![b.length]!;
}
export function corpusSpellingHint(topic:string,evidence:Evidence[]):string|undefined{
    const words=new Set(evidence.flatMap(e=>e.content.toLowerCase().match(/\b[a-z]{6,30}\b/g)??[]));
    const result=topic.replace(/\b[a-z]{6,30}\b/gi,original=>{
        const token=original.toLowerCase();
        if(words.has(token))return original;
        const allowed=token.length>=10?2:1;
        let best=allowed+1,chosen:string[]=[];
        for(const word of words){
            if(Math.abs(word.length-token.length)>allowed||word[0]!==token[0])continue;
            const d=distance(token,word);
            if(d<best){best=d;chosen=[word];}else if(d===best)chosen.push(word);
        }
        return best<=allowed&&chosen.length===1?chosen[0]!:original;
    });
    return result===topic?undefined:result;
}
export function decodeRelevanceSelection(value:unknown,evidence:Evidence[]):DiscoveryMatch[]{
    const groups=discoveryGroups(evidence);
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==groups.length)
        throw new AppError(503,'AI_INVALID_RESPONSE','Invalid relevance selection response.',true);
    const record=value as Record<string,unknown>,result:DiscoveryMatch[]=[];
    for(const group of groups){
        const chosen=record[group.key];
        if(chosen==='not_established')continue;
        const row=group.evidence.find(e=>e.id===chosen);
        if(!row||row.content.trim().length<16||row.content.length>answerLimits.quoteChars)
            throw new AppError(503,'AI_INVALID_RESPONSE','Invalid relevance evidence alias.',true);
        result.push({evidenceId:row.id,quote:row.content});
    }
    return result;
}
