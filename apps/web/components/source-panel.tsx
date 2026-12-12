'use client';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, ExternalLink, FileText, X, LoaderCircle, AlertTriangle } from 'lucide-react';
import type { Citation, Source, DocumentItem } from '../lib/api';
import { api, fileUrl, messageOf } from '../lib/api';
export type Selection = {
    type: 'citation';
    messageId: string;
    citation: Citation;
} | {
    type: 'document';
    document: DocumentItem;
};
export function SourcePanel({ selection, onClose, workspaceId }: {
    workspaceId: string;
    selection: Selection;
    onClose: () => void;
}) {
    const citation = selection.type === 'citation' ? selection.citation : null;
    const query = useQuery({ queryKey: ['citation', workspaceId, selection.type === 'citation' ? selection.messageId : '', citation?.id], queryFn: ({ signal }) => api<Source>(`/messages/${selection.type === 'citation' ? selection.messageId : ''}/citations/${citation?.id}`, { signal }), enabled: !!citation, retry: false });
    const source = query.data;
    const doc = selection.type === 'document' ? selection.document : null;
    const url = source ? fileUrl(source.documentId, source.versionId, source.pageNumber) : doc?.activeVersionId ? fileUrl(doc.id, doc.activeVersionId) : null;
    return <aside className="source-panel"><header><div><span className="eyebrow">VERIFY THE EVIDENCE</span><h2>{citation ? 'Source details' : 'Document preview'}</h2></div><button className="icon-btn" aria-label="Close source viewer" onClick={onClose}><X size={21}/></button></header><div className="source-panel-body"><div className="source-file"><span className="file-icon"><FileText size={22}/></span><div><h3>{citation?.documentName ?? doc?.name}</h3><p>{citation ? `Page ${citation.pageNumber}` : doc?.pageCount ? `${doc.pageCount} pages` : 'PDF document'}</p></div></div>{query.isLoading && citation ? <p className="thinking"><LoaderCircle className="spin" size={16}/> Checking access…</p> : query.error ? <div className="notice error">{messageOf(query.error)}</div> : source ? <><div className="evidence-quote"><span><BookOpen size={15}/> CITED PASSAGE</span><blockquote>“{source.quote}”</blockquote></div>{source.extractionMethod === 'ocr' && <p className="subtle-notice"><AlertTriangle size={16}/> Text recognized from a scanned page. Check the original for exact wording and values.</p>}<details className="context-details"><summary>Read extracted context</summary><pre>{source.content}</pre></details></> : null}{url && <><a href={url} target="_blank" rel="noopener noreferrer" className="secondary full"><ExternalLink size={16}/> Open original PDF{source ? ` · Page ${source.pageNumber}` : ''}</a><div className="pdf-preview"><iframe title="Original PDF preview" src={url} sandbox="allow-same-origin" referrerPolicy="no-referrer"/></div><p className="muted small-text">If your browser cannot preview the PDF, use Open original PDF above.</p></>}</div></aside>;
}
