'use client';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, FileText, X, LoaderCircle, AlertTriangle } from 'lucide-react';
import type { Citation, Source, DocumentItem, Message } from '../lib/api';
import { api, ApiError, fileUrl, messageOf } from '../lib/api';
import { documentHealth,previewVersion } from '../lib/document-health';
import { evidenceSummary, highlightedExcerpt, formatLibraryDate, formatLibraryText } from '../lib/answer-details';

export type Selection = { type: 'answer'; messageId: string; citationId?: string } | { type: 'document'; document: DocumentItem };

export function SourcePanel({ selection, message, onClose, workspaceId }: {
    workspaceId: string;
    selection: Selection;
    message?: Message;
    onClose: () => void;
}) {
    const answer=selection.type==='answer'?message?.answer:undefined;
    const groups=answer?evidenceSummary(answer).groups:[];
    const [selectedId,setSelectedId]=useState(selection.type==='answer'?selection.citationId:undefined);
    const [tab,setTab]=useState<'evidence'|'pdf'>('evidence');
    const [expanded,setExpanded]=useState(false);
    const close=useRef<HTMLButtonElement>(null);
    const details=useRef<HTMLElement>(null);
    useEffect(()=>{const previous=document.activeElement;close.current?.focus({preventScroll:true});
        const key=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();onClose();}};
        document.addEventListener('keydown',key);return()=>{document.removeEventListener('keydown',key);if(previous instanceof HTMLElement && previous.isConnected && previous!==close.current)previous.focus({preventScroll:true});};
    // onClose is intentionally stable for this mounted panel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    },[]);
    const chosen=groups.find(g=>g.citationIds.includes(selectedId??''))??groups[0];
    const citation=chosen?.citation;
    const messageId=selection.type==='answer'?selection.messageId:undefined;
    const query=useQuery({queryKey:['citation',workspaceId,messageId,citation?.id],queryFn:({signal})=>api<Source>(`/messages/${messageId}/citations/${citation!.id}`,{signal}),enabled:!!messageId&&!!citation,retry:false,refetchOnMount:'always'});
    const source=query.isError?undefined:query.data;
    const doc=selection.type==='document'?selection.document:null;
    const url=source?fileUrl(source.documentId,source.versionId,source.pageNumber):doc&&previewVersion(doc)?fileUrl(doc.id,previewVersion(doc)!):null;
    const excerpt=source?highlightedExcerpt(source.content,source.quote):null;
    const denied=query.error instanceof ApiError&&[401,403,404].includes(query.error.status);
    const available=selection.type==='document'||(answer&&answer.status!=='invalidated'&&!denied);
    function choose(c: Citation){setSelectedId(c.id);setTab('evidence');setExpanded(false);details.current?.scrollIntoView({block:'start',behavior:'auto'});}
    const summary=answer?evidenceSummary(answer):undefined;
    const records=new Map<string,NonNullable<NonNullable<typeof answer>['metadataSources']>>();
    for(const record of answer?.metadataSources??[]) { const rows=records.get(record.documentId)??[];rows.push(record);records.set(record.documentId,rows); }
    return <aside className="source-panel evidence-panel" aria-label={doc?'Document preview':'Answer details'}>
        <header><h2>{doc?'Document preview':answer?.status==='metadata'?'Library details':'Answer details'}</h2><button ref={close} className="icon-btn" aria-label="Close evidence panel" onClick={onClose}><X size={21}/></button></header>
        <div className="source-panel-body">
        {!available?<div className="notice warn">This answer is no longer available. Ask again using your current documents.</div>:doc?<>
            <div className="source-file"><span className="file-icon"><FileText size={22}/></span><div><h3>{doc.name}</h3><p>{doc.pageCount===null?'Page count unavailable':`${doc.pageCount} pages`}</p></div></div>
            {documentHealth(doc).coverage&&<p className="evidence-note">{documentHealth(doc).coverage}</p>}
            {documentHealth(doc).issues.map((issue,i)=><div key={i} className="doc-health-issue"><strong>{issue.title}</strong><p>{issue.detail}</p></div>)}
            {url&&<><a href={url} target="_blank" rel="noopener noreferrer" className="secondary full"><ExternalLink size={16}/> Open original PDF</a><div className="pdf-preview"><iframe title="Original PDF preview" src={url} sandbox="allow-same-origin" referrerPolicy="no-referrer"/></div></>}
        </>:<>
            <div className="evidence-overview"><p className="evidence-question">{message?.question}</p><p className="evidence-counts">{[`${summary?.documents??0} ${(summary?.documents??0)===1?'document':'documents'}`,groups.length>0?`${groups.length} ${groups.length===1?'passage':'passages'}`:'',records.size>0?'Library records':''].filter(Boolean).join(' · ')}</p></div>
            {answer?.explanation&&<p className="evidence-note">{answer.status==='metadata'?formatLibraryText(answer.explanation):answer.explanation}</p>}
            {records.size>0&&<section className="evidence-records" aria-label="Document library records"><h3>Library records</h3>{[...records.entries()].map(([id,items])=><div className="record-card" key={id}><strong>{items[0]?.documentName}</strong><dl>{items.map((item,i)=><div key={`${item.field}-${i}`}><dt>{item.field}</dt><dd>{item.value.endsWith('Z')&&/\(UTC\)$/.test(item.field)?formatLibraryDate(item.value):item.value}</dd></div>)}</dl></div>)}</section>}
            {groups.length>0&&<>
                <section className="evidence-list" aria-label="Cited passages"><h3>Sources</h3>{groups.map((group,index)=><button type="button" key={group.citation.id} aria-pressed={citation?.id===group.citation.id} className={`evidence-item ${citation?.id===group.citation.id?'active':''}`} onClick={()=>choose(group.citation)}><span className="source-index">{index+1}</span><span className="evidence-item-copy"><small>{group.citation.documentName} · Page {group.citation.pageNumber}{group.citation.extractionMethod==='ocr'?' · OCR':''}</small><span className="evidence-clip">“{group.citation.quote}”</span></span></button>)}</section>
                <section className="evidence-detail" ref={details} aria-label="Selected passage"><div className="evidence-detail-heading"><h3>{citation?.documentName}</h3><span>Page {citation?.pageNumber}</span></div>
                    <div className="evidence-tabs" role="group" aria-label="Source view"><button type="button" aria-pressed={tab==='evidence'} onClick={()=>setTab('evidence')}>Evidence</button><button type="button" aria-pressed={tab==='pdf'} disabled={!url} onClick={()=>setTab('pdf')}>Original PDF</button></div>
                    {query.isPending?<p className="thinking"><LoaderCircle className="spin" size={16}/> Opening the source…</p>:query.isError?<div className="notice error" role="alert">{messageOf(query.error)} <button type="button" className="text-link" onClick={()=>void query.refetch()}>Retry</button></div>:source&&<>
                        {tab==='evidence'?<><div className="evidence-quote"><span>Exact quote from the document</span><blockquote><mark className="sweep" key={citation?.id}>“{source.quote}”</mark></blockquote></div>
                        <div className="supported-points"><h4>Used for this part of the answer</h4>{chosen?.claimIndexes.map(index=>answer?.claims[index]&&<p key={index}>{answer.claims[index]!.text}</p>)}</div>
                        <button type="button" className="context-toggle" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?'Hide surrounding text':'Show surrounding text'}</button>{expanded&&<div className="evidence-context">{excerpt?<>{excerpt.before}<mark>{excerpt.match}</mark>{excerpt.after}</>:source.content}</div>}
                        </>:url&&<div className="pdf-preview"><iframe title={`Original PDF page ${source.pageNumber}`} src={url} sandbox="allow-same-origin" referrerPolicy="no-referrer"/></div>}
                        {source.extractionMethod==='ocr'&&<p className="subtle-notice"><AlertTriangle size={15}/> This page was scanned, so the text was read with OCR. Compare the wording and numbers with the original.</p>}
                        {url&&<a href={url} target="_blank" rel="noopener noreferrer" className="secondary full"><ExternalLink size={15}/> Open original · Page {source.pageNumber}</a>}
                    </>}
                </section>
            </>}
        </>}
        </div>
    </aside>;
}
