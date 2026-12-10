'use client';
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, BookOpen, CheckCircle2, ChevronDown, FileText, Files, LoaderCircle, MessageSquare, Plus, Search, ShieldCheck, AlertTriangle, HelpCircle, Sparkles } from 'lucide-react';
import type { Chat as ChatData, DocumentItem, Message, Citation } from '../lib/api';
import { isReady } from '../lib/api';
export function ChatView({ chat, docs, scope, setScope, onAsk, onLibrary, onSource, busy, pending, error, onRetry }: {
    chat: ChatData | undefined;
    docs: DocumentItem[];
    scope: string[] | null;
    setScope: (s: string[] | null) => void;
    onAsk: (q: string) => void;
    onLibrary: () => void;
    onSource: (m: Message, c: Citation) => void;
    busy: boolean;
    pending: string;
    error: string;
    onRetry: () => void;
}) {
    const [question, setQuestion] = useState(''), [scopeOpen, setScopeOpen] = useState(false);
    const bottom = useRef<HTMLDivElement>(null);
    const active = chat ? chat.documentIds : scope;
    const visible = docs.filter(d => active === null || active.includes(d.id));
    const ready = visible.filter(isReady);
    const updating = visible.some(d => d.activeVersionId && !isReady(d));
    const messages = chat?.messages ?? [];
    useEffect(() => { bottom.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [messages.length, pending, busy]);
    function submit() { const q = question.trim(); if (!q || busy || !ready.length || updating)
        return; setQuestion(''); onAsk(q); }
    const prompts = ['Summarize the key points in my documents.', 'What are the important dates or deadlines?', 'What information do the documents contain?'];
    return <section className="chat-view"><header className="chat-header"><div className="chat-title"><span className="chat-mark"><MessageSquare size={19}/></span><div className="min-w-0"><h2>{chat?.title ?? 'New conversation'}</h2><span>Answers grounded in your documents</span></div></div><div className="scope-wrap"><button className="scope-btn" disabled={!!chat || busy} aria-expanded={scopeOpen} onClick={() => setScopeOpen(!scopeOpen)}><Files size={16}/><span>{active === null ? 'All documents' : `${active.length} selected`}</span>{!chat && <ChevronDown size={15}/>}</button>{scopeOpen && !chat && <div className="scope-menu"><h3>Search in</h3><label><input type="checkbox" checked={scope === null} onChange={() => setScope(scope === null ? ready.map(d => d.id) : null)}/> All documents</label>{docs.map(d => <label key={d.id}><input type="checkbox" disabled={!isReady(d)} checked={scope === null ? isReady(d) : scope.includes(d.id)} onChange={() => { const next = scope === null ? ready.map(x => x.id) : scope; setScope(next.includes(d.id) ? next.filter(x => x !== d.id) : [...next, d.id]); }}/><FileText size={15}/><span>{d.name}</span></label>)}<button className="primary small" onClick={() => setScopeOpen(false)}>Done</button></div>}</div></header>
 <div className="chat-scroll">{messages.length === 0 && !pending ? <div className="chat-empty"><span className="hero-mark"><Sparkles size={33} strokeWidth={1.6}/></span><span className="eyebrow">YOUR KNOWLEDGE, IN CONTEXT</span><h1>{ready.length ? 'What would you like to know?' : 'Bring your documents to life.'}</h1><p>{ready.length ? 'Ask a question, compare information, or explore what your documents say. Every supported answer comes with its source.' : 'Upload a PDF to start a private conversation with your documents.'}</p>{!ready.length ? <button className="primary" onClick={onLibrary}><Plus size={18}/> Add documents</button> : <div className="prompt-list">{prompts.map((p, i) => <button disabled={busy || updating} key={p} onClick={() => onAsk(p)}>{i === 0 ? <BookOpen size={18}/> : i === 1 ? <Search size={18}/> : <Files size={18}/>}<span>{p}</span><span className="prompt-arrow">↗</span></button>)}</div>}</div> : <div className="messages">{messages.map(m => <MessageView key={m.id} message={m} onSource={c => onSource(m, c)}/>)}{pending && <div className="message-pair"><div className="user-bubble">{pending}</div>{busy && <div className="answer-line"><span className="answer-avatar"><Sparkles size={18}/></span><div className="thinking"><LoaderCircle size={17} className="spin"/> Searching and checking your sources…</div></div>}</div>}</div>}{error && <div className="chat-error notice error" role="alert"><span>{error}</span>{pending && !busy && <button className="text-link" onClick={onRetry}>Retry</button>}</div>}<div ref={bottom}/></div>
 <div className="composer-area">{updating && <div className="notice warn"><AlertTriangle size={16}/> A document is being updated or needs attention. Choose a different scope in a new chat, or finish the update.</div>}{!updating && visible.some(d => !isReady(d) || d.status === 'partial') && <div className="subtle-notice"><AlertTriangle size={14}/> Some documents or pages are not yet searchable.</div>}<form className="composer" onSubmit={e => { e.preventDefault(); submit(); }}><textarea aria-label="Ask about your documents" placeholder="Ask anything about your documents…" rows={2} maxLength={4000} value={question} onChange={e => setQuestion(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        submit();
    } }}/><div className="composer-bottom"><span><span className="tiny-dot"/> {ready.length} searchable {ready.length === 1 ? 'document' : 'documents'}</span><button className="send" aria-label="Send question" disabled={busy || !question.trim() || !ready.length || updating}>{busy ? <LoaderCircle size={19} className="spin"/> : <ArrowUp size={20}/>}</button></div></form><p className="composer-foot"><ShieldCheck size={13}/> Check sources for important decisions. AI can make mistakes.</p></div></section>;
}
function MessageView({ message: m, onSource }: {
    message: Message;
    onSource: (c: Citation) => void;
}) { const a = m.answer; return <article className="message-pair"><div className="user-bubble">{m.question}</div><div className="answer-line"><span className="answer-avatar"><Sparkles size={18}/></span><div className="answer-body"><div className="answer-label"><strong>DocGround</strong><span className={`answer-state ${a.status === 'answered' ? 'good' : a.status === 'conflicting_evidence' ? 'warn' : ''}`}>{a.status === 'answered' ? <><CheckCircle2 size={13}/> Cited answer</> : a.status === 'conflicting_evidence' ? <><AlertTriangle size={13}/> Conflicting sources</> : a.status === 'clarification_required' ? <><HelpCircle size={13}/> Clarification needed</> : <><Search size={13}/> Not enough evidence</>}</span></div>{a.explanation && <p className="answer-explanation">{a.explanation}</p>}{a.claims.map((claim, i) => <p key={i}>{claim.text} {claim.citationIds.map(id => { const idx = a.citations.findIndex(c => c.id === id); const c = a.citations[idx]; return c ? <button aria-label={`Source ${idx + 1}: ${c.documentName}, page ${c.pageNumber}`} key={id} className="cite-chip" onClick={() => onSource(c)}>{idx + 1}</button> : null; })}</p>)}{a.citations.length > 0 && <div className="source-cards"><h4>SUPPORTING SOURCES</h4>{a.citations.map((c, i) => <button key={c.id} className="source-card" onClick={() => onSource(c)}><span className="source-index">{i + 1}</span><span className="min-w-0"><strong>{c.documentName}</strong><small>Page {c.pageNumber}{c.extractionMethod === 'ocr' ? ' · OCR' : ''}</small><span className="quote-preview">“{c.quote}”</span></span><BookOpen size={17}/></button>)}</div>}</div></div></article>; }
