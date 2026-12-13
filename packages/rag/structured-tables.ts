import type {Answer,AnswerDraft} from '../core/contracts.ts';
import {answerLimits} from '../core/contracts.ts';
import {screenEvidence,validateDraft,type Evidence} from './evidence.ts';
import {AppError} from '../core/errors.ts';
export type TableDescriptor={
    key:string;documentId:string;versionId:string;documentName:string;pageNumber:number;table:number;
    rowCount:number;headers:string[];heading:string;sample:string[];
};
export type TableCatalog={tables:TableDescriptor[];complete:boolean};
export type TableRow=Evidence&{structure:unknown;ordinal:number};
export const tablePolicy=Object.freeze({maxTables:24,maxRows:120,maxCellChars:700,maxHeaderChars:120});
const normal=(s:string)=>s.normalize('NFKC').replace(/\s+/gu,' ').trim();
function record(value:unknown):Record<string,unknown>|undefined{
    return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
}
export function sourceStrings(value:unknown,max:number):string[]|undefined{
    if(!Array.isArray(value)||!value.length||value.length>48||value.some(v=>typeof v!=='string'||v.length>max))return;
    return value as string[];
}
/** A provider may select existing table aliases only. No row values, SQL,
 * document IDs or invented predicates are accepted from the model. */
export function decodeTableSelection(value:unknown,tables:TableDescriptor[]):string[]{
    const obj=record(value);
    if(!obj||Object.keys(obj).length!==tables.length||tables.some(t=>!Object.hasOwn(obj,t.key)||!['include','exclude'].includes(String(obj[t.key]))))
        throw new AppError(503,'AI_INVALID_RESPONSE','Invalid table selection response.',true);
    return tables.filter(t=>obj[t.key]==='include').map(t=>t.key);
}
export function matchingSelections(first:string[],second:string[],tables:TableDescriptor[]):TableDescriptor[]{
    const a=new Set(first),b=new Set(second);
    if(!a.size||a.size!==first.length||b.size!==second.length||a.size!==b.size||first.some(k=>!b.has(k)||!tables.some(t=>t.key===k)))return [];
    return tables.filter(t=>a.has(t.key));
}
/** Each emitted cell must agree with the parser's original labeled row,
 * including row identity. Never repair, infer, or combine split/duplicate rows.
 * A partial PDF can support extracted rows, but not full-source completeness. */
function validatedRow(row:TableRow,table:TableDescriptor):{number:number;claim:AnswerDraft['claims'][number]}|undefined{
    const s=record(row.structure),headers=sourceStrings(s?.headers,tablePolicy.maxHeaderChars),cells=sourceStrings(s?.cells,tablePolicy.maxCellChars);
    if(row.kind!=='table'||row.extractionMethod!=='pdf_text'||!s||s.table!==table.table||!Number.isSafeInteger(s.row)||Number(s.row)<1||
        row.documentId!==table.documentId||row.versionId!==table.versionId||row.pageNumber!==table.pageNumber||
        !headers||!cells||headers.length!==cells.length||headers.length!==table.headers.length||
        headers.some((h,i)=>normal(h)!==normal(table.headers[i]!))||new Set(headers.map(normal)).size!==headers.length||
        screenEvidence([row]).flagged||normal(row.content).length>answerLimits.quoteChars)return;
    const lines=row.content.split(/\r?\n/).map(normal);
    if(!lines.includes('Table '+(table.table+1)+', row '+s.row))return;
    if(!cells.some(c=>normal(c))||headers.some((h,i)=>!lines.includes(normal(h+': '+(cells[i]||'[empty]')))))return;
    const text=headers.map((h,i)=>normal(h)+': '+(normal(cells[i]!)||'[empty]')).join(' · ');
    if(text.length>answerLimits.claimChars)return;
    return {number:Number(s.row),claim:{text,supports:[{evidenceId:row.id,quote:row.content}]}};
}
export function tableAnswer(tables:TableDescriptor[],rows:TableRow[],complete:boolean,extractionIncomplete:string[]=[]):Answer|undefined{
    if(!tables.length||!complete||tables.length>tablePolicy.maxTables)return;
    const total=tables.reduce((n,t)=>n+t.rowCount,0);
    if(total<1||total>tablePolicy.maxRows||rows.length!==total)return;
    const claims:Answer['claims']=[],citations:Answer['citations']=[],sections:NonNullable<Answer['catalogSections']>=[];
    for(const table of tables){
        const group=rows.filter(r=>r.documentId===table.documentId&&r.versionId===table.versionId&&r.pageNumber===table.pageNumber&&record(r.structure)?.table===table.table);
        if(group.length!==table.rowCount)return;
        const checked=group.map(row=>({row,parsed:validatedRow(row,table)}));
        if(checked.some(r=>!r.parsed))return;
        checked.sort((a,b)=>a.parsed!.number-b.parsed!.number);
        const first=checked[0]?.parsed?.number;
        if((first!==1&&first!==2)||checked.some((r,i)=>r.parsed!.number!==first+i))return;
        const start=claims.length;
        for(const {row,parsed} of checked){
            const one=validateDraft({status:'answered',claims:[parsed!.claim],explanation:''},[row]);
            if(one.status!=='answered'||one.claims.length!==1||one.citations.length!==1)return;
            citations.push({...one.citations[0]!,claimIndex:claims.length});claims.push(one.claims[0]!);
        }
        sections.push({label:table.documentName+' — page '+table.pageNumber+', table '+(table.table+1),start,end:claims.length});
    }
    return {status:'answered',claims,citations,catalogSections:sections,explanation:'Listed '+claims.length+' extracted rows from '+tables.length+' relevant '+(tables.length===1?'table':'tables')+'. Each row is copied from and checked against its source. This is the listed document data, not a live inventory record.'+(extractionIncomplete.length?' Extraction may be incomplete in '+extractionIncomplete.join(', ')+'. Check the original PDF for additional content.':'')};
}
