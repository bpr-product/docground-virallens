import type { Answer, MetadataSource } from '../core/contracts.ts';
import type { LibraryRow } from './routing.ts';

export const libraryOperations=['list','count','sum','min','max'] as const;
export const libraryMetrics=['name','pages','size','uploaded','version_uploaded','version','status'] as const;
export const libraryFilters=['all','searchable','ready','partial','failed','unavailable','processing','updated'] as const;
export const libraryOrders=['asc','desc'] as const;
export type LibraryQuery={
    operation:typeof libraryOperations[number];metric:typeof libraryMetrics[number];
    filter:typeof libraryFilters[number];order:typeof libraryOrders[number];limit:number;
};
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
    return {...base,contextRole:subjects.length?'discovery':'auxiliary',subjectSources:subjects.map(r=>({documentId:r.id,versionId:r.versionId!,documentName:r.name}))};
}
