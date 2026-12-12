'use client';
import { useRef, useState } from 'react';
import { ArrowUpFromLine, FileText, Search, Ellipsis, Trash2, RotateCcw, RefreshCw, ExternalLink, CloudUpload, CheckCircle2, Clock3, AlertCircle, LoaderCircle, Plus } from 'lucide-react';
import type { DocumentItem, Session } from '../lib/api';
import { api, fileUrl, isReady, messageOf, processingError } from '../lib/api';
const labels: Record<string, string> = { uploading: 'Uploading', processing: 'Processing', updating: 'Updating', ready: 'Ready', partial: 'Partial', failed: 'Needs attention', deleting: 'Deleting', queued: 'Queued', extracting: 'Extracting', embedding: 'Indexing', indexing: 'Indexing' };
export function Status({ doc }: {
    doc: DocumentItem;
}) { const state = doc.status === 'processing' || doc.status === 'updating' ? doc.versionStatus ?? doc.status : doc.status; return <span className={`status ${isReady(doc) ? doc.status === 'partial' ? 'warn' : 'good' : doc.status === 'failed' ? 'bad' : 'pending'}`}>{doc.status === 'ready' ? <CheckCircle2 size={13}/> : doc.status === 'failed' || doc.status === 'partial' ? <AlertCircle size={13}/> : <LoaderCircle size={13} className="spin"/>}{labels[state] ?? state}</span>; }
export function Documents({ docs, session, refresh, onChat, onPreview, onChange }: {
    docs: DocumentItem[];
    session: Session;
    refresh: () => Promise<void>;
    onChat: (ids: string[]) => void;
    onPreview: (d: DocumentItem) => void;
    onChange: (documentId: string, operation: 'replace' | 'delete' | 'restore') => void;
}) {
    const [filter,setFilter]=useState<'all'|'ready'|'processing'|'attention'>('all');
    const [batch,setBatch]=useState<{current:number;total:number;name:string}|null>(null);
    const [search, setSearch] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [menu, setMenu] = useState<string | null>(null), [drag, setDrag] = useState(false), [confirm, setConfirm] = useState<{
        doc: DocumentItem;
        action: 'delete' | 'restore';
    } | null>(null);
    const replace = useRef<DocumentItem | null>(null);
    const input = useRef<HTMLInputElement>(null), replacement = useRef<HTMLInputElement>(null);
    async function upload(files: File[], doc?: DocumentItem) { if (!files.length || busy)
        return; setError(''); setBusy(true); try {
        for (const [index,file] of files.entries()) {
            setBatch({current:index+1,total:files.length,name:file.name});
            if (!file.name.toLowerCase().endsWith('.pdf') || file.size > session.limits.uploadBytes)
                throw new Error('Choose a PDF within the displayed size limit.');
            const form = new FormData();
            form.set('file', file);
            await api(doc ? `/documents/${doc.id}/versions` : '/documents', { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: form });
            if (doc)
                onChange(doc.id, 'replace');
            await refresh();
        }
    }
    catch (e) {
        setError(messageOf(e));
    }
    finally {
        setBusy(false);
        setBatch(null);
        replace.current = null;
        if (input.current)
            input.current.value = '';
        if (replacement.current)
            replacement.current.value = '';
        await refresh();
    } }
    async function action(doc: DocumentItem, op: 'delete' | 'retry' | 'restore') { setBusy(true); setMenu(null); setError(''); try {
        await api(`/documents/${doc.id}${op === 'delete' ? '' : '/' + op}`, { method: op === 'delete' ? 'DELETE' : 'POST' });
        if (op !== 'retry')
            onChange(doc.id, op);
        await refresh();
    }
    catch (e) {
        setError(messageOf(e));
    }
    finally {
        setBusy(false);
        setConfirm(null);
    } }
    const processing=docs.filter(d=>!isReady(d)&&!['failed','deleting'].includes(d.status));
    const counts={all:docs.length,ready:docs.filter(d=>d.status==='ready').length,processing:processing.length,attention:docs.filter(d=>['partial','failed','deleting'].includes(d.status)).length};
    const filtered=docs.filter(d=>d.name.toLowerCase().includes(search.toLowerCase())&&(filter==='all'||(filter==='ready'&&d.status==='ready')||(filter==='processing'&&processing.includes(d))||(filter==='attention'&&['partial','failed','deleting'].includes(d.status))));
    return <section className="library"><header className="section-heading"><div><span className="eyebrow">KNOWLEDGE LIBRARY</span><h1>Your documents</h1><p>Manage the source material behind every answer.</p></div><button className="primary" disabled={busy} onClick={() => input.current?.click()}><Plus size={18}/> Upload PDF</button></header><input ref={input} className="sr-only" type="file" accept="application/pdf,.pdf" multiple onChange={e => void upload(Array.from(e.target.files ?? []))}/><input ref={replacement} className="sr-only" type="file" accept="application/pdf,.pdf" onChange={e => void upload(Array.from(e.target.files ?? []), replace.current ?? undefined)}/><div className={`dropzone ${drag ? 'dragging' : ''}`} onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={e => { e.preventDefault(); setDrag(false); void upload(Array.from(e.dataTransfer.files)); }}><span className="upload-mark"><CloudUpload size={26}/></span><div><h3>{batch ? `Uploading ${batch.current} of ${batch.total}` : busy ? 'Working on your documents…' : 'Drag and drop your PDFs'}</h3><p>Up to {Math.round(session.limits.uploadBytes / 1024 / 1024)} MB and {session.limits.maxPages} pages per file. {session.layoutEnabled ? 'Cloud layout extraction enabled.' : 'Local text extraction and English OCR.'}</p></div><button className="secondary" disabled={busy} onClick={() => input.current?.click()}><ArrowUpFromLine size={16}/> Browse files</button></div>{batch&&<div className="notice" role="status" aria-live="polite"><LoaderCircle size={16} className="spin"/> Sending {batch.name}. Extraction and indexing continue after upload.</div>}{error && <div role="alert" className="notice error">{error}</div>}<div className="library-toolbar"><div><h2>All documents <span className="count">{docs.length}</span></h2></div><label className="search-box"><Search size={17}/><input aria-label="Search documents" placeholder="Search documents" value={search} onChange={e => setSearch(e.target.value)}/></label></div><div className="library-filters" role="group" aria-label="Filter documents">{([ ['all','All'],['ready','Ready'],['processing','Processing'],['attention','Needs attention'] ] as const).map(([key,label])=><button key={key} type="button" aria-pressed={filter===key} onClick={()=>setFilter(key)}>{label} <span>{counts[key]}</span></button>)}</div><div className="doc-table"><div className="table-head"><span>Document name</span><span>Status</span><span>Version</span><span>Actions</span></div>{filtered.length === 0 ? <div className="empty-small"><FileText size={30}/><h3>{search || filter!=='all' ? 'No matching documents' : 'Your library is empty'}</h3><p>{search || filter!=='all' ? 'Try another search or filter.' : 'Upload a PDF to start building your knowledge library.'}</p></div> : filtered.map(d => <div className="doc-row" key={d.id}><div className="doc-name"><span className="file-icon"><FileText size={22}/></span><div className="min-w-0"><button className="filename" onClick={() => isReady(d) && onPreview(d)} disabled={!isReady(d)}>{d.name}</button><p>{d.pageCount ? `${d.pageCount} pages · ` : ''}{d.byteSize ? `${(Number(d.byteSize) / 1024 / 1024).toFixed(1)} MB` : ''}</p>{d.warnings?.length > 0 && <p className="warning-text" title={d.warnings.join(' ')}>{d.warnings[0]}</p>}{d.status === 'failed' && <p className="warning-text">{processingError(d.errorCode)}</p>}</div></div><Status doc={d}/><span className="version-text">{d.versionNumber ? `v${d.versionNumber}` : '—'}</span><div className="doc-actions">{isReady(d) && <button title="Ask about this document" className="icon-btn ask-doc" onClick={() => onChat([d.id])}>Ask <ExternalLink size={14}/></button>}<div className="menu-wrap"><button aria-label={`Actions for ${d.name}`} aria-expanded={menu === d.id} className="icon-btn" onClick={() => setMenu(menu === d.id ? null : d.id)}><Ellipsis size={20}/></button>{menu === d.id && <div className="action-menu">{isReady(d) && <><button onClick={() => { setMenu(null); onPreview(d); }}><FileText size={15}/> Preview PDF</button><button disabled={busy || !!d.pendingVersionId} onClick={() => { setMenu(null); replace.current = d; replacement.current?.click(); }}><RefreshCw size={15}/> Replace version</button></>}{(d.status === 'failed' || d.status === 'deleting') && <button disabled={busy} onClick={() => void action(d, 'retry')}><RotateCcw size={15}/> Retry processing</button>}{d.status === 'failed' && d.activeVersionId && <button onClick={() => { setMenu(null); setConfirm({ doc: d, action: 'restore' }); }}><Clock3 size={15}/> Restore previous version</button>}{d.status !== 'deleting' && <button className="danger-text" onClick={() => { setMenu(null); setConfirm({ doc: d, action: 'delete' }); }}><Trash2 size={15}/> Delete document</button>}</div>}</div></div></div>)}</div><p className="library-foot"><ShieldIcon /> Only documents in your workspace are searchable. Conversations stay in your history. Replacement clears affected answers; deletion also removes affected questions and source content.</p>{confirm && <div className="modal-overlay" onClick={() => !busy && setConfirm(null)}><section role="dialog" aria-modal="true" aria-labelledby="confirm-title" className="modal" onClick={e => e.stopPropagation()}><span className="modal-icon"><AlertCircle size={24}/></span><h2 id="confirm-title">{confirm.action === 'delete' ? 'Delete this document?' : 'Restore the previous version?'}</h2><p>{confirm.action === 'delete' ? `${confirm.doc.name} and all its versions, extracted content, and affected chat content will be removed. Conversation entries remain. Access is revoked immediately; cleanup happens in the background.` : 'The previously suspended version will become searchable again. The failed version remains inactive.'}</p><div className="modal-actions"><button className="secondary" disabled={busy} onClick={() => setConfirm(null)}>Cancel</button><button className={confirm.action === 'delete' ? 'danger' : 'primary'} disabled={busy} onClick={() => void action(confirm.doc, confirm.action)}>{busy ? 'Working…' : confirm.action === 'delete' ? 'Delete document' : 'Restore version'}</button></div></section></div>}</section>;
}
function ShieldIcon() { return <CheckCircle2 size={16}/>; }
