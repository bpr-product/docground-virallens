import type { AnswerDraft } from '../core/contracts.ts';
import type { Evidence } from './evidence.ts';
import type { HistoryTurn } from './routing.ts';
import { multiplyDecimal, subtractDecimal } from './calculations.ts';

const number='(?:\\d{1,3}(?:,\\d{3})+|\\d{1,12})(?:\\.\\d{1,6})?';
const currency='(?:INR|USD|EUR|GBP|CAD|AUD|JPY|SGD|AED|Rs\\.?|₹|\\$|€|£)';
const normalize=(s:string)=>s.normalize('NFKC').replace(/\s+/gu,' ').trim();
const escape=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const contains=(text:string,value:string)=>new RegExp(`(?<![\\p{L}\\p{N}_-])${escape(value)}(?![\\p{L}\\p{N}_-])`,'iu').test(text);
const numeric=(s:string)=>s.replaceAll(',','').replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'');
const unitName=(s:string)=>s.toLowerCase().replace(/\b(?:pieces?|pcs?)\b/g,'piece').replace(/\b(?:metres?|meters?)\b/g,'metre').replace(/(?:boxes)$/,'box').replace(/(?:sheets|units|packs|rolls|hours|days|items|pieces|feet)$/,(m)=>m==='feet'?'foot':m.slice(0,-1));
const currencyName=(s:string)=>/^(?:₹|rs\.?)$/i.test(s)?'INR':s.toUpperCase();
type Rate={item:string;amount:string;currency:string;unit:string;quote:string};

/** Recognize only source representations that prove the rate and its UOM in
 * one contiguous passage. Unsupported formats continue through the regular RAG
 * pipeline; no model-created numbers or inferred exchange rates are used. */
function rates(source:Evidence):Rate[] {
    if(source.extractionMethod==='ocr')return []; // do not turn uncertain OCR into exact money automatically
    if(source.kind==='table') {
        const content=source.content;
        const field=(labels:string)=>content.match(new RegExp(`^(?:${labels}):\\s*([^\\r\\n]+)$`,'im'))?.[1]?.trim();
        const item=field('SKU|Item code|Product code|Item ID|Product ID|Product|Material|Item');
        const unit=field('Unit|UOM|Unit of measure');
        const rate=content.match(new RegExp(`^(?:Unit price|Unit cost|Price per unit)\\s*\\((${currency})\\):\\s*(${number})\\s*$`,'im'));
        if(!item||!unit||!rate||content.length>1200||!/^[-\p{L}\p{N} _/]{1,80}$/u.test(item)||!/^[-\p{L}\p{N} /]{1,35}$/u.test(unit))return [];
        return [{item,amount:rate[2]!,currency:currencyName(rate[1]!),unit:unitName(unit),quote:content}];
    }
    const pattern=new RegExp(`(?:^|[.!?]\\s+|\\n)(?:Product |Item |Material )?([\\p{L}\\p{N}][\\p{L}\\p{N} _-]{0,60}?)\\s+(?:costs|is priced at|has a unit price of)\\s+(?:(${currency})\\s*(${number})|(${number})\\s*(${currency}))\\s+per\\s+([\\p{L}]+)(?=[.!?\\n]|$)`,'gimu');
    const result:Rate[]=[];
    for(const m of source.content.matchAll(pattern)) {
        const quote=m[0].replace(/^[.!?]\s+|^\n/,'').trim();
        result.push({item:m[1]!.trim(),amount:m[3]??m[4]!,currency:currencyName(m[2]??m[5]!),unit:unitName(m[6]!),quote});
    }
    return result;
}

/** A narrow deterministic operation, not a general math/price agent. The prior
 * answer must establish one item and one unit price, the user must request a
 * single explicit quantity, and its cited current chunk must still prove that
 * same rate. Conflicting retrieved rates, different units, taxes, and multi-item
 * calculations must be handled by the verified RAG pipeline or clarification. */
export function groundedUnitCost(question:string,previous:HistoryTurn|undefined,evidence:Evidence[]):AnswerDraft|null {
    if(!previous||previous.status!=='answered'||!previous.citations?.length||previous.sources.length!==1)return null;
    if(!/\b(?:price|cost|rate)\b/i.test(previous.question)||! /\b(?:price|cost|total|pay)\b/i.test(question))return null;
    if(!/\b(?:that|this|same|it)\b/i.test(question)||/\b(?:tax|gst|vat|discount|shipping|delivery|waste|markup|margin|convert|compare|difference|and|or|additional|extra|including|excluding|after|before)\b/i.test(question))return null;
    const q=question.normalize('NFKC');
    const quantities=[...q.matchAll(new RegExp(`(?<![\\p{L}\\p{N}.,-])(${number})\\s+([\\p{L}]+)\\b`,'gu'))];
    if(quantities.length!==1)return null;
    const qty=quantities[0]![1]!,askedUnit=unitName(quantities[0]![2]!);
    if(Number(numeric(qty))<=0||Number(numeric(qty))>1e9)return null;
    const remainder=q.replace(quantities[0]![0],' ');
    if(/\d/.test(remainder))return null;
    const previousSource=previous.sources[0]!;
    const matching=evidence.filter(e=>e.documentId===previousSource.documentId&&e.versionId===previousSource.versionId);
    const allRates=matching.flatMap(e=>rates(e).map(rate=>({rate,e})));
    const eligible=allRates.filter(({rate,e})=>{
        if(!contains(previous.question,rate.item)||!contains(previous.answer,rate.item))return false;
        if(!previous.citations!.some(c=>c.chunkId===e.chunkId&&c.documentId===e.documentId&&c.versionId===e.versionId&&normalize(e.content).includes(normalize(c.quote))))return false;
        // The verified previous answer must actually refer to this amount, currency
        // and UOM, rather than an unrelated quantity appearing in the same table.
        const prior=previous.answer.normalize('NFKC');
        const money=new RegExp(`(?:(${currency})\\s*(${number})|(${number})\\s*(${currency}))`,'giu');
        const amounts=[...prior.matchAll(money)];
        if(amounts.length!==1||numeric(amounts[0]![2]??amounts[0]![3]!)!==numeric(rate.amount)||currencyName(amounts[0]![1]??amounts[0]![4]!)!==rate.currency)return false;
        return new RegExp(`\\bper\\s+${escape(rate.unit)}s?\\b`,'i').test(prior)||new RegExp(`/\\s*${escape(rate.unit)}s?\\b`,'i').test(prior);
    });
    if(!eligible.length)return null;
    const {rate,e}=eligible[0]!;
    if(allRates.some(({rate:other})=>other.item.toLowerCase()===rate.item.toLowerCase()&&(numeric(other.amount)!==numeric(rate.amount)||other.currency!==rate.currency||other.unit!==rate.unit)))return null;
    if(askedUnit!=='unit'&&askedUnit!==rate.unit)return null;
    const total=multiplyDecimal(qty,rate.amount);
    if(total===null)return null;
    return {status:'answered',claims:[{text:`${qty} × ${rate.amount} ${rate.currency} = ${total} ${rate.currency} for ${rate.item}, using the listed price per ${rate.unit}.`,supports:[{evidenceId:e.id,quote:rate.quote}]}],explanation:''};
}

/** Compare an explicitly named item across the explicitly requested documents.
 * Every requested document must independently contain the same item, currency
 * and UOM. No missing values or hidden conversions can enter the result. */
export function groundedPriceComparison(question:string,evidence:Evidence[],documentIds:string[]|undefined):AnswerDraft|null {
    if(!documentIds||documentIds.length<2||documentIds.length>8||! /\b(?:compare|comparison|versus|vs\.?|difference)\b/i.test(question)||! /\b(?:price|cost|rate)s?\b/i.test(question))return null;
    if(/\b(?:tax|gst|vat|discount|shipping|delivery|waste|markup|margin|convert|including|excluding|after|before|cheapest|maximum|minimum|average|percentage|percent)\b/i.test(question))return null;
    // Price columns in a table or explicit price sentences, not arbitrary numbers.
    const candidates=evidence.filter(e=>documentIds.includes(e.documentId)).flatMap(e=>rates(e).filter(r=>contains(question,r.item)).map(rate=>({rate,e})));
    const subjects=new Set(candidates.map(c=>c.rate.item.toLowerCase()));
    if(subjects.size!==1)return null;
    const chosen:typeof candidates=[];
    for(const id of documentIds){
        const matches=candidates.filter(c=>c.e.documentId===id);
        if(!matches.length)return null;
        const first=matches[0]!;
        if(matches.some(c=>numeric(c.rate.amount)!==numeric(first.rate.amount)||c.rate.currency!==first.rate.currency||c.rate.unit!==first.rate.unit))return null;
        chosen.push(first);
    }
    const first=chosen[0]!.rate;
    if(!/^[A-Z]{3}$/.test(first.currency)||chosen.some(c=>c.rate.currency!==first.currency||c.rate.unit!==first.unit))return null;
    // Each fact stays associated with its own source. Compute a difference only
    // when requested and exactly two equivalent prices are present.
    const claims:AnswerDraft['claims']=chosen.map(({rate,e})=>({text:`${e.documentName}: ${rate.item} is ${rate.amount} ${rate.currency} per ${rate.unit}.`,supports:[{evidenceId:e.id,quote:rate.quote}]}));
    if(/\b(?:difference|how much more|how much less)\b/i.test(question)&&chosen.length===2){
        const a=chosen[0]!,b=chosen[1]!;
        // Values are decimals parsed by the same bounded numeric grammar.
        const difference=subtractDecimal(a.rate.amount,b.rate.amount);
        if(difference===null)return null;
        claims.push({text:`${a.e.documentName} minus ${b.e.documentName}: ${a.rate.amount} − ${b.rate.amount} = ${difference} ${first.currency} per ${first.unit}.`,supports:[{evidenceId:a.e.id,quote:a.rate.quote},{evidenceId:b.e.id,quote:b.rate.quote}]});
    }
    return {status:'answered',claims,explanation:''};
}
