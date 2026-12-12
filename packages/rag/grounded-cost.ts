import type { Answer, AnswerDraft } from '../core/contracts.ts';
import type { Evidence } from './evidence.ts';
import type { HistoryTurn } from './routing.ts';
import { multiplyDecimal, subtractDecimal } from './calculations.ts';
import { unitPriceIntent } from './cache-keys.ts';

const number='(?:\\d{1,3}(?:,\\d{3})+|\\d{1,12})(?:\\.\\d{1,6})?';
const currency='(?:INR|USD|EUR|GBP|CAD|AUD|JPY|SGD|AED|Rs\\.?|₹|\\$|€|£)';
const normalize=(s:string)=>s.normalize('NFKC').replace(/\s+/gu,' ').trim();
const displayIdentifier=(s:string)=>s.normalize('NFKC').replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/gu,'-');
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
        const item=field('SKU|Item code|Product code|Part code|Part number|Item number|Catalog number|Item ID|Product ID|Product|Material|Item');
        const unit=field('Unit|UOM|Unit of measure|Pricing unit|Sales unit');
        const rate=content.match(new RegExp(`^(?:Unit price|Unit cost|Unit rate|Price per unit)\\s*\\((${currency})\\):\\s*(${number})\\s*$`,'im'));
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

function moneyMatches(text:string,rate:Rate,explicitUnitQuestion=false):boolean {
    const prior=displayIdentifier(text);
    if(/\b(?:not|never|incorrect|instead|no longer)\b/i.test(prior))return false;
    const money=new RegExp(`(?:(${currency})\\s*(${number})|(${number})\\s*(${currency}))`,'giu');
    const amounts=[...prior.matchAll(money)];
    if(amounts.length!==1||numeric(amounts[0]![2]??amounts[0]![3]!)!==numeric(rate.amount)||currencyName(amounts[0]![1]??amounts[0]![4]!)!==rate.currency)return false;
    const correctUnit=new RegExp(`\\bper\\s+${escape(rate.unit)}s?\\b`,'i').test(prior)||new RegExp(`/\\s*${escape(rate.unit)}s?\\b`,'i').test(prior);
    // A previous verified answer may omit the UOM. Its cited source row
    // must still prove the rate and the requested unit independently.
    const explicitlyWrongUnit=/\bper\s+(?!unit\b)[\p{L}]+|\/\s*[\p{L}]+/iu.test(prior)&&!correctUnit;
    return contains(prior,rate.item)&&(correctUnit||(explicitUnitQuestion&&!explicitlyWrongUnit&&/\bunit (?:price|rate|cost)\b/i.test(prior)&&!/\b(?:total|subtotal|discount|including|tax)\b/i.test(prior)));
}
function explicitRates(item:string,evidence:Evidence[]){return evidence.flatMap(e=>rates(e).filter(r=>r.item.toLowerCase()===item.toLowerCase()).map(rate=>({rate,e})));}
function equivalent(a:Rate,b:Rate){return numeric(a.amount)===numeric(b.amount)&&a.currency===b.currency&&a.unit===b.unit;}
/** Treat "current" as a request for the rate listed in the active uploaded
 * version, not a live market price. Keep the cache intent narrower. */
export function listedUnitPriceIntent(question:string):string|null {
    const q=question.trim().replace(/\s+([?!.])$/,'$1').replace(/\s+/g,' ');
    const ordinary=unitPriceIntent(q);
    if(ordinary)return ordinary;
    const item=/^(?:what is|what['’]s) (?:the )?(?:(?:current|listed|standard) )?unit (?:price|cost|rate) (?:of|for) (?:(?:product|item|part)(?: code| number)? )?([A-Za-z0-9][A-Za-z0-9_-]{1,39})\??$/i.exec(q)?.[1];
    return item&&/[a-z]/i.test(item)&&/\d/.test(item)?item:null;
}
/** A small fast path for a plain unit-price request in one fully searchable
 * selected document. Ambiguous or unsupported formats use verified RAG. */
export function groundedDirectPrice(question:string,evidence:Evidence[]):AnswerDraft|null {
    const item=listedUnitPriceIntent(question);if(!item)return null;
    const matches=explicitRates(item,evidence),first=matches[0];
    if(!first||matches.some(m=>m.e.documentId!==first.e.documentId||m.e.versionId!==first.e.versionId||m.rate.item!==first.rate.item||!equivalent(m.rate,first.rate)))return null;
    return {status:'answered',claims:[{text:`${first.rate.item} costs ${first.rate.amount} ${first.rate.currency} per ${first.rate.unit}.`,supports:[{evidenceId:first.e.id,quote:first.rate.quote}]}],explanation:''};
}
/** Only an independently verified single-source unit-rate answer with current
 * source evidence is eligible for semantic intent reuse. Never reuse based on
 * approximate vector similarity or a model's unverified equivalence claim. */
export function verifiedUnitPrice(question:string,answer:Answer,evidence:Evidence[]):boolean {
    const item=unitPriceIntent(question);
    if(!item||answer.status!=='answered'||answer.claims.length!==1||!answer.citations.length)return false;
    const matches=explicitRates(item,evidence),first=matches[0];
    if(!first||matches.some(m=>m.e.documentId!==first.e.documentId||m.e.versionId!==first.e.versionId||!equivalent(m.rate,first.rate)))return false;
    // Require the exact deterministic rate statement and full source-rate
    // quotation, not just the presence of a number in an arbitrary sentence.
    const canonical=`${first.rate.item} costs ${first.rate.amount} ${first.rate.currency} per ${first.rate.unit}.`;
    return normalize(answer.claims[0]!.text)===normalize(canonical)&&answer.citations.every(c=>matches.some(m=>m.e.chunkId===c.chunkId&&m.e.documentId===c.documentId&&m.e.versionId===c.versionId&&normalize(c.quote)===normalize(m.rate.quote)));
}
/** Recognize a single quantity of the previously identified item, without
 * swallowing additional terms, taxes, conversions, dates or other products. */
export function quantityQuestion(question:string):{qty:string;unit:string}|null{
    const q=question.normalize('NFKC').trim().replace(/[?!.]+$/,'').trim().replace(/\s+/g,' ');
    const subject='(?:of\\s+(?:those|these|the same)\\s+)?';
    const unit='([\\p{L}]+)';
    const suffix='(?:\\s+of\\s+(?:(?:that|this|the same)\\s+(?:product|item|material|part)|it|that|this|them))?';
    const amount='('+number+')\\s+'+subject+unit+suffix;
    const variants=[
        new RegExp('^(?:what about|how about|and)\\s+'+amount+'$','iu'),
        new RegExp('^(?:what (?:would|will)|how much (?:would|will|does|do))\\s+(?:be\\s+)?'+amount+'(?:\\s+cost)?$','iu'),
        new RegExp('^(?:calculate|compute|give me|tell me)\\s+(?:the\\s+)?(?:total\\s+)?(?:cost|price)\\s+(?:of|for)\\s+'+amount+'$','iu')
    ];
    const match=variants.map(v=>v.exec(q)).find(Boolean);
    if(!match)return null;
    const qty=match[1]!;
    return Number(numeric(qty))>0&&Number(numeric(qty))<=1e9?{qty,unit:unitName(match[2]!)}:null;
}
function priorCalculationMatches(previous:HistoryTurn,rate:Rate):boolean{
    const prior=quantityQuestion(previous.question);if(!prior||(prior.unit!=='unit'&&prior.unit!==rate.unit))return false;
    const expected=multiplyDecimal(prior.qty,rate.amount);if(expected===null)return false;
    // Validate the entire prior deterministic equation, subject, currency, UOM
    // and quantity. The total is never interpreted as the next unit price.
    const match=new RegExp(`^(${number}) × (${number}) ${escape(rate.currency)} = (${number}) ${escape(rate.currency)} for ${escape(rate.item)}, using the listed price per ${escape(rate.unit)}\\.$`,'u').exec(previous.answer.trim());
    return !!match&&numeric(match[1]!)===numeric(prior.qty)&&numeric(match[2]!)===numeric(rate.amount)&&numeric(match[3]!)===numeric(expected);
}
/** Re-read the current cited source for each follow-up, including repeated
 * quantity-only follow-ups. No previous total is used as a new unit price. */
export function groundedUnitCost(question:string,previous:HistoryTurn|undefined,evidence:Evidence[]):AnswerDraft|null {
    if(!previous||previous.status!=='answered'||!previous.citations?.length||previous.sources.length!==1)return null;
    const requested=quantityQuestion(question);if(!requested)return null;
    const previousSource=previous.sources[0]!;
    const matching=evidence.filter(e=>e.documentId===previousSource.documentId&&e.versionId===previousSource.versionId);
    const allRates=matching.flatMap(e=>rates(e).map(rate=>({rate,e})));
    const eligible=allRates.filter(({rate,e})=>{
        if(!previous.citations!.some(c=>c.chunkId===e.chunkId&&c.documentId===e.documentId&&c.versionId===e.versionId&&normalize(e.content).includes(normalize(c.quote))))return false;
        const unitPrice=/\b(?:price|cost|rate)\b/i.test(previous.question)&&contains(displayIdentifier(previous.question),rate.item)&&moneyMatches(previous.answer,rate,/\bunit (?:price|rate|cost)\b/i.test(previous.question));
        return unitPrice||priorCalculationMatches(previous,rate);
    });
    if(!eligible.length)return null;
    const {rate,e}=eligible[0]!;
    if(eligible.some(v=>v.rate.item!==rate.item||!equivalent(v.rate,rate))||allRates.some(({rate:other})=>other.item.toLowerCase()===rate.item.toLowerCase()&&!equivalent(other,rate)))return null;
    if(requested.unit!=='unit'&&requested.unit!==rate.unit)return null;
    const total=multiplyDecimal(requested.qty,rate.amount);
    if(total===null)return null;
    return {status:'answered',claims:[{text:`${requested.qty} × ${rate.amount} ${rate.currency} = ${total} ${rate.currency} for ${rate.item}, using the listed price per ${rate.unit}.`,supports:[{evidenceId:e.id,quote:rate.quote}]}],explanation:''};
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
