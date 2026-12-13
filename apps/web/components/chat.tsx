'use client';
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, BookOpen, ChevronDown, ChevronRight, FileText, Files, LoaderCircle, Plus, Search, AlertTriangle, Copy, Check, ArrowUpRight } from 'lucide-react';
import type { Chat as ChatData, DocumentItem, Message } from '../lib/api';
import { isReady } from '../lib/api';
import { useDismiss } from '../lib/use-dismiss';
import { evidenceSummary, claimMarkers, formatLibraryText, catalogSections, copyableAnswer, followUpQuestions } from '../lib/answer-details';
import { requestProgressLabel, scopeCoverage } from '../lib/chat-request';
import type { ChatPhase,RequestStage } from '../lib/chat-request';
export function ChatView({ name, chat, docs, scope, setScope, onAsk, onLibrary, onSource, busy, otherBusy, onOpenPending, phase, progress, pending, error, errorRetry, errorReference, errorCapacity, onRetry }: {
    name: string;
    chat: ChatData | undefined;
    docs: DocumentItem[];
    scope: string[] | null;
    setScope: (s: string[] | null) => void;
    onAsk: (q: string) => void;
    onLibrary: () => void;
    onSource: (m: Message, citationId?:string) => void;
    busy: boolean;
    otherBusy:boolean;
    onOpenPending?:()=>void;
    phase: ChatPhase;
    progress?:RequestStage|null;
    pending: string;
    error: string;
    errorRetry:boolean;
    errorReference?:string;
    errorCapacity?:boolean;
    onRetry: () => void;
}) {
    const blocked=busy||otherBusy;
    const [question, setQuestion] = useState(''), [scopeOpen, setScopeOpen] = useState(false);
    const bottom = useRef<HTMLDivElement>(null), composer = useRef<HTMLTextAreaElement>(null);
    const active = chat ? chat.documentIds : scope;
    const visible = docs.filter(d => active === null || active.includes(d.id));
    const ready = visible.filter(isReady);
    const coverage = scopeCoverage(visible);
    const incomplete = [...coverage.partial, ...coverage.unavailable];
    const coverageText = [coverage.partial.length ? `${coverage.partial.length} partially searchable` : '', coverage.unavailable.length ? `${coverage.unavailable.length} unavailable` : ''].filter(Boolean).join(' · ');
    const updating = visible.some(d => d.activeVersionId && !isReady(d));
    const messages = chat?.messages ?? [];
    const [seen] = useState(() => new Set((chat?.messages ?? []).map(m => m.id)));
    useEffect(() => {
        const key = (e: KeyboardEvent) => {
            const t = e.target;
            if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || (t instanceof Element && t.closest('input,textarea,select,[contenteditable=true],[role=dialog]')) || document.querySelector('[role=dialog]')) return;
            e.preventDefault(); composer.current?.focus();
        };
        document.addEventListener('keydown', key);
        return () => document.removeEventListener('keydown', key);
    }, []);
    const last=messages.at(-1);
    const followups=last&&!busy&&!pending&&!updating?followUpQuestions(last.answer,last.question,visible):[];
    useEffect(() => { bottom.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [messages.length, pending, busy, phase, error]);
    function submit() { const q = question.trim(); if (!q || blocked)
        return; setQuestion(''); onAsk(q); }
    const single = ready.length === 1 && visible.length === 1 ? ready[0] : undefined;
    const prompts = single ? ['Summarize this document in a few points.', 'What dates, deadlines or amounts does it mention?', 'How many pages does it have, and when was it added?'] : ['Summarize the key points across my documents.', 'What dates, deadlines or amounts should I know about?', 'Which documents do I have, and how long is each?'];
    const emptyPrompts = ['What kinds of questions can you answer?', 'Which documents do I have, and how long is each?'];
    const hour = new Date().getHours();
    const greeting = `${hour < 5 ? 'Working late' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'}${name ? `, ${name}` : ''}`;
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
                <h1>{greeting}</h1>
                <p>{single ? <>What would you like to know about <strong>{single.name}</strong>?</> : ready.length ? `What would you like to know from your ${ready.length} searchable documents?` : visible.length ? 'No documents in this scope are searchable yet. You can inspect processing details in your library.' : 'Add a PDF to your library, then ask about it. Document answers link to supporting passages.'}</p>
                {!ready.length && <button className="primary" onClick={onLibrary}><Plus size={16}/> {docs.length?'Open library':'Add your first PDF'}</button>}
                <div className="prompt-list">{(ready.length ? prompts : emptyPrompts).map((p, i) => <button disabled={blocked || (ready.length > 0 && updating && i !== 2)} key={p} onClick={() => onAsk(p)}>{promptIcons[ready.length||i===0?i:2]}<span>{p}</span></button>)}</div>
            </div> : <div className="messages">
                {messages.map(m => <MessageView key={m.id} fresh={!seen.has(m.id)} message={m} onSource={citationId => onSource(m, citationId)} onReask={() => onAsk(m.question)} canReask={!blocked && !updating && ready.length > 0}/>)}
                {pending && <div className="message-pair"><div className="user-bubble">{pending}</div>{busy && <Reading label={requestProgressLabel(phase,progress)}/>}</div>}
            </div>}
            {followups.length>0&&<div className="followups" aria-label="Suggested next questions"><span>Continue exploring</span>{followups.map(q=><button key={q} type="button" onClick={()=>{setQuestion(q);composer.current?.focus();}}><span>{q}</span><ArrowUpRight size={14}/></button>)}</div>}
            {!busy && error && <div className={`chat-error notice ${errorCapacity?'calm':'error'}`} role="alert"><div className="error-recovery"><span>{error}</span>{errorReference&&<small>Reference: {errorReference}</small>}<div>{pending&&errorRetry&&!otherBusy&&<button className="text-link" onClick={onRetry}>Retry question</button>}{pending&&<button className="text-link" onClick={()=>{setQuestion(pending);composer.current?.focus();}}>Edit question</button>}<button className="text-link" onClick={onLibrary}>Open library</button></div></div></div>}
            <div ref={bottom}/>
        </div>
        <div className="composer-area">
            {otherBusy&&<div className="subtle-notice" role="status"><LoaderCircle size={13} className="spin"/> Another conversation is generating an answer. You can browse or draft a question here. {onOpenPending&&<button type="button" className="text-link" onClick={onOpenPending}>View conversation</button>}</div>}
            {active?.length === 0 && chat && <div className="notice warn"><AlertTriangle size={15}/> The documents in this conversation were removed. Start a new conversation to pick others.</div>}
            {updating && <div className="notice warn"><AlertTriangle size={15}/> A document is being updated or needs attention. Finish the update, or start a conversation with other documents.</div>}
            {!updating && incomplete.length > 0 && <div className="subtle-notice" title={incomplete.map(d => `${d.name}: ${d.status}`).join('\n')}><AlertTriangle size={13}/> {coverage.searchable} of {visible.length} documents searchable · {coverageText}. <button type="button" className="text-link" onClick={onLibrary}>View documents</button></div>}
            <form className="composer" onSubmit={e => { e.preventDefault(); submit(); }}>
                <textarea ref={composer} aria-keyshortcuts="/" aria-label={single ? `Ask about ${single.name}` : 'Ask about your documents'} placeholder={single ? `Ask about ${single.name}…` : ready.length ? 'Ask about your documents…' : 'Ask about your library…'} rows={2} maxLength={4000} value={question} onChange={e => setQuestion(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}/>
                <div className="composer-bottom"><span><span className="tiny-dot"/> {ready.length} searchable {ready.length === 1 ? 'document' : 'documents'}</span><button className="send" aria-label="Send question" disabled={blocked || !question.trim()}>{busy ? <LoaderCircle size={17} className="spin"/> : <ArrowUp size={17}/>}</button></div>
            </form>
            <p className="composer-foot">Document answers use your sources. AI can still make mistakes, so check supporting passages.</p>
        </div>
    </section>;
}
function MessageView({message:m,fresh,onSource,onReask,canReask}:{message:Message;fresh:boolean;onSource:(citationId?:string)=>void;onReask:()=>void;canReask:boolean}) {
    const a=m.answer;
    const [copyState,setCopyState]=useState<'idle'|'copied'|'failed'>('idle');
    const sections=catalogSections(a);
    async function copy(){try{await navigator.clipboard.writeText(copyableAnswer(a));setCopyState('copied');}catch{setCopyState('failed');}}
    const {groups,documents,records}=evidenceSummary(a);
    const hasDetails=a.status!=='invalidated'&&(groups.length>0||records>0);
    const state=a.status==='metadata'?'Library record':a.status==='conflicting_evidence'?'Conflicting sources':a.status==='clarification_required'?'Clarification needed':a.status==='insufficient_evidence'?'Not enough evidence':a.status==='invalidated'?(a.invalidationReason==='deleted'?'Source removed':'Source updated'):null;
    const tone=a.status==='metadata'?'good':a.status==='conflicting_evidence'||a.status==='invalidated'||a.status==='insufficient_evidence'?'warn':'';
    return <article className={`message-pair${fresh?' fresh':''}`}><div className="user-bubble">{m.question}</div><div className={`answer-body ${hasDetails?'inspectable-answer':''}`} onClick={hasDetails?event=>{if(!(event.target instanceof Element)||event.target.closest('button,a,input,textarea')||window.getSelection()?.toString())return;onSource();}:undefined}>
        {state&&<div className="answer-label"><span className={`answer-state ${tone}`}>{state}</span></div>}
        {sections&&<div className="catalog-results">{sections.map(s=><section key={s.start} className="catalog-result"><h3>{s.label}</h3>{a.claims.slice(s.start,s.end).map((claim,i)=><p key={i}><span className="claim-text">{a.status==='metadata'?formatLibraryText(claim.text):claim.text}</span>{a.status!=='metadata'&&claimMarkers(a,s.start+i).map(marker=><button type="button" key={marker.citationId} className="citation-marker" aria-label={`Open supporting passage ${marker.index}`} onClick={event=>{event.stopPropagation();onSource(marker.citationId);}}>{marker.index}</button>)}</p>)}</section>)}</div>}
        {!sections&&a.claims.length>0&&<div className={`answer-claims ${a.status==='metadata'&&a.claims.length>1?'library-answer':''}`}>{a.claims.map((claim,i)=><p key={i} style={{'--i':Math.min(i,8)} as React.CSSProperties} className={a.status==='metadata'&&i>0?'library-answer-row':undefined}><span className="claim-text">{a.status==='metadata'?formatLibraryText(claim.text):claim.text}</span>{a.status!=='metadata'&&claimMarkers(a,i).map(marker=><button type="button" key={marker.citationId} className="citation-marker" aria-label={`Open supporting passage ${marker.index}`} onClick={event=>{event.stopPropagation();onSource(marker.citationId);}}>{marker.index}</button>)}</p>)}</div>}
        {a.explanation&&<p className={`answer-explanation ${a.claims.length?'answer-qualification':''}`}>{a.status==='metadata'?formatLibraryText(a.explanation.replace('From your document library records as of ','Library records as of ').replace('These are application records, not text extracted from a PDF.','Not extracted from the PDFs.')):a.explanation}</p>}
        {hasDetails&&<button type="button" className="answer-details-button" onClick={()=>onSource()}><BookOpen size={14}/><span>{a.status==='metadata'?'Library details':'Answer details'}</span><span className="answer-detail-count">{documents} {documents===1?'document':'documents'}{groups.length>0?` · ${groups.length} ${groups.length===1?'passage':'passages'}`:''}</span><ChevronRight className="evidence-chevron" size={14}/></button>}
        {a.status!=='invalidated'&&a.claims.length>0&&<div className="answer-actions"><button type="button" className="text-link" onClick={()=>void copy()}>{copyState==='copied'?<Check size={14}/>:<Copy size={14}/>} {copyState==='copied'?'Copied':copyState==='failed'?'Copy again':'Copy answer'}</button>{copyState==='failed'&&<small role="status">Clipboard access failed. Select the text to copy it manually.</small>}</div>}
        {a.status==='invalidated'&&a.invalidationReason==='replaced'&&<button type="button" className="text-link" disabled={!canReask} onClick={onReask}>Ask again using current documents</button>}
    </div></article>;
}

/** Decorative reading animation; label always reflects the actual server stage. */
function Reading({ label }: { label: string }) {
    const [slow, setSlow] = useState(false);
    useEffect(() => { const t = setTimeout(() => setSlow(true), 20_000); return () => clearTimeout(t); }, []);
    return <div className="thinking" role="status" aria-live="polite">
        <svg className="reading-page" width="22" height="26" viewBox="0 0 22 26" aria-hidden="true"><rect x=".75" y=".75" width="20.5" height="24.5" rx="4" fill="none" stroke="currentColor" strokeWidth="1.5"/><rect className="reading-hl" x="4.5" y="5.5" width="13" height="4" rx="1.5"/><rect x="5" y="6.5" width="12" height="2" rx="1" fill="currentColor" opacity=".45"/><rect x="5" y="12" width="12" height="2" rx="1" fill="currentColor" opacity=".45"/><rect x="5" y="17.5" width="8" height="2" rx="1" fill="currentColor" opacity=".45"/></svg>
        <span>{label}{slow && <small>This request is still in progress. You can keep this tab open.</small>}</span>
    </div>;
}
