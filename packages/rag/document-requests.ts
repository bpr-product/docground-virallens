/** Interpret the operation separately from its document label. These narrow,
 * unambiguous application requests need no model-generated turn number.
 * Unrecognized or compound requests remain with the semantic planner. */
export type DocumentTarget = {
    kind:'reference'|'filename'|'alias';
    text:string;
    explicitDocument:boolean;
};
export type DocumentRequest = {
    kind:'uploaded'|'version_uploaded'|'pages'|'size'|'status'|'summary';
    target:DocumentTarget;
};

/** One insertion, deletion, substitution, or adjacent transposition.
 * Only used for sufficiently long, alphabetic short labels and known words. */
export function oneEdit(a:string,b:string):boolean {
    if(a===b)return true;
    if(Math.abs(a.length-b.length)>1)return false;
    if(a.length>b.length)return oneEdit(b,a);
    let i=0;
    while(i<a.length&&a[i]===b[i])i++;
    if(a.length!==b.length)return a.slice(i)===b.slice(i+1);
    return a.slice(i+1)===b.slice(i+1)||
        (i+1<a.length&&a[i]===b[i+1]&&a[i+1]===b[i]&&a.slice(i+2)===b.slice(i+2));
}
const words=['document','documents','report','reports','file','files','pdf','pdfs','doc','docs'];
function documentNoun(word:string):string|undefined {
    if(words.includes(word))return word;
    if(word.length<6)return;
    const matches=words.filter(n=>n.length>=6&&oneEdit(n,word));
    // A typo shared by singular/plural forms must not silently mean a set.
    return matches.length===1?matches[0]:undefined;
}
const uploadVerb=(word:string,expected:string)=>word.toLowerCase()===expected||
    (word.length===expected.length&&Array.from(expected).some((_,i)=>i+1<expected.length&&expected.slice(0,i)+expected[i+1]+expected[i]+expected.slice(i+2)===word.toLowerCase()));

/** Only a standalone document target. A request with content clauses, a
 * comparison, a superlative or a set must not lose those constraints here. */
function targetOf(raw:string):DocumentTarget|undefined {
    const text=raw.trim().replace(/\s+please$/i,'').replace(/^["'“‘]|["'”’]$/g,'').trim();
    if(!text||text.length>255||/[?!;\r\n]/.test(text)||
        /\b(?:according to|in the report|in the document|and then)\b/i.test(text)||
        /\b(?:and|or)\s+(?:when|what|how|which|why|who|show|list|summari[sz]e|explain|compare|give|tell|did|does|is|are|was|were)\b/i.test(text))return;
    if(/\.pdf$/i.test(text)){
        if((text.match(/\.pdf\b/gi)?.length??0)!==1)return;
        return {kind:'filename',text,explicitDocument:true};
    }
    if(!/^[\p{L}\p{N}_ -]+$/u.test(text))return;
    const q=text.normalize('NFKC').toLowerCase().replace(/\s+/g,' ');
    if(/^(?:it|this|that|the one|this one|that one)$/i.test(q))return {kind:'reference',text:q,explicitDocument:false};
    const tokens=q.replace(/^(?:the|my|our|this|that)\s+/,'').split(' ');
    const noun=documentNoun(tokens.at(-1)??'');
    const explicitDocument=!!noun;
    if(noun){
        if(['documents','reports','files','pdfs','docs'].includes(noun))return;
        tokens.pop();
    }
    if(!tokens.length)return explicitDocument?{kind:'reference',text:q,explicitDocument:true}:undefined;
    if(tokens.length>8||tokens.some(t=>/^(?:all|both|every|each|other|another|any|latest|newest|largest|smallest|most|least|first|last|previous|next|original|current|version|after|before|in|inside|according|from|of|where|when|how|what|who|which|why|have|has|is|are|was|were|did|do|does|and|or|say|says|contain|contains|section|chapter|appendix|paragraph|answer|reply|response)$/.test(t)))return;
    return {kind:'alias',text:tokens.join(' '),explicitDocument};
}

export function documentRequest(question:string):DocumentRequest|undefined {
    if(question.length>400||/[\r\n;]/.test(question))return;
    const q=question.trim().replace(/[?!]+$/,'').trim().replace(/\.$/,'').trim().replace(/\s+/g,' ');
    const make=(kind:DocumentRequest['kind'],raw:string):DocumentRequest|undefined=>{
        const target=targetOf(raw);
        return target?{kind,target}:undefined;
    };
    const uploaded=(raw:string):DocumentRequest|undefined=>{
        const version=/^(?:the )?(?:current|latest|new|replacement) version of\s+/i;
        return make(version.test(raw)?'version_uploaded':'uploaded',raw.replace(version,''));
    };
    const active=/^when (did|have) (?:i|we) (?:first )?([a-z]+)\s+(.+)$/i.exec(q);
    if(active&&uploadVerb(active[2]!,active[1]!.toLowerCase()==='did'?'upload':'uploaded'))return uploaded(active[3]!);
    const passive=/^when (?:was|were) (.+?) ([a-z]+)$/i.exec(q);
    if(passive&&uploadVerb(passive[2]!,'uploaded'))return uploaded(passive[1]!);
    const date=/^(?:(?:what is|what was|tell me|show me) )?(?:the )?(?:upload (?:date|time)|date of upload) (?:of|for)\s+(.+)$/i.exec(q);
    if(date)return uploaded(date[1]!);
    const pages=/^how many pages (?:(?:does|do|did|has|have|are there in|are in|in|of) )?(.+?)(?: (?:have|has|contain|contains))?$/i.exec(q)
        ?? /^(?:what is|what was|tell me) (?:the )?page count (?:of|for)\s+(.+)$/i.exec(q);
    if(pages){
        const request=make('pages',pages[1]!);
        if(request&&(request.target.kind!=='alias'||request.target.explicitDocument))return request;
    }
    const size=/^(?:(?:what is|tell me|show me) )?(?:the )?file size (?:of|for)\s+(.+)$/i.exec(q);
    if(size)return make('size',size[1]!);
    const status=/^(?:(?:what is|tell me|show me) )?(?:the )?(?:processing|indexing|upload) status (?:of|for)\s+(.+)$/i.exec(q);
    if(status)return make('status',status[1]!);
    const summary=/^(?:(?:please )?(?:give|show|provide) me (?:a |the )?(?:quick |brief |short |concise )?(?:summary|overview) (?:of|for|about)|(?:please )?summari[sz]e|(?:please )?(?:a |the )?(?:summary|overview) (?:of|for|about))\s+(.+)$/i.exec(q);
    if(summary)return make('summary',summary[1]!);
}

/** A list of the user's own uploads, not a count, topic filter or compound
 * inventory request. Tolerate the same upload-verb transpositions. */
export function isPlainUploadList(question:string):boolean {
    const q=question.trim().replace(/[?!.,]+$/,'').trim().replace(/\s+/g,' ');
    const match=/^(?:give me|show me|list|what are|which are) (?:all )?(?:the |my )?(documents|pdfs|files|reports|docs) (?:i|we) (?:have )?([a-z]+)$/i.exec(q);
    return !!match&&uploadVerb(match[2]!,'uploaded');
}

const labelWords=(text:string)=>text.normalize('NFKC').toLowerCase().replace(/\.pdf$/i,'').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** Match only names in the caller's authorized scope. Exact token sequences
 * outrank a single small spelling error; ties remain ambiguous. Never fuzzy
 * match a full filename, a number or a short identifier. */
export function matchDocumentAlias<T extends {name:string}>(alias:string,docs:T[]):T[] {
    const query=labelWords(alias);
    if(!query.length||query.length>8)return [];
    const rank=(name:string):number=>{
        const tokens=labelWords(name);
        let best=0;
        for(let start=0;start+query.length<=tokens.length;start++){
            let edits=0,valid=true;
            for(let i=0;i<query.length;i++){
                const a=query[i]!,b=tokens[start+i]!;
                if(a===b)continue;
                if(a.length<6||b.length<6||!/^\p{L}+$/u.test(a)||!/^\p{L}+$/u.test(b)||!oneEdit(a,b)||++edits>1){valid=false;break;}
            }
            if(valid)best=Math.max(best,edits===0?2:1);
        }
        return best;
    };
    const candidates=docs.map(doc=>({doc,rank:rank(doc.name)})).filter(x=>x.rank>0);
    const best=Math.max(0,...candidates.map(c=>c.rank));
    return candidates.filter(c=>c.rank===best).map(c=>c.doc);
}
