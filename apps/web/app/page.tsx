'use client';
import { useEffect, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, ChevronDown, Files, FileText, LogOut, Menu, MessageSquare, Plus, ShieldCheck, X, Trash2, LoaderCircle } from 'lucide-react';
import { Brand } from '../components/brand';
import { AuthScreen } from '../components/auth';
import { Documents } from '../components/documents';
import { ChatView } from '../components/chat';
import { SourcePanel } from '../components/source-panel';
import type { Selection } from '../components/source-panel';
import { api, request, ApiError, messageOf } from '../lib/api';
import type { Session, DocumentItem, Conversation, Chat, Message } from '../lib/api';
export default function Page() { const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0, refetchOnWindowFocus: true } } })); return <QueryClientProvider client={client}><Root /></QueryClientProvider>; }
function Root() { const client = useQueryClient(); const me = useQuery({ queryKey: ['me'], queryFn: ({ signal }) => api<Session>('/me', { signal }), refetchInterval: 15000 }); if (me.isPending)
    return <main className="loading"><Brand /><p><LoaderCircle className="spin" size={18}/> Opening your workspace…</p></main>; if (me.error) {
    if (me.error instanceof ApiError && me.error.status === 401)
        return <AuthScreen onSuccess={async () => { client.removeQueries({ predicate: q => q.queryKey[0] !== 'me' }); await me.refetch(); }}/>;
    return <main className="loading"><Brand /><p role="alert">{messageOf(me.error)}</p><button className="primary" onClick={() => void me.refetch()}>Try again</button></main>;
} return me.data ? <Workspace key={me.data.user.id} session={me.data} onSignOut={async () => { await request('/api/auth/sign-out', { method: 'POST', body: '{}' }); await client.cancelQueries(); client.clear(); window.location.reload(); }}/> : null; }
function Workspace({ session, onSignOut }: {
    session: Session;
    onSignOut: () => Promise<void>;
}) {
    const client = useQueryClient();
    const [view, setView] = useState<'chat' | 'documents'>('chat'), [chatId, setChatId] = useState<string | null>(null), [scope, setScope] = useState<string[] | null>(null), [selection, setSelection] = useState<Selection | null>(null), [mobile, setMobile] = useState(false), [account, setAccount] = useState(false), [error, setError] = useState(''), [busy, setBusy] = useState(false), [pending, setPending] = useState<{
        question: string;
        requestId: string;
        conversationId?: string;
    } | null>(null);
    const generation = useRef(0);
    const activeRevision = useRef(session.workspace.revision);
    const requestBusy = useRef(false);
    const docs = useQuery({ queryKey: ['documents'], queryFn: ({ signal }) => api<DocumentItem[]>('/documents', { signal }), refetchInterval: 3000 });
    const chats = useQuery({ queryKey: ['conversations'], queryFn: ({ signal }) => api<Conversation[]>('/conversations', { signal }), refetchInterval: 5000 });
    const chat = useQuery({ queryKey: ['chat', chatId], queryFn: ({ signal }) => api<Chat>(`/conversations/${chatId}/messages`, { signal }), enabled: !!chatId, refetchInterval: 5000 });
    const documents = docs.data ?? [];
    const conversations = chats.data ?? [];
    async function refresh() { await Promise.all([client.invalidateQueries({ queryKey: ['documents'] }), client.invalidateQueries({ queryKey: ['conversations'] }), client.invalidateQueries({ queryKey: ['me'] }), client.invalidateQueries({ queryKey: ['chat'] })]); }
    function resetChat(ids: string[] | null = null) { generation.current++; setView('chat'); setChatId(null); setScope(ids); setSelection(null); setPending(null); setError(''); setMobile(false); }
    function changed() { generation.current++; setSelection(null); setPending(null); setChatId(null); setScope(null); setError(''); client.removeQueries({ queryKey: ['chat'] }); client.removeQueries({ queryKey: ['citation'] }); void refresh(); }
    useEffect(() => { if (activeRevision.current !== session.workspace.revision) {
        activeRevision.current = session.workspace.revision;
        setSelection(null);
        client.removeQueries({ queryKey: ['citation'] });
        void client.invalidateQueries({ queryKey: ['chat'] });
        void client.invalidateQueries({ queryKey: ['conversations'] });
    } }, [session.workspace.revision, client]);
    useEffect(() => { if (chat.error instanceof ApiError && chat.error.status === 404 && chatId) {
        resetChat();
        setError('This conversation is no longer available. A source may have been replaced or deleted.');
    } }, [chat.error, chatId]);
    useEffect(() => { if (selection) {
        const id = selection.type === 'citation' ? selection.citation.documentId : selection.document.id;
        const version = selection.type === 'citation' ? selection.citation.versionId : selection.document.activeVersionId;
        const current = docs.data?.find(d => d.id === id);
        if (docs.data && (!current || current.activeVersionId !== version || !['ready', 'partial'].includes(current.status)))
            setSelection(null);
    } }, [docs.data, selection]);
    function openChat(c: Conversation) { generation.current++; setChatId(c.id); setScope(c.documentIds); setView('chat'); setPending(null); setSelection(null); setMobile(false); setError(''); }
    async function ask(question: string, retry?: typeof pending) {
        if (requestBusy.current)
            return;
        requestBusy.current = true;
        setBusy(true);
        setError('');
        const current = generation.current;
        const attempt = retry ?? { question, requestId: crypto.randomUUID(), conversationId: chatId ?? undefined };
        setPending(attempt);
        try {
            let id = attempt.conversationId;
            if (!id) {
                const c = await api<Conversation>('/conversations', { method: 'POST', body: JSON.stringify({ documentIds: scope }) });
                id = c.id;
                if (generation.current !== current)
                    return;
                setChatId(id);
                setPending({ ...attempt, conversationId: id });
            }
            const message = await api<Message>(`/conversations/${id}/messages`, { method: 'POST', body: JSON.stringify({ question: attempt.question, requestId: attempt.requestId }) });
            if (generation.current !== current)
                return;
            // Fetch authoritative history rather than rendering a possibly stale response from a completed request.
            const result = await api<Chat>(`/conversations/${id}/messages`);
            if (generation.current !== current)
                return;
            client.setQueryData(['chat', id], result);
            setPending(null);
            void message;
            await refresh();
        }
        catch (e) {
            if (generation.current === current) {
                setError(messageOf(e));
                if (e instanceof ApiError && e.status === 404) {
                    setPending(null);
                    setChatId(null);
                }
            }
        }
        finally {
            requestBusy.current = false;
            setBusy(false);
        }
    }
    async function removeChat(id: string) { if (!window.confirm('Delete this conversation and its messages?'))
        return; try {
        await api(`/conversations/${id}`, { method: 'DELETE' });
        if (id === chatId)
            resetChat();
        client.removeQueries({ queryKey: ['chat', id] });
        await refresh();
    }
    catch (e) {
        setError(messageOf(e));
    } }
    async function logout() { try {
        await onSignOut();
    }
    catch (e) {
        setError(messageOf(e));
    } }
    const side = <><Brand /><button className="new-chat" onClick={() => resetChat()}><Plus size={18}/> New conversation</button><div className="nav-group"><span className="nav-label">WORKSPACE</span><button className={`nav-item ${view === 'documents' ? 'selected' : ''}`} onClick={() => { setView('documents'); setSelection(null); setMobile(false); }}><Files size={19}/> Document library <span className="nav-count">{documents.length}</span></button><button className={`nav-item ${view === 'chat' ? 'selected' : ''}`} onClick={() => { setView('chat'); setMobile(false); }}><MessageSquare size={18}/> Conversations</button></div><div className="nav-group recent"><span className="nav-label">RECENT CONVERSATIONS</span>{conversations.length === 0 ? <p className="nav-empty">Your conversations will appear here.</p> : conversations.map(c => <div key={c.id} className={`recent-row ${c.id === chatId && view === 'chat' ? 'selected' : ''}`}><button className="recent-title" title={c.title} onClick={() => openChat(c)}><MessageSquare size={14}/><span>{c.title}</span></button><button className="recent-delete" aria-label={`Delete ${c.title}`} onClick={() => void removeChat(c.id)}><Trash2 size={14}/></button></div>)}</div><div className="sidebar-footer"><div className="private-note"><ShieldCheck size={16}/> Private personal workspace</div><div className="account-wrap">{account && <div className="account-menu"><span>{session.user.email}</span><button className="text-link" onClick={() => void logout()}><LogOut size={16}/> Sign out</button></div>}<button className="account" aria-expanded={account} onClick={() => setAccount(!account)}><span className="avatar">{(session.user.name || session.user.email).slice(0, 2).toUpperCase()}</span><span className="account-info"><strong>{session.user.name || 'My account'}</strong><small>Personal workspace</small></span><ChevronDown size={15}/></button></div></div></>;
    return <main className="app-shell"><header className="mobile-top"><button className="icon-btn" aria-label="Open menu" onClick={() => setMobile(!mobile)}>{mobile ? <X size={22}/> : <Menu size={22}/>}</button><Brand /><button className="icon-btn" aria-label="New conversation" onClick={() => resetChat()}><Plus size={22}/></button></header>{mobile && <div className="sidebar-overlay" onClick={() => setMobile(false)}/>}<aside className={`sidebar ${mobile ? 'mobile-open' : ''}`}>{side}</aside><div className="main-content">{docs.error || chats.error ? <div className="notice error top-notice" role="alert">{messageOf(docs.error ?? chats.error)} <button className="text-link" onClick={() => void refresh()}>Retry</button></div> : null}{view === 'documents' ? <Documents docs={documents} session={session} refresh={refresh} onChat={ids => resetChat(ids)} onPreview={document => setSelection({ type: 'document', document })} onChange={changed}/> : <ChatView key={chatId ?? 'new'} chat={chat.data} docs={documents} scope={scope} setScope={setScope} onAsk={q => void ask(q)} onLibrary={() => setView('documents')} onSource={(m, c) => setSelection({ type: 'citation', messageId: m.id, citation: c })} busy={busy} pending={pending?.question ?? ''} error={error || (chat.error ? messageOf(chat.error) : '')} onRetry={() => pending && void ask(pending.question, pending)}/>}</div>{selection && <SourcePanel key={selection.type === 'citation' ? selection.citation.id : selection.document.id} selection={selection} onClose={() => setSelection(null)}/>}</main>;
}
