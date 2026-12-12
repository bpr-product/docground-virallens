'use client';
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, BookOpen, ChevronDown, ChevronRight, FileText, Files, LoaderCircle, Plus, Search, AlertTriangle, Copy, Check, ArrowUpRight } from 'lucide-react';
import type { Chat as ChatData, DocumentItem, Message } from '../lib/api';
import { isReady } from '../lib/api';
import { useDismiss } from '../lib/use-dismiss';
import { evidenceSummary, claimMarkers, formatLibraryText, catalogSections, copyableAnswer, followUpQuestions } from '../lib/answer-details';
import { requestProgressLabel, scopeCoverage } from '../lib/chat-request';
import type { ChatPhase,RequestStage } from '../lib/chat-request';
export function ChatView({ chat, docs, scope, setScope, onAsk, onLibrary, onSource, busy, phase, progress, pending, error, errorRetry, errorReference, onRetry }: {
    chat: ChatData | undefined;
    docs: DocumentItem[];
    scope: string[] | null;
    setScope: (s: string[] | null) => void;
    onAsk: (q: string) => void;
    onLibrary: () => void;
    onSource: (m: Message, citationId?:string) => void;
    busy: boolean;
    phase: ChatPhase;
    progress?:RequestStage|null;
    pending: string;
    error: string;
    errorRetry:boolean;
    errorReference?:string;
    onRetry: () => void;
}) {
    const [question, setQuestion] = useState(''), [scopeOpen, setScopeOpen] = useState(false);
    const bottom = useRef<HTMLDivElement>(null);
    const active = chat ? chat.documentIds : scope;
    const visible = docs.filter(d => active === null || active.includes(d.id));
    const ready = visible.filter(isReady);
    const coverage = scopeCoverage(visible);
    const incomplete = [...coverage.partial, ...coverage.unavailable];
    const coverageText = [coverage.partial.length ? `${coverage.partial.length} partially searchable` : '', coverage.unavailable.length ? `${coverage.unavailable.length} unavailable` : ''].filter(Boolean).join(' · ');
    const updating = visible.some(d => d.activeVersionId && !isReady(d));
    const messages = chat?.messages ?? [];
    const last=messages.at(-1);
    const followups=last&&!busy&&!pending&&!updating?followUpQuestions(last.answer,last.question,visible):[];
    useEffect(() => { bottom.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [messages.length, pending, busy, phase, error]);
    function submit() { const q = question.trim(); if (!q || busy)
        return; setQuestion(''); onAsk(q); }
    const prompts = ['Summarize the key points in my documents.', 'What are the important dates or deadlines?', 'Which files do I have and how many pages does each have?'];
    const emptyPrompts = ['What can you do?', 'Which files do I have and how many pages does each have?'];
    const promptIcons = [<BookOpen key="a" size={16}/>, <Search key="b" size={16}/>, <Files key="c" size={16}/>];
    const scopeRef = useDismiss<HTMLDivElement>(scopeOpen, () => setScopeOpen(false));
    const scopeLabel = active === null ? 'All documents' : `${active.length} selected`;
    return <section className="chat-view">
        <header className="chat-header">
            <div className="chat-title"><h2>{chat?.title ?? 'New conversation'}</h2></div>
            <div className="scope-wrap" ref={scopeRef}>
                <button className="scope-btn" disabled={!!chat || busy} aria-expanded={scopeOpen} aria-haspopup="dialog" title={chat ? 'The documents searched in this conversation' : 'Choose which documents to search'} onClick={() => setScopeOpen(!scopeOpen)}><Files size={15}/><span>{scopeLabel}</span>{!chat && <ChevronDown size={14}/>}</button>
                {scopeOpen && !chat && <div className="scope-menu" role="dialog" aria-label="Choose documents to search">
                    <label className="scope-all"><input type="checkbox" checked={scope === null} onChange={() => setScope(scope === null ? ready.map(d => d.id) : null)}/> All documents</label>
                    <div className="scope-list">{docs.map(d => <label key={d.id} className={isReady(d) ? '' : 'disabled'}><input type="checkbox" disabled={!isReady(d)} checked={scope === null ? isReady(d) : scope.includes(d.id)} onChange={() => { const next = scope === null ? ready.map(x => x.id) : scope; setScope(next.includes(d.id) ? next.filter(x => x !== d.id) : [...next, d.id]); }}/><FileText size={14}/><span>{d.name}</span></label>)}</div>
                    <button className="primary small" onClick={() => setScopeOpen(false)}>Done</button>
                </div>}
            </div>
        </header>
        <div className="chat-scroll">
            {messages.length === 0 && !pending ? <div className="chat-empty">
                <h1>{ready.length ? 'What would you like to know?' : 'Add a document to begin'}</h1>
                <p>{ready.length ? 'Ask about your sources. Document answers link to supporting passages; library questions use file records.' : 'Upload a PDF to start a private conversation with it.'}</p>
                {!ready.length && <button className="primary" onClick={onLibrary}><Plus size={16}/> Open library</button>}
                <div className="prompt-list">{(ready.length ? prompts : emptyPrompts).map((p, i) => <button disabled={busy || (ready.length > 0 && updating && i !== 2)} key={p} onClick={() => onAsk(p)}>{promptIcons[ready.length||i===0?i:2]}<span>{p}</span></button>)}</div>
            </div> : <div className="messages">
                {messages.map(m => <MessageView key={m.id} message={m} onSource={citationId => onSource(m, citationId)} onReask={() => onAsk(m.question)} canReask={!busy && !updating && ready.length > 0}/>)}
                {pending && <div className="message-pair"><div className="user-bubble">{pending}</div>{busy && <div className="thinking" role="status" aria-live="polite"><span className="thinking-dots" aria-hidden="true"><i/><i/><i/></span>{requestProgressLabel(phase,progress)}</div>}</div>}
            </div>}
            {followups.length>0&&<div className="followups" aria-label="Suggested next questions"><span>Continue exploring</span>{followups.map(q=><button key={q} type="button" onClick={()=>{setQuestion(q);}}><span>{q}</span><ArrowUpRight size={14}/></button>)}</div>}
            {!busy && error && <div className="chat-error notice error" role="alert"><div className="error-recovery"><span>{error}</span>{errorReference&&<small>Reference: {errorReference}</small>}<div>{pending&&errorRetry&&<button className="text-link" onClick={onRetry}>Retry question</button>}{pending&&<button className="text-link" onClick={()=>setQuestion(pending)}>Edit question</button>}<button className="text-link" onClick={onLibrary}>Open library</button></div></div></div>}
            <div ref={bottom}/>
        </div>
        <div className="composer-area">
            {active?.length === 0 && chat && <div className="notice warn"><AlertTriangle size={15}/> The selected sources were removed. Start a new conversation to choose other documents.</div>}
            {updating && <div className="notice warn"><AlertTriangle size={15}/> A document is being updated or needs attention. Finish the update, or start a conversation with other documents.</div>}
            {!updating && incomplete.length > 0 && <div className="subtle-notice" title={incomplete.map(d => `${d.name}: ${d.status}`).join('\n')}><AlertTriangle size={13}/> {coverage.searchable} of {visible.length} documents searchable · {coverageText}. <button type="button" className="text-link" onClick={onLibrary}>View documents</button></div>}
            <form className="composer" onSubmit={e => { e.preventDefault(); submit(); }}>
                <textarea aria-label="Ask about your documents" placeholder="Ask about your documents…" rows={2} maxLength={4000} value={question} onChange={e => setQuestion(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}/>
                <div className="composer-bottom"><span><span className="tiny-dot"/> {ready.length} searchable {ready.length === 1 ? 'document' : 'documents'}</span><button className="send" aria-label="Send question" disabled={busy || !question.trim()}>{busy ? <LoaderCircle size={17} className="spin"/> : <ArrowUp size={17}/>}</button></div>
            </form>
            <p className="composer-foot">Check sources before you rely on an answer. AI can make mistakes.</p>
        </div>
    </section>;
}
function MessageView({message:m,onSource,onReask,canReask}:{message:Message;onSource:(citationId?:string)=>void;onReask:()=>void;canReask:boolean}) {
    const a=m.answer;
    const [copyState,setCopyState]=useState<'idle'|'copied'|'failed'>('idle');
    const sections=catalogSections(a);
    async function copy(){try{await navigator.clipboard.writeText(copyableAnswer(a));setCopyState('copied');}catch{setCopyState('failed');}}
    const {groups,documents,records}=evidenceSummary(a);
    const hasDetails=a.status!=='invalidated'&&(groups.length>0||records>0);
    const state=a.status==='metadata'?'Library record':a.status==='conflicting_evidence'?'Conflicting sources':a.status==='clarification_required'?'Clarification needed':a.status==='insufficient_evidence'?'Not enough evidence':a.status==='invalidated'?(a.invalidationReason==='deleted'?'Source removed':'Source updated'):null;
    const tone=a.status==='metadata'?'good':a.status==='conflicting_evidence'||a.status==='invalidated'||a.status==='insufficient_evidence'?'warn':'';
    return <article className="message-pair"><div className="user-bubble">{m.question}</div><div className={`answer-body ${hasDetails?'inspectable-answer':''}`} onClick={hasDetails?event=>{if(!(event.target instanceof Element)||event.target.closest('button,a,input,textarea')||window.getSelection()?.toString())return;onSource();}:undefined}>
        {state&&<div className="answer-label"><span className={`answer-state ${tone}`}>{state}</span></div>}
        {sections&&<div className="catalog-results">{sections.map(s=><section key={s.start} className="catalog-result"><h3>{s.label}</h3>{a.claims.slice(s.start,s.end).map((claim,i)=><p key={i}>{formatLibraryText(claim.text)}</p>)}</section>)}</div>}
        {!sections&&a.claims.length>0&&<div className={`answer-claims ${a.status==='metadata'&&a.claims.length>1?'library-answer':''}`}>{a.claims.map((claim,i)=><p key={i} className={a.status==='metadata'&&i>0?'library-answer-row':undefined}>{a.status==='metadata'?formatLibraryText(claim.text):claim.text}{a.status!=='metadata'&&claimMarkers(a,i).map(marker=><button type="button" key={marker.citationId} className="citation-marker" aria-label={`Open supporting passage ${marker.index}`} onClick={event=>{event.stopPropagation();onSource(marker.citationId);}}>{marker.index}</button>)}</p>)}</div>}
        {a.explanation&&<p className={`answer-explanation ${a.claims.length?'answer-qualification':''}`}>{a.status==='metadata'?formatLibraryText(a.explanation.replace('From your document library records as of ','Library records as of ').replace('These are application records, not text extracted from a PDF.','Not extracted from the PDFs.')):a.explanation}</p>}
        {hasDetails&&<button type="button" className="answer-details-button" onClick={()=>onSource()}><BookOpen size={14}/><span>{a.status==='metadata'?'Library details':'Answer details'}</span><span className="answer-detail-count">{documents} {documents===1?'document':'documents'}{groups.length>0?` · ${groups.length} ${groups.length===1?'passage':'passages'}`:''}</span><ChevronRight className="evidence-chevron" size={14}/></button>}
        {a.status!=='invalidated'&&a.claims.length>0&&<div className="answer-actions"><button type="button" className="text-link" onClick={()=>void copy()}>{copyState==='copied'?<Check size={14}/>:<Copy size={14}/>} {copyState==='copied'?'Copied':copyState==='failed'?'Copy again':'Copy answer'}</button>{copyState==='failed'&&<small role="status">Clipboard access failed. Select the text to copy it manually.</small>}</div>}
        {a.status==='invalidated'&&a.invalidationReason==='replaced'&&<button type="button" className="text-link" disabled={!canReask} onClick={onReask}>Ask again using current documents</button>}
    </div></article>;
}
