import type { Answer, MetadataSource } from '../core/contracts.ts';
import type { LibraryRow } from './routing.ts';
import { AppError } from '../core/errors.ts';

export const libraryOperations=['list','count','sum','min','max'] as const;
export const libraryMetrics=['name','pages','size','uploaded','version_uploaded','version','status'] as const;
export const libraryFilters=['all','searchable','ready','partial','failed','unavailable','processing','updated'] as const;
export const libraryOrders=['asc','desc'] as const;
export type LibraryQuery={
    operation:typeof libraryOperations[number];metric:typeof libraryMetrics[number];
    filter:typeof libraryFilters[number];order:typeof libraryOrders[number];limit:number;
};
/** A compact flat protocol keeps the constrained generator from silently
 * dropping nested arrays. The model never supplies SQL, IDs or record values.
 * Extra operations share the same resolved subject scope but have their own
 * field, filter, order and limit. */
export function decodeAdditionalLibraryQueries(value:string|undefined):LibraryQuery[]{
    const invalid=():never=>{throw new AppError(503,'AI_INVALID_RESPONSE','Invalid additional catalog operations. Use up to two operation:metric:filter:order:limit tuples separated by semicolons.',true);};
    if(value===undefined||value==='')return [];
    if(typeof value!=='string'||value.length>180)return invalid();
    const tasks=value.split(';');
    if(tasks.length>2)return invalid();
    return tasks.map(task=>{
        const parts=task.split(':');
        if(parts.length!==5)return invalid();
        const [operation,metric,filter,order,rawLimit]=parts;
        if(!libraryOperations.includes(operation as LibraryQuery['operation'])||!libraryMetrics.includes(metric as LibraryQuery['metric'])||!libraryFilters.includes(filter as LibraryQuery['filter'])||!libraryOrders.includes(order as LibraryQuery['order'])||!rawLimit||!/^(?:0|[1-9][0-9]?)$|^100$/.test(rawLimit)||(operation==='sum'&&!['pages','size'].includes(metric!)))return invalid();
        return {operation:operation as LibraryQuery['operation'],metric:metric as LibraryQuery['metric'],filter:filter as LibraryQuery['filter'],order:order as LibraryQuery['order'],limit:Number(rawLimit)};
    });
}
export function catalogTaskKey(operation:LibraryQuery['operation'],metric:LibraryQuery['metric']):string{
    return operation+':'+(operation==='count'?'name':metric);
}
const ready=(r:LibraryRow)=>['ready','partial'].includes(r.status);
function includes(r:LibraryRow,filter:LibraryQuery['filter']):boolean{
    switch(filter){
        case 'all':return true;
        case 'searchable':return ready(r);
        case 'unavailable':return !ready(r);
        case 'processing':return ['queued','extracting','embedding','indexing','updating'].includes(r.status);
        case 'updated':return (r.versionNumber??0)>1;
        default:return r.status===filter;
    }
}
type Scalar=number|string|null;
function metric(r:LibraryRow,field:LibraryQuery['metric']):Scalar{
    switch(field){
        case 'name':return r.name;
        case 'pages':return r.pageCount!==null&&Number.isSafeInteger(r.pageCount)&&r.pageCount>=0?r.pageCount:null;
        case 'size':{const n=r.byteSize===null?NaN:Number(r.byteSize);return Number.isSafeInteger(n)&&n>=0?n:null;}
        case 'version':return r.versionNumber!==null&&Number.isSafeInteger(r.versionNumber)&&r.versionNumber>=1?r.versionNumber:null;
        case 'status':return r.status;
        case 'uploaded':case 'version_uploaded':{
            const n=Date.parse((field==='uploaded'?r.firstUploadedAt:r.versionUploadedAt)??'');
            return Number.isFinite(n)?n:null;
        }
    }
}
const label:Record<LibraryQuery['metric'],string>={name:'Filename',pages:'Page count',size:'File size (bytes)',uploaded:'First upload accepted (UTC)',version_uploaded:'Latest accepted version upload (UTC)',version:'Version',status:'Processing status'};
const filterLabel:Record<LibraryQuery['filter'],string>={all:'uploaded',searchable:'searchable',ready:'fully searchable',partial:'partially searchable',failed:'failed',unavailable:'not searchable',processing:'processing',updated:'updated-version'};
function printable(value:Scalar,field:LibraryQuery['metric']):string{
    if(value===null)return 'Not available';
    if((field==='uploaded'||field==='version_uploaded')&&typeof value==='number')return new Date(value).toISOString()+' (UTC)';
    return String(value);
}
function cmp(a:Scalar,b:Scalar):number{
    if(a===null)return b===null?0:1;
    if(b===null)return -1;
    if(typeof a==='number'&&typeof b==='number')return a-b;
    return String(a).localeCompare(String(b));
}
function rowText(r:LibraryRow,field:LibraryQuery['metric']):string{
    const value=metric(r,field);
    if(field==='name')return r.name;
    const unit=value===null?'':field==='pages'?' pages':field==='size'?' bytes':'';
    return r.name+' — '+label[field]+': '+printable(value,field)+unit+'.';
}
/** Execute a closed, read-only query on authenticated accepted-version records.
 * Never generate SQL from the model, estimate missing values or claim a
 * corpus-wide extremum when some values are unavailable. */
export function queryLibrary(query:LibraryQuery,rows:LibraryRow[],now=new Date()):Answer{
    const matched=rows.filter(r=>includes(r,query.filter));
    const known=matched.filter(r=>metric(r,query.metric)!==null);
    const unknown=matched.length-known.length;
    const claims:Answer['claims']=[];
    let subjects:LibraryRow[]=[];
    const add=(text:string)=>claims.push({text,citationIds:[]});
    // Include every considered record as a dependency, even non-matches,
    // so replacement/deletion invalidation remains conservative.
    const metadataSources:MetadataSource[]=rows.flatMap(r=>{
        const base={documentId:r.id,versionId:r.versionId!,documentName:r.name};
        const fields:MetadataSource[]=[{...base,field:'Processing status',value:r.status}];
        if(query.filter==='updated'&&query.metric!=='version')fields.push({...base,field:'Version',value:printable(metric(r,'version'),'version')});
        if(query.metric!=='status')fields.push({...base,field:label[query.metric],value:printable(metric(r,query.metric),query.metric)});
        return fields;
    });
    const base:Answer={status:'metadata',claims,citations:[],metadataSources,
        explanation:'From your document library records as of '+now.toISOString()+'. These are application records, not text extracted from a PDF.'};
    if(query.operation==='count'){
        add(String(matched.length)+' '+filterLabel[query.filter]+' document'+(matched.length===1?'':'s')+' in this scope.');
    }else if(query.operation==='sum'){
        if(!['pages','size'].includes(query.metric))throw new Error('Invalid library sum metric');
        const total=known.reduce((n,r)=>n+BigInt(metric(r,query.metric) as number),0n);
        add((unknown?'Known total: ':'Total: ')+total.toString()+(query.metric==='pages'?' pages':' bytes')+' across '+known.length+' document'+(known.length===1?'':'s')+'.');
        if(unknown)add(unknown+' matching document'+(unknown===1?' has':'s have')+' no recorded '+label[query.metric].toLowerCase()+'. An exact total is not available.');
    }else if(query.operation==='min'||query.operation==='max'){
        if(!known.length)add('No matching records have a recorded '+label[query.metric].toLowerCase()+'.');
        else{
            const sorted=[...known].sort((a,b)=>(query.operation==='max'?-1:1)*cmp(metric(a,query.metric),metric(b,query.metric))||a.name.localeCompare(b.name));
            const extreme=metric(sorted[0]!,query.metric);
            const tied=sorted.filter(r=>cmp(metric(r,query.metric),extreme)===0);
            subjects=tied;
            add((query.operation==='max'?'Highest/latest':'Lowest/earliest')+' '+label[query.metric].toLowerCase()+(unknown?' among recorded values':'')+': '+printable(extreme,query.metric)+'.');
            tied.forEach(r=>add(rowText(r,query.metric)));
            if(unknown)add(unknown+' matching document'+(unknown===1?' has':'s have')+' no recorded value; the overall extremum is not established.');
        }
    }else{
        const sorted=[...matched].sort((a,b)=>{
            const x=metric(a,query.metric),y=metric(b,query.metric);
            // Missing values always sort last, even descending.
            return x===null||y===null?cmp(x,y)||a.name.localeCompare(b.name):(query.order==='desc'?-1:1)*cmp(x,y)||a.name.localeCompare(b.name);
        });
        const selected=query.limit>0?sorted.slice(0,query.limit):sorted;
        subjects=selected;
        add(matched.length+' '+filterLabel[query.filter]+' document'+(matched.length===1?'':'s')+' in this scope'+(selected.length<matched.length?'; showing '+selected.length:'')+'.');
        selected.forEach(r=>add(rowText(r,query.metric)));
    }
    return {...base,catalogSections:[{label:query.operation==='count'?'Document count':query.operation==='sum'?'Total '+label[query.metric].toLowerCase():query.operation==='max'?'Highest '+label[query.metric].toLowerCase():query.operation==='min'?'Lowest '+label[query.metric].toLowerCase():label[query.metric],start:0,end:claims.length}],contextRole:subjects.length?'discovery':'auxiliary',subjectSources:subjects.map(r=>({documentId:r.id,versionId:r.versionId!,documentName:r.name}))};
}

/** All results use the same authenticated snapshot. Do not combine rankings
 * into an invented score, assume missing values, or confuse records used to
 * calculate results with the actual subjects of the answer. */
export function queryLibraryBatch(queries:LibraryQuery[],rows:LibraryRow[],now=new Date()):Answer{
    if(!queries.length||queries.length>3)throw new AppError(500,'INTENT_EXECUTION_MISMATCH','Invalid catalog operation count.');
    if(queries.length===1)return queryLibrary(queries[0]!,rows,now);
    const results=queries.map(q=>queryLibrary(q,rows,now));
    const sources=new Map<string,MetadataSource>();
    const subjects=new Map<string,NonNullable<Answer['subjectSources']>[number]>();
    for(const answer of results){
        for(const source of answer.metadataSources??[])sources.set(JSON.stringify([source.documentId,source.versionId,source.field]),source);
        for(const subject of answer.subjectSources??[])subjects.set(JSON.stringify([subject.documentId,subject.versionId]),subject);
    }
    let offset=0;
    const catalogSections=results.flatMap(a=>{const sections=(a.catalogSections??[]).map(s=>({...s,start:s.start+offset,end:s.end+offset}));offset+=a.claims.length;return sections;});
    return {status:'metadata',claims:results.flatMap(a=>a.claims),citations:[],metadataSources:[...sources.values()],catalogSections,
        explanation:results[0]!.explanation+' Each requested operation was evaluated separately over the selected library records.',
        contextRole:subjects.size?'discovery':'auxiliary',subjectSources:[...subjects.values()]};
}
