'use client';
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, BookOpen, ChevronDown, FileText, Files, LoaderCircle, MessageSquare, Plus, Search, ShieldCheck, AlertTriangle, Sparkles } from 'lucide-react';
import type { Chat as ChatData, DocumentItem, Message } from '../lib/api';
import { isReady } from '../lib/api';
import { evidenceSummary, claimMarkers, formatLibraryText } from '../lib/answer-details';
import { chatPhaseLabel, scopeCoverage } from '../lib/chat-request';
import type { ChatPhase } from '../lib/chat-request';
export function ChatView({ chat, docs, scope, setScope, onAsk, onLibrary, onSource, busy, phase, pending, error, onRetry }: {
    chat: ChatData | undefined;
    docs: DocumentItem[];
    scope: string[] | null;
    setScope: (s: string[] | null) => void;
    onAsk: (q: string) => void;
    onLibrary: () => void;
    onSource: (m: Message, citationId?:string) => void;
    busy: boolean;
    phase: ChatPhase;
    pending: string;
    error: string;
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
    useEffect(() => { bottom.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [messages.length, pending, busy, phase, error]);
    function submit() { const q = question.trim(); if (!q || busy)
        return; setQuestion(''); onAsk(q); }
    const prompts = ['Summarize the key points in my documents.', 'What are the important dates or deadlines?', 'Which files do I have and how many pages does each have?'];
    return <section className="chat-view"><header className="chat-header"><div className="chat-title"><span className="chat-mark"><MessageSquare size={19}/></span><div className="min-w-0"><h2>{chat?.title ?? 'New conversation'}</h2><span>Answers grounded in your documents</span></div></div><div className="scope-wrap"><button className="scope-btn" disabled={!!chat || busy} aria-expanded={scopeOpen} onClick={() => setScopeOpen(!scopeOpen)}><Files size={16}/><span>{active === null ? 'All documents' : `${active.length} selected`}</span>{!chat && <ChevronDown size={15}/>}</button>{scopeOpen && !chat && <div className="scope-menu"><h3>Search in</h3><label><input type="checkbox" checked={scope === null} onChange={() => setScope(scope === null ? ready.map(d => d.id) : null)}/> All documents</label>{docs.map(d => <label key={d.id}><input type="checkbox" disabled={!isReady(d)} checked={scope === null ? isReady(d) : scope.includes(d.id)} onChange={() => { const next = scope === null ? ready.map(x => x.id) : scope; setScope(next.includes(d.id) ? next.filter(x => x !== d.id) : [...next, d.id]); }}/><FileText size={15}/><span>{d.name}</span></label>)}<button className="primary small" onClick={() => setScopeOpen(false)}>Done</button></div>}</div></header>
 <div className="chat-scroll">{messages.length === 0 && !pending ? <div className="chat-empty"><span className="hero-mark"><Sparkles size={33} strokeWidth={1.6}/></span><span className="eyebrow">YOUR KNOWLEDGE, IN CONTEXT</span><h1>{ready.length ? 'What would you like to know?' : 'Bring your documents to life.'}</h1><p>{ready.length ? 'Ask a question, compare information, or explore what your documents say. Every supported answer comes with its source.' : 'Upload a PDF to start a private conversation with your documents.'}</p>{!ready.length ? <><button className="primary" onClick={onLibrary}><Plus size={18}/> Add documents</button><div className="prompt-list"><button disabled={busy} onClick={()=>onAsk('What can you do?')}><BookOpen size={18}/><span>What can you do?</span><span className="prompt-arrow">↗</span></button><button disabled={busy} onClick={()=>onAsk('Which files do I have and how many pages does each have?')}><Files size={18}/><span>Check my document library</span><span className="prompt-arrow">↗</span></button></div></> : <div className="prompt-list">{prompts.map((p, i) => <button disabled={busy || (updating && i!==2)} key={p} onClick={() => onAsk(p)}>{i === 0 ? <BookOpen size={18}/> : i === 1 ? <Search size={18}/> : <Files size={18}/>}<span>{p}</span><span className="prompt-arrow">↗</span></button>)}</div>}</div> : <div className="messages">{messages.map(m => <MessageView key={m.id} message={m} onSource={citationId => onSource(m,citationId)} onReask={() => onAsk(m.question)} canReask={!busy && !updating && ready.length > 0}/>)}{pending && <div className="message-pair"><div className="user-bubble">{pending}</div>{busy && <div className="answer-line"><span className="answer-avatar"><Sparkles size={18}/></span><div className="thinking" role="status" aria-live="polite"><LoaderCircle size={17} className="spin"/> {chatPhaseLabel(phase)}</div></div>}</div>}</div>}{!busy && error && <div className="chat-error notice error" role="alert"><span>{error}</span>{pending && !busy && <button className="text-link" onClick={onRetry}>Retry</button>}</div>}<div ref={bottom}/></div>
 <div className="composer-area">{active?.length === 0 && chat && <div className="notice warn"><AlertTriangle size={16}/> The selected sources were removed. Start a new conversation to select other documents.</div>}{updating && <div className="notice warn"><AlertTriangle size={16}/> A document is being updated or needs attention. Choose a different scope in a new chat, or finish the update.</div>}{!updating && incomplete.length > 0 && <div className="subtle-notice" title={incomplete.map(d => `${d.name}: ${d.status}`).join('\n')}><AlertTriangle size={14}/> In this scope: {coverage.searchable} of {visible.length} searchable · {coverageText}. <button type="button" className="text-link" onClick={onLibrary}>View documents</button></div>}<form className="composer" onSubmit={e => { e.preventDefault(); submit(); }}><textarea aria-label="Ask about your documents" placeholder="Ask anything about your documents…" rows={2} maxLength={4000} value={question} onChange={e => setQuestion(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        submit();
    } }}/><div className="composer-bottom"><span><span className="tiny-dot"/> {ready.length} searchable {ready.length === 1 ? 'document' : 'documents'}</span><button className="send" aria-label="Send question" disabled={busy || !question.trim()}>{busy ? <LoaderCircle size={19} className="spin"/> : <ArrowUp size={20}/>}</button></div></form><p className="composer-foot"><ShieldCheck size={13}/> Check sources for important decisions. AI can make mistakes.</p></div></section>;
}
function MessageView({message:m,onSource,onReask,canReask}:{message:Message;onSource:(citationId?:string)=>void;onReask:()=>void;canReask:boolean}) {
    const a=m.answer;
    const {groups,documents,records}=evidenceSummary(a);
    const hasDetails=a.status!=='invalidated'&&(groups.length>0||records>0);
    const state=a.status==='metadata'?'Library record':a.status==='conflicting_evidence'?'Conflicting sources':a.status==='clarification_required'?'Clarification needed':a.status==='insufficient_evidence'?'Not enough evidence':a.status==='invalidated'?(a.invalidationReason==='deleted'?'Source removed':'Source updated'):null;
    return <article className="message-pair"><div className="user-bubble">{m.question}</div><div className="answer-line"><span className="answer-avatar"><Sparkles size={18}/></span><div className={`answer-body ${hasDetails?'inspectable-answer':''}`} onClick={hasDetails?event=>{if(!(event.target instanceof Element)||event.target.closest('button,a,input,textarea')||window.getSelection()?.toString())return;onSource();}:undefined}>
        <div className="answer-label"><strong>DocGround</strong>{state&&<span className={`answer-state ${a.status==='metadata'?'good':a.status==='conflicting_evidence'||a.status==='invalidated'?'warn':''}`}>{state}</span>}</div>
        {a.claims.length>0&&<div className={`answer-claims ${a.status==='metadata'&&a.claims.length>1?'library-answer':''}`}>{a.claims.map((claim,i)=><p key={i} className={a.status==='metadata'&&i>0?'library-answer-row':undefined}>{a.status==='metadata'?formatLibraryText(claim.text):claim.text}{a.status!=='metadata'&&claimMarkers(a,i).map(marker=><button type="button" key={marker.citationId} className="citation-marker" aria-label={`Open supporting passage ${marker.index}`} onClick={event=>{event.stopPropagation();onSource(marker.citationId);}}>{marker.index}</button>)}</p>)}</div>}
        {a.explanation&&<p className={`answer-explanation ${a.claims.length?'answer-qualification':''}`}>{a.status==='metadata'?formatLibraryText(a.explanation.replace('From your document library records as of ','Library records as of ').replace('These are application records, not text extracted from a PDF.','Not extracted from the PDFs.')):a.explanation}</p>}
        {hasDetails&&<div className="answer-actions"><button type="button" className="answer-details-button" onClick={()=>onSource()}><BookOpen size={15}/><span>{a.status==='metadata'?'Library details':'Answer details'}</span><span className="answer-detail-count">{documents} {documents===1?'document':'documents'}{groups.length>0?` · ${groups.length} ${groups.length===1?'passage':'passages'}`:''}</span><ChevronDown className="evidence-chevron" size={15}/></button></div>}
        {a.status==='invalidated'&&a.invalidationReason==='replaced'&&<button type="button" className="text-link" disabled={!canReask} onClick={onReask}>Ask again using current documents</button>}
    </div></div></article>;
}
