'use client';
import { useEffect, useRef, useState } from 'react';
import { FileText, Search, Ellipsis, Trash2, RotateCcw, RefreshCw, CloudUpload, Clock3, LoaderCircle, Plus } from 'lucide-react';
import type { DocumentItem, Session } from '../lib/api';
import { useDismiss } from '../lib/use-dismiss';
import { api, isReady, messageOf } from '../lib/api';
import { documentHealth,previewVersion } from '../lib/document-health';
export function Status({doc}:{doc:DocumentItem}){const h=documentHealth(doc);return <span className={`status ${h.tone}`}>{h.tone==='pending'||h.indexActive?<LoaderCircle size={12} className="spin"/>:<i className="status-dot"/>}{h.label}</span>;}
export function Documents({ loading, docs, session, refresh, onChat, onPreview, onChange }: {
    loading: boolean;
    docs: DocumentItem[];
    session: Session;
    refresh: () => Promise<void>;
    onChat: (ids: string[]) => void;
    onPreview: (d: DocumentItem) => void;
    onChange: (documentId: string, operation: 'replace' | 'delete' | 'restore') => void;
}) {
    const [sort,setSort]=useState<'recent'|'name'|'size'|'pages'>('recent');
    const [expanded,setExpanded]=useState<string|null>(null);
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
    async function action(doc: DocumentItem, op: 'delete' | 'retry' | 'restore' | 'retry-index') { setBusy(true); setMenu(null); setError(''); try {
        await api(`/documents/${doc.id}${op === 'delete' ? '' : '/' + op}`, { method: op === 'delete' ? 'DELETE' : 'POST' });
        if (op === 'delete'||op==='restore')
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
    const counts={all:docs.length,ready:docs.filter(d=>documentHealth(d).tone==='good').length,processing:processing.length,attention:docs.filter(d=>['warn','bad'].includes(documentHealth(d).tone)||d.status==='deleting').length};
    const filtered=docs.filter(d=>d.name.toLowerCase().includes(search.toLowerCase())&&(filter==='all'||(filter==='ready'&&documentHealth(d).tone==='good')||(filter==='processing'&&processing.includes(d))||(filter==='attention'&&(['warn','bad'].includes(documentHealth(d).tone)||d.status==='deleting')))).sort((a,b)=>sort==='name'?a.name.localeCompare(b.name):sort==='size'?Number(b.byteSize??-1)-Number(a.byteSize??-1):sort==='pages'?(b.pageCount??-1)-(a.pageCount??-1):0);
    const dismissModal = !!confirm && !busy;
    useEffect(() => {
        if (!dismissModal) return;
        const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setConfirm(null); };
        document.addEventListener('keydown', key);
        return () => document.removeEventListener('keydown', key);
    }, [dismissModal]);
    const megabytes = Math.round(session.limits.uploadBytes / 1024 / 1024);
    return <section className="library">
        <header className="section-heading"><div><h1>Library</h1><p>{docs.length === 0 ? 'The PDFs your answers are drawn from.' : `${docs.filter(isReady).length} of ${docs.length} ${docs.length === 1 ? 'document' : 'documents'} searchable`}</p></div><button className="primary" disabled={busy} onClick={() => input.current?.click()}><Plus size={16}/> Upload PDF</button></header>
        <input ref={input} className="sr-only" type="file" accept="application/pdf,.pdf" multiple onChange={e => void upload(Array.from(e.target.files ?? []))}/>
        <input ref={replacement} className="sr-only" type="file" accept="application/pdf,.pdf" onChange={e => void upload(Array.from(e.target.files ?? []), replace.current ?? undefined)}/>
        <div className={`dropzone ${drag ? 'dragging' : ''}`} onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={e => { e.preventDefault(); setDrag(false); void upload(Array.from(e.dataTransfer.files)); }}>
            <CloudUpload size={18}/>
            <p><strong>{batch ? `Uploading ${batch.current} of ${batch.total}` : busy ? 'Working on your documents…' : drag ? 'Release to upload' : 'Drop PDFs here'}</strong> {batch ? batch.name : <>or <button type="button" className="text-link" disabled={busy} onClick={() => input.current?.click()}>browse files</button></>}</p>
            <span className="dropzone-limits">Up to {megabytes} MB and {session.limits.maxPages} pages · {session.layoutEnabled ? 'Cloud layout extraction' : 'Local extraction with English OCR'}</span>
        </div>
        {batch && <div className="notice" role="status" aria-live="polite"><LoaderCircle size={15} className="spin"/> Sending {batch.name}. Extraction and indexing continue after upload.</div>}
        {error && <div role="alert" className="notice error">{error}</div>}
        <div className="library-toolbar">
            <div className="library-filters" role="group" aria-label="Filter documents">{([['all', 'All'], ['ready', 'Ready'], ['processing', 'Processing'], ['attention', 'Needs attention']] as const).map(([key, label]) => <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}<span>{counts[key]}</span></button>)}</div>
            <label className="search-box"><Search size={15}/><input aria-label="Search documents" placeholder="Search by name" value={search} onChange={e => setSearch(e.target.value)}/></label><select aria-label="Sort documents" className="library-sort" value={sort} onChange={e=>setSort(e.target.value as typeof sort)}><option value="recent">Recent</option><option value="name">Name A–Z</option><option value="size">Largest first</option><option value="pages">Most pages</option></select>
        </div>
        <div className="doc-table" role="table" aria-label="Documents">
            <div className="table-head" role="row"><span role="columnheader">Name</span><span role="columnheader">Status</span><span role="columnheader">Version</span><span role="columnheader" className="sr-only">Actions</span></div>
            {loading ? [68, 52, 60].map(w => <div className="doc-row" key={w} aria-hidden="true"><div className="doc-name"><span className="skeleton" style={{ width: `${w}%`, height: 14 }}/></div><span className="skeleton" style={{ width: 70, height: 12 }}/><span/><span/></div>)
            : filtered.length === 0 ? <div className="empty-small"><FileText size={22}/><h3>{search || filter !== 'all' ? 'Nothing matches' : 'Your library is empty'}</h3><p>{search || filter !== 'all' ? 'Try a different name or filter.' : 'Add a PDF above to make it searchable.'}</p></div>
            : filtered.map(d => {const h=documentHealth(d);const canPreview=!!previewVersion(d);return <div className="doc-row" role="row" key={d.id}>
                <div className="doc-name" role="cell"><FileText className="file-glyph" size={18}/><div className="min-w-0"><button className="filename" onClick={() => canPreview && onPreview(d)} disabled={!canPreview} title={d.name}>{d.name}</button><p>{[d.pageCount ? `${d.pageCount} ${d.pageCount === 1 ? 'page' : 'pages'}` : '', d.byteSize ? `${(Number(d.byteSize) / 1024 / 1024).toFixed(1)} MB` : ''].filter(Boolean).join(' · ')}</p>{h.coverage&&<p className="coverage-caption">{h.coverage}</p>}{h.issues.length>0&&<div className="doc-health"><button type="button" className="text-link health-toggle" aria-expanded={expanded===d.id} onClick={()=>setExpanded(expanded===d.id?null:d.id)}>{expanded===d.id?'Hide processing details':h.issues[0]!.title+' · View details'}</button>{expanded===d.id&&<div className="health-details">{h.issues.map((issue,i)=><div key={i} className="doc-health-issue"><strong>{issue.title}</strong><p>{issue.detail}</p>{issue.action==='retry-index'&&<button className="secondary small" disabled={busy} onClick={()=>void action(d,'retry-index')}>Retry AI indexing</button>}{issue.action==='retry'&&<button className="secondary small" disabled={busy} onClick={()=>void action(d,'retry')}>Retry processing</button>}{issue.action==='replace'&&isReady(d)&&<button className="secondary small" disabled={busy||!!d.pendingVersionId} onClick={()=>{replace.current=d;replacement.current?.click();}}>Replace PDF</button>}{issue.action==='upload'&&<button className="secondary small" disabled={busy} onClick={()=>input.current?.click()}>Upload corrected PDF</button>}{issue.action==='restore'&&<button className="secondary small" disabled={busy} onClick={()=>setConfirm({doc:d,action:'restore'})}>Restore previous version</button>}</div>)}{d.errorCode&&<small className="diagnostic-code">Reference: {d.errorCode}</small>}</div>}</div>}</div></div>
                <span role="cell"><Status doc={d}/></span>
                <span role="cell" className="version-text">{d.versionNumber ? `v${d.versionNumber}` : '—'}</span>
                <div className="doc-actions" role="cell">
                    {isReady(d) && <button title="Ask about this document" className="ask-doc" onClick={() => onChat([d.id])}>Ask</button>}
                    <div className="menu-wrap"><DocMenu label={`Actions for ${d.name}`} open={menu === d.id} setOpen={open => setMenu(open ? d.id : null)}>
                        {canPreview&&<button className="menu-item" role="menuitem" onClick={()=>{setMenu(null);onPreview(d);}}><FileText size={15}/> Preview PDF</button>}
                        {d.canRetryIndex&&!h.indexActive&&<button className="menu-item" role="menuitem" disabled={busy} onClick={()=>void action(d,'retry-index')}><RotateCcw size={15}/> Retry AI indexing</button>}
                        {isReady(d) && <><button className="menu-item" role="menuitem" disabled={busy || !!d.pendingVersionId} onClick={() => { setMenu(null); replace.current = d; replacement.current?.click(); }}><RefreshCw size={15}/> Replace version</button></>}
                        {(h.issues.some(i=>i.action==='retry') || d.status==='deleting') && <button className="menu-item" role="menuitem" disabled={busy} onClick={() => void action(d, 'retry')}><RotateCcw size={15}/> Retry processing</button>}
                        {d.status === 'failed' && d.activeVersionId && <button className="menu-item" role="menuitem" onClick={() => { setMenu(null); setConfirm({ doc: d, action: 'restore' }); }}><Clock3 size={15}/> Restore previous version</button>}
                        {d.status !== 'deleting' && <button className="menu-item danger-text" role="menuitem" onClick={() => { setMenu(null); setConfirm({ doc: d, action: 'delete' }); }}><Trash2 size={15}/> Delete document</button>}
                    </DocMenu></div>
                </div>
            </div>;})}
        </div>
        <p className="library-foot">Replacing a document clears the answers that used it. Deleting one also removes the questions and sources tied to it.</p>
        {confirm && <div className="modal-overlay" onClick={() => !busy && setConfirm(null)}><section role="dialog" aria-modal="true" aria-labelledby="confirm-title" className="modal" onClick={e => e.stopPropagation()}>
            <h2 id="confirm-title">{confirm.action === 'delete' ? 'Delete this document?' : 'Restore the previous version?'}</h2>
            <p>{confirm.action === 'delete' ? `${confirm.doc.name} and all its versions, extracted content, and affected chat content will be removed. Access is revoked immediately; cleanup finishes in the background.` : 'The previous version becomes searchable again. The failed version stays inactive.'}</p>
            <div className="modal-actions"><button className="secondary" autoFocus disabled={busy} onClick={() => setConfirm(null)}>Cancel</button><button className={confirm.action === 'delete' ? 'danger' : 'primary'} disabled={busy} onClick={() => void action(confirm.doc, confirm.action)}>{busy ? 'Working…' : confirm.action === 'delete' ? 'Delete document' : 'Restore version'}</button></div>
        </section></div>}
    </section>;
}
function DocMenu({ label, open, setOpen, children }: { label: string; open: boolean; setOpen: (open: boolean) => void; children: React.ReactNode }) {
    const ref = useDismiss<HTMLDivElement>(open, () => setOpen(false));
    return <div ref={ref} className="menu-anchor"><button aria-label={label} aria-expanded={open} aria-haspopup="menu" className="icon-btn" onClick={() => setOpen(!open)}><Ellipsis size={18}/></button>{open && <div className="action-menu" role="menu">{children}</div>}</div>;
}
