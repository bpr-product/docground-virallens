'use client';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Files, LogOut, Menu, MessageSquare, Plus, X, Trash2, LoaderCircle, Monitor, Sun, Moon } from 'lucide-react';
import { Brand } from './brand';
import { Documents } from './documents';
import { ChatView } from './chat';
import { SourcePanel } from './source-panel';
import type { Selection } from './source-panel';
import { api, ApiError, messageOf } from '../lib/api';
import type { Session, DocumentItem, Conversation, Chat, Message } from '../lib/api';
import { useDismiss } from '../lib/use-dismiss';
import { useTheme } from '../lib/theme';
import { groupByDay } from '../lib/conversation-groups';
import { blockingQueryError, savedMessage, settleChatRequest,chatErrorDetails } from '../lib/chat-request';
import { previewVersion } from '../lib/document-health';
import type { RequestProgress,ChatAttempt, ChatPhase } from '../lib/chat-request';
export function Workspace({ session, onSignOut }: {
    session: Session;
    onSignOut: () => Promise<void>;
}) {
    const client = useQueryClient();
    // Cache keys must remain isolated even if another tab changes the session.
    const workspaceId = session.workspace.id;
    const [view, setView] = useState<'chat' | 'documents'>('chat'), [chatId, setChatId] = useState<string | null>(null), [scope, setScope] = useState<string[] | null>(null), [selection, setSelection] = useState<Selection | null>(null), [mobile, setMobile] = useState(false), [account, setAccount] = useState(false), [error, setError] = useState(''), [busy, setBusy] = useState(false), [phase, setPhase] = useState<ChatPhase>('answering'), [pending, setPending] = useState<ChatAttempt | null>(null);
    const [historyEpoch, setHistoryEpoch] = useState(0);
    const [errorRetry,setErrorRetry]=useState(true),[errorReference,setErrorReference]=useState<string|undefined>(),[errorCapacity,setErrorCapacity]=useState(false);
    const revision = session.workspace.revision;
    const generation = useRef(0);
    const activeRequest = useRef<AbortController | null>(null);
    const activeRevision = useRef(session.workspace.revision);
    const requestBusy = useRef(false);
    const docs = useQuery({ queryKey: ['documents', workspaceId], queryFn: ({ signal }) => api<DocumentItem[]>('/documents', { signal }), refetchInterval: query => query.state.data?.some(d => ['processing', 'queued', 'uploading', 'extracting', 'embedding', 'indexing', 'updating', 'deleting'].includes(d.status)||d.jobStatus==='queued'||d.jobStatus==='running') ? 3000 : 15000 });
    const chats = useQuery({ queryKey: ['conversations', workspaceId, revision, historyEpoch], queryFn: ({ signal }) => api<Conversation[]>('/conversations', { signal }), refetchInterval: busy ? false : 15000 });
    const chat = useQuery({ queryKey: ['chat', workspaceId, chatId, revision, historyEpoch], queryFn: ({ signal }) => api<Chat>(`/conversations/${chatId}/messages`, { signal }), enabled: !!chatId, refetchInterval: busy ? false : 10000, refetchOnWindowFocus: !busy });
    const progress=useQuery({queryKey:['request-progress',workspaceId,pending?.conversationId,pending?.requestId],queryFn:({signal})=>api<RequestProgress>(`/conversations/${pending!.conversationId}/requests/${pending!.requestId}`,{signal}),enabled:busy&&phase==='answering'&&!!pending?.conversationId,refetchInterval:2000,retry:false,refetchOnWindowFocus:false,gcTime:0});
    const documents = docs.data ?? [];
    const conversations = chats.data ?? [];
    async function refresh() { await Promise.all([client.invalidateQueries({ queryKey: ['documents'] }), client.invalidateQueries({ queryKey: ['conversations'] }), client.invalidateQueries({ queryKey: ['me'] }), client.invalidateQueries({ queryKey: ['chat'] })]); }
    function fenceRequest() { generation.current++; activeRequest.current?.abort(); }
    function resetChat(ids: string[] | null = null) { fenceRequest(); setView('chat'); setChatId(null); setScope(ids); setSelection(null); setPending(null); setError(''); setMobile(false); }
    function changed(documentId: string, operation: 'replace' | 'delete' | 'restore') {
        fenceRequest();
        setSelection(null);
        setPending(null);
        setError('');
        // Keep the chat identity; switch to a fresh cache generation immediately.
        // Never broaden a selected scope when a document disappears.
        if (operation === 'delete') setScope(ids => ids === null ? null : ids.filter(id => id !== documentId));
        setHistoryEpoch(epoch => epoch + 1);
        client.removeQueries({ queryKey: ['citation', workspaceId] });
        void refresh();
    }
    useEffect(() => {
        if (activeRevision.current !== revision) {
            activeRevision.current = revision;
            generation.current++;
            activeRequest.current?.abort();
            setSelection(null);
            setPending(null);
            setError('');
            client.removeQueries({ queryKey: ['citation', workspaceId] });
        }
        // Old history cache entries cannot be used under the new revision/epoch.
        client.removeQueries({ queryKey: ['chat', workspaceId], type: 'inactive' });
        client.removeQueries({ queryKey: ['conversations', workspaceId], type: 'inactive' });
    }, [revision, historyEpoch, client, workspaceId]);
    useEffect(() => { if (chat.error instanceof ApiError && chat.error.status === 404 && chatId) {
        resetChat();
        setError('This conversation is no longer available. A source may have been replaced or deleted.');
    } }, [chat.error, chatId]);
    const selectedMessage=selection?.type==='answer'?chat.data?.messages.find(m=>m.id===selection.messageId):undefined;
    useEffect(() => {
        if (!selection || !docs.data) return;
        const current=(id:string)=>docs.data?.find(d=>d.id===id);
        if (selection.type==='document') {
            const d=current(selection.document.id);
            if (!d || !previewVersion(d) || previewVersion(d)!==previewVersion(selection.document)) setSelection(null);
        } else {
            if (!selectedMessage || selectedMessage.answer.status==='invalidated') {setSelection(null);return;}
            const stale=selectedMessage.answer.citations.some(c=>{const d=current(c.documentId);return !d||d.activeVersionId!==c.versionId||!['ready','partial'].includes(d.status);});
            const staleRecord=(selectedMessage.answer.metadataSources??[]).some(r=>{const d=current(r.documentId);return !d||d.status==='deleting'||![d.versionId,d.activeVersionId,d.pendingVersionId].includes(r.versionId);});
            if (stale||staleRecord) setSelection(null);
        }
    }, [docs.data, selection, selectedMessage]);
    function openChat(c: Conversation) { fenceRequest(); setChatId(c.id); setScope(c.documentIds); setView('chat'); setPending(null); setSelection(null); setMobile(false); setError(''); }
    // If an earlier request was saved after the connection dropped, reconcile it by ID.
    useEffect(() => {
        if (!busy && pending && savedMessage(chat.data, pending)) {
            setPending(null);
            setError('');
        }
    }, [busy, pending, chat.data]);
    useEffect(() => () => { generation.current++; activeRequest.current?.abort(); }, []);
    async function ask(question: string, retry?: ChatAttempt | null) {
        if (requestBusy.current) return;
        requestBusy.current = true;
        const controller = new AbortController();
        activeRequest.current = controller;
        setBusy(true);
        setPhase('answering');
        setError('');setErrorRetry(true);setErrorReference(undefined);setErrorCapacity(false);
        const current = generation.current;
        const isCurrent = () => generation.current === current;
        let attempt = retry ?? { question, requestId: crypto.randomUUID(), conversationId: chatId ?? undefined };
        setPending(attempt);
        try {
            let id = attempt.conversationId;
            if (!id) {
                const c = await api<Conversation>('/conversations', { method: 'POST', body: JSON.stringify({ documentIds: scope }), signal: controller.signal });
                id = c.id;
                if (!isCurrent()) return;
                attempt = { ...attempt, conversationId: id };
                setChatId(id);
                setPending(attempt);
            }
            const path = `/conversations/${id}/messages`;
            const result = await settleChatRequest(attempt, {
                send: () => api<Message>(path, { method: 'POST', body: JSON.stringify({ question: attempt.question, requestId: attempt.requestId }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(300_000)]) }),
                readHistory: () => api<Chat>(path, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) }),
                isCurrent,
                onPhase: next => { if (isCurrent()) setPhase(next); },
                retry: Boolean(retry),
            });
            if (!result || !isCurrent()) return;
            // Cancel an older polling read before publishing authoritative history.
            await client.cancelQueries({ queryKey: ['chat', workspaceId, id, revision, historyEpoch], exact: true });
            if (!isCurrent()) return;
            client.setQueryData(['chat', workspaceId, id, revision, historyEpoch], result);
            setPending(null);
            setError('');
            // A sidebar refresh failure must never turn a saved answer into an error.
            void client.invalidateQueries({ queryKey: ['conversations', workspaceId] });
        }
        catch (e) {
            if (isCurrent()) {
                const info=chatErrorDetails(e);setError(info.message);setErrorRetry(info.retry);setErrorReference(info.reference);setErrorCapacity(info.capacity===true);
                if (e instanceof ApiError && e.status === 404) {
                    setPending(null);
                    setChatId(null);
                }
            }
        }
        finally {
            activeRequest.current = null;
            requestBusy.current = false;
            setBusy(false);
        }
    }
    async function removeChat(id: string) { if (!window.confirm('Delete this conversation and its messages?'))
        return; try {
        await api(`/conversations/${id}`, { method: 'DELETE' });
        if (id === chatId)
            resetChat();
        client.removeQueries({ queryKey: ['chat', workspaceId, id] });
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
    const blockingError = blockingQueryError(docs.error, docs.data, busy) ?? blockingQueryError(chats.error, chats.data, busy);
    const historyError = pending ? undefined : blockingQueryError(chat.error, chat.data, busy);
    const pendingSaved = pending && savedMessage(chat.data, pending);
    const pendingQuestion = pending && !pendingSaved ? pending.question : '';
    const visibleError = busy || pendingSaved ? '' : error || (historyError ? messageOf(historyError) : '');
    const accountRef = useDismiss<HTMLDivElement>(account, () => setAccount(false));
    const {theme,setTheme}=useTheme();
    const firstName=(session.user.name??'').trim().split(/\s+/)[0]??'';
    const side = <>
        <Brand />
        <button className="new-chat" onClick={() => resetChat()}><Plus size={16}/> New conversation</button>
        <nav className="nav-group" aria-label="Workspace">
            <button className={`nav-item ${view === 'documents' ? 'selected' : ''}`} aria-current={view === 'documents' ? 'page' : undefined} onClick={() => { setView('documents'); setSelection(null); setMobile(false); }}><Files size={17}/> Library <span className="nav-count">{documents.length}</span></button>
            <button className={`nav-item ${view === 'chat' && !chatId ? 'selected' : ''}`} aria-current={view === 'chat' && !chatId ? 'page' : undefined} onClick={() => { setView('chat'); setMobile(false); }}><MessageSquare size={17}/> Conversations</button>
        </nav>
        <div className="recent" aria-label="Recent conversations">
            {conversations.length === 0
                ? chats.isPending ? <div className="skeleton-list" aria-label="Loading conversations">{[72, 54, 64].map(w => <span key={w} className="skeleton" style={{ width: `${w}%` }}/>)}</div> : <p className="nav-empty">{chats.error ? 'Could not load conversations.' : 'Your conversations will appear here.'}</p>
                : groupByDay(conversations).map(([label,items])=><div key={label} className="recent-group"><span className="nav-label">{label}</span>{items.map(c => <div key={c.id} className={`recent-row ${c.id === chatId && view === 'chat' ? 'selected' : ''}`}><button className="recent-title" title={c.title} aria-current={c.id === chatId && view === 'chat' ? 'page' : undefined} onClick={() => openChat(c)}><span>{c.title}</span></button><button className="recent-delete" aria-label={`Delete ${c.title}`} onClick={() => void removeChat(c.id)}><Trash2 size={14}/></button></div>)}</div>)}
        </div>
        <div className="sidebar-footer" ref={accountRef}>
            {account && <div className="account-menu" role="menu"><span>{session.user.email}</span><div className="theme-row"><span id="theme-label">Appearance</span><div className="theme-switch" role="group" aria-labelledby="theme-label">{([['system', Monitor, 'Match system'], ['light', Sun, 'Light'], ['dark', Moon, 'Dark']] as const).map(([value, Icon, label]) => <button key={value} type="button" role="menuitemradio" aria-checked={theme === value} aria-label={label} title={label} onClick={() => setTheme(value)}><Icon size={14}/></button>)}</div></div><button className="menu-item" role="menuitem" onClick={() => void logout()}><LogOut size={15}/> Sign out</button></div>}
            <button className="account" aria-expanded={account} aria-haspopup="menu" onClick={() => setAccount(!account)}><span className="avatar">{(session.user.name || session.user.email).slice(0, 2).toUpperCase()}</span><span className="account-info"><strong>{session.user.name || 'My account'}</strong><small>Private workspace</small></span><ChevronDown size={14}/></button>
        </div>
    </>;

    return <main className="app-shell"><header className="mobile-top"><button className="icon-btn" aria-label="Open menu" onClick={() => setMobile(!mobile)}>{mobile ? <X size={22}/> : <Menu size={22}/>}</button><Brand /><button className="icon-btn" aria-label="New conversation" onClick={() => resetChat()}><Plus size={22}/></button></header>{mobile && <div className="sidebar-overlay" onClick={() => setMobile(false)}/>}<aside className={`sidebar ${mobile ? 'mobile-open' : ''}`}>{side}</aside><div className="main-content">{blockingError ? <div className="notice error top-notice" role="alert">{messageOf(blockingError)} <button className="text-link" onClick={() => void refresh()}>Retry</button></div> : null}{view === 'documents' ? <Documents loading={docs.isPending} docs={documents} session={session} refresh={refresh} onChat={ids => resetChat(ids)} onPreview={document => setSelection({ type: 'document', document })} onChange={changed}/> : chatId && !chat.data && !busy ? <section className="loading"><p>{chat.error ? messageOf(chat.error) : <><LoaderCircle className="spin" size={18}/> Loading conversation…</>}</p>{chat.error && <button className="secondary" onClick={() => void chat.refetch()}>Retry</button>}</section> : <ChatView key={chatId ?? 'new'} name={firstName} chat={chat.data} docs={documents} scope={scope} setScope={setScope} onAsk={q => void ask(q)} onLibrary={() => {setView('documents');setSelection(null);}} onSource={(m,citationId) => setSelection({type:'answer',messageId:m.id,citationId})} busy={busy} phase={phase} progress={progress.isError?null:progress.data?.stage??null} pending={pendingQuestion} error={visibleError} errorRetry={errorRetry} errorReference={pendingQuestion?errorReference:undefined} errorCapacity={!!pendingQuestion&&errorCapacity} onRetry={() => pending && void ask(pending.question, pending)}/>}</div>{selection && (selection.type==='document'||selectedMessage) && <SourcePanel workspaceId={workspaceId} key={selection.type === 'answer' ? `${selection.messageId}:${selection.citationId??'all'}` : selection.document.id} selection={selection} message={selectedMessage} onClose={() => setSelection(null)}/>}</main>;
}
