'use client';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Files, LogOut, Menu, MessageSquare, Plus, X, Trash2, LoaderCircle, Monitor, Sun, Moon } from 'lucide-react';
import { Brand } from './brand';
import { ConfirmationDialog } from './confirmation-dialog';
import { Documents } from './documents';
import { ChatView } from './chat';
import { SourcePanel } from './source-panel';
import type { Selection } from './source-panel';
import { api, ApiError, messageOf } from '../lib/api';
import type { Session, DocumentItem, Conversation, Chat, Message } from '../lib/api';
import { useDismiss } from '../lib/use-dismiss';
import { useTheme } from '../lib/theme';
import { groupByDay } from '../lib/conversation-groups';
import { ConversationRequests } from '../lib/conversation-requests';
import { blockingQueryError, savedMessage, settleChatRequest,chatErrorDetails } from '../lib/chat-request';
import { previewVersion } from '../lib/document-health';
import type { RequestProgress,ChatAttempt } from '../lib/chat-request';
export function Workspace({ session, onSignOut }: {
    session: Session;
    onSignOut: () => Promise<void>;
}) {
    const client = useQueryClient();
    // Cache keys must remain isolated even if another tab changes the session.
    const workspaceId = session.workspace.id;
    const [view,setView]=useState<'chat'|'documents'>('chat'),[chatId,setChatId]=useState<string|null>(null),[scope,setScope]=useState<string[]|null>(null),[selection,setSelection]=useState<Selection|null>(null),[mobile,setMobile]=useState(false),[account,setAccount]=useState(false),[error,setError]=useState('');
    const [deleteTarget,setDeleteTarget]=useState<Conversation|null>(null),[deleting,setDeleting]=useState(false),[deleteError,setDeleteError]=useState('');
    const deletionActive=useRef(false);
    const [historyEpoch,setHistoryEpoch]=useState(0),[draftKey,setDraftKey]=useState('draft:0');
    const [requests]=useState(()=>new ConversationRequests());
    const [runs,setRuns]=useState(()=>requests.snapshot());
    const selectedKey=useRef('draft:0'),draftCounter=useRef(0);
    const publish=()=>setRuns(requests.snapshot());
    const key=chatId??draftKey;
    const run=runs.entries.get(key),pending=run?.attempt??null;
    const busy=run?.busy??false,phase=run?.phase??'answering';
    const otherBusy=runs.busy&&!busy;
    const errorRetry=run?.issue?.retry??true,errorReference=run?.issue?.reference,errorCapacity=run?.issue?.capacity??false;
    const revision=session.workspace.revision;
    const activeRevision=useRef(revision);
    const docs = useQuery({ queryKey: ['documents', workspaceId], queryFn: ({ signal }) => api<DocumentItem[]>('/documents', { signal }), refetchInterval: query => query.state.data?.some(d => ['processing', 'queued', 'uploading', 'extracting', 'embedding', 'indexing', 'updating', 'deleting'].includes(d.status)||d.jobStatus==='queued'||d.jobStatus==='running') ? 3000 : 15000 });
    const chats = useQuery({ queryKey: ['conversations', workspaceId, revision, historyEpoch], queryFn: ({ signal }) => api<Conversation[]>('/conversations', { signal }), refetchInterval: 15000 });
    const chat = useQuery({ queryKey: ['chat', workspaceId, chatId, revision, historyEpoch], queryFn: ({ signal }) => api<Chat>(`/conversations/${chatId}/messages`, { signal }), enabled: !!chatId, refetchInterval: busy ? false : 10000, refetchOnWindowFocus: !busy });
    const progress=useQuery({queryKey:['request-progress',workspaceId,pending?.conversationId,pending?.requestId],queryFn:({signal})=>api<RequestProgress>(`/conversations/${pending!.conversationId}/requests/${pending!.requestId}`,{signal}),enabled:busy&&phase==='answering'&&!!pending?.conversationId,refetchInterval:2000,retry:false,refetchOnWindowFocus:false,gcTime:0});
    const documents = docs.data ?? [];
    const conversations = chats.data ?? [];
    async function refresh() { await Promise.all([client.invalidateQueries({ queryKey: ['documents'] }), client.invalidateQueries({ queryKey: ['conversations'] }), client.invalidateQueries({ queryKey: ['me'] }), client.invalidateQueries({ queryKey: ['chat'] })]); }
    function fenceRequests(){requests.cancelAll();publish();}
    function selectKey(next:string){requests.discardInactiveDraft(selectedKey.current);selectedKey.current=next;publish();}
    function resetChat(ids:string[]|null=null){
        const next='draft:'+ ++draftCounter.current;
        selectKey(next);setDraftKey(next);setView('chat');setChatId(null);setScope(ids);setSelection(null);setError('');setMobile(false);
    }
    function changed(documentId: string, operation: 'replace' | 'delete' | 'restore') {
        fenceRequests();
        setSelection(null);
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
            fenceRequests();
            setSelection(null);
            setError('');
            client.removeQueries({ queryKey: ['citation', workspaceId] });
        }
        // Old history cache entries cannot be used under the new revision/epoch.
        client.removeQueries({ queryKey: ['chat', workspaceId], type: 'inactive' });
        client.removeQueries({ queryKey: ['conversations', workspaceId], type: 'inactive' });
    }, [revision, historyEpoch, client, workspaceId]);
    useEffect(() => { if (chat.error instanceof ApiError && chat.error.status === 404 && chatId) {
        requests.cancel(chatId);publish();resetChat();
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
    function openChat(c:Conversation){selectKey(c.id);setChatId(c.id);setScope(c.documentIds);setView('chat');setSelection(null);setMobile(false);setError('');}
    // Reconcile only the original conversation and immutable request ID.
    useEffect(()=>{if(requests.reconcile(key,chat.data))publish();},[key,chat.data,busy,pending,requests]);
    useEffect(()=>()=>requests.cancelAll(),[requests]);
    async function ask(question:string,retry?:ChatAttempt|null){
        const initialKey=selectedKey.current;
        if(initialKey!==key)return;
        const attempt=retry??{question,requestId:crypto.randomUUID(),conversationId:chatId??undefined};
        const token=requests.start(initialKey,attempt);
        if(!token)return;
        const signal=token.controller.signal,isCurrent=()=>requests.current(token);
        setError('');publish();
        try{
            let id=token.attempt.conversationId;
            if(!id){
                const c=await api<Conversation>('/conversations',{method:'POST',body:JSON.stringify({documentIds:scope}),signal});
                if(!requests.bind(token,c.id))return;
                id=c.id;
                // Do not steal focus if the user left the draft during creation.
                client.setQueryData<Conversation[]>(['conversations',workspaceId,revision,historyEpoch],old=>[c,...(old??[]).filter(x=>x.id!==c.id)]);
                client.setQueryData<Chat>(['chat',workspaceId,id,revision,historyEpoch],old=>old??{...c,messages:[]});
                if(selectedKey.current===initialKey){selectedKey.current=id;setChatId(id);}
                publish();void client.invalidateQueries({queryKey:['conversations',workspaceId]});
            }
            const path='/conversations/'+id+'/messages',submitted=token.attempt;
            const result=await settleChatRequest(submitted,{
                send:()=>api<Message>(path,{method:'POST',body:JSON.stringify({question:submitted.question,requestId:submitted.requestId}),signal:AbortSignal.any([signal,AbortSignal.timeout(300_000)])}),
                readHistory:()=>api<Chat>(path,{signal:AbortSignal.any([signal,AbortSignal.timeout(15_000)])}),
                isCurrent,onPhase:next=>{if(isCurrent()){requests.phase(token,next);publish();}},retry:Boolean(retry),
            });
            if(!result||!isCurrent())return;
            // Commit authoritative history to the origin, never the selected view.
            const cacheKey=['chat',workspaceId,id,revision,historyEpoch];
            await client.cancelQueries({queryKey:cacheKey,exact:true});
            if(!isCurrent())return;
            client.setQueryData(cacheKey,result);
            requests.complete(token);publish();
            void client.invalidateQueries({queryKey:['conversations',workspaceId]});
        }catch(e){
            if(isCurrent()){
                if(e instanceof ApiError&&e.status===404){
                    requests.cancel(token.key);
                    if(selectedKey.current===token.key){resetChat();setError('This conversation is no longer available. Start a new conversation to continue.');}
                }else requests.fail(token,chatErrorDetails(e));
                publish();
            }
        }finally{
            requests.release(token);
            if(selectedKey.current!==token.key)requests.discardInactiveDraft(token.key);
            publish();
        }
    }
    function confirmDelete(c:Conversation){if(deletionActive.current)return;setDeleteError('');setDeleteTarget(c);}
    async function removeChat(){
        if(!deleteTarget||deletionActive.current)return;
        const id=deleteTarget.id;
        deletionActive.current=true;setDeleting(true);setDeleteError('');
        try{
            try{await api('/conversations/'+id,{method:'DELETE'});}
            catch(error){if(!(error instanceof ApiError)||error.status!==404)throw error;}
            // Only a confirmed deletion (or an already absent conversation)
            // fences that conversation's pending turn. Other chats are untouched.
            requests.cancel(id);publish();
            await client.cancelQueries({queryKey:['conversations',workspaceId]});
            if(id===selectedKey.current)resetChat();
            client.removeQueries({queryKey:['chat',workspaceId,id]});
            client.setQueriesData<Conversation[]>({queryKey:['conversations',workspaceId]},old=>old?.filter(c=>c.id!==id));
            setDeleteTarget(null);
            void client.invalidateQueries({queryKey:['conversations',workspaceId]});
        }catch(e){setDeleteError(messageOf(e));}
        finally{deletionActive.current=false;setDeleting(false);}
    }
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
    const visibleError = busy || pendingSaved ? '' : run?.issue?.message || error || (historyError ? messageOf(historyError) : '');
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
                : groupByDay(conversations).map(([label,items])=><div key={label} className="recent-group"><span className="nav-label">{label}</span>{items.map(c => <div key={c.id} className={`recent-row ${c.id === chatId && view === 'chat' ? 'selected' : ''}`}><button className="recent-title" title={c.title} aria-current={c.id === chatId && view === 'chat' ? 'page' : undefined} onClick={() => openChat(c)}><span>{c.title}</span>{runs.entries.get(c.id)?.busy&&<LoaderCircle size={13} className="spin recent-pending" role="img" aria-label="Answer in progress"/>}</button><button className="recent-delete" aria-label={`Delete ${c.title}`} onClick={() => confirmDelete(c)}><Trash2 size={14}/></button></div>)}</div>)}
        </div>
        <div className="sidebar-footer" ref={accountRef}>
            {account && <div className="account-menu" role="menu"><span>{session.user.email}</span><div className="theme-row"><span id="theme-label">Appearance</span><div className="theme-switch" role="group" aria-labelledby="theme-label">{([['system', Monitor, 'Match system'], ['light', Sun, 'Light'], ['dark', Moon, 'Dark']] as const).map(([value, Icon, label]) => <button key={value} type="button" role="menuitemradio" aria-checked={theme === value} aria-label={label} title={label} onClick={() => setTheme(value)}><Icon size={14}/></button>)}</div></div><button className="menu-item" role="menuitem" onClick={() => void logout()}><LogOut size={15}/> Sign out</button></div>}
            <button className="account" aria-expanded={account} aria-haspopup="menu" onClick={() => setAccount(!account)}><span className="avatar">{(session.user.name || session.user.email).slice(0, 2).toUpperCase()}</span><span className="account-info"><strong>{session.user.name || 'My account'}</strong><small>Private workspace</small></span><ChevronDown size={14}/></button>
        </div>
    </>;

    return <main className="app-shell"><header className="mobile-top"><button className="icon-btn" aria-label="Open menu" onClick={() => setMobile(!mobile)}>{mobile ? <X size={22}/> : <Menu size={22}/>}</button><Brand /><button className="icon-btn" aria-label="New conversation" onClick={() => resetChat()}><Plus size={22}/></button></header>{mobile && <div className="sidebar-overlay" onClick={() => setMobile(false)}/>}<aside className={`sidebar ${mobile ? 'mobile-open' : ''}`}>{side}</aside><div className="main-content">{blockingError ? <div className="notice error top-notice" role="alert">{messageOf(blockingError)} <button className="text-link" onClick={() => void refresh()}>Retry</button></div> : null}{view === 'documents' ? <Documents loading={docs.isPending} docs={documents} session={session} refresh={refresh} onChat={ids => resetChat(ids)} onPreview={document => setSelection({ type: 'document', document })} onChange={changed}/> : chatId && !chat.data && !busy ? <section className="loading"><p>{chat.error ? messageOf(chat.error) : <><LoaderCircle className="spin" size={18}/> Loading conversation…</>}</p>{chat.error && <button className="secondary" onClick={() => void chat.refetch()}>Retry</button>}</section> : <ChatView key={chatId ?? 'new'} name={firstName} chat={chat.data} docs={documents} scope={scope} setScope={setScope} onAsk={q => void ask(q)} onLibrary={() => {setView('documents');setSelection(null);}} onSource={(m,citationId) => setSelection({type:'answer',messageId:m.id,citationId})} busy={busy} otherBusy={otherBusy} onOpenPending={conversations.some(c=>c.id===runs.activeKey)?()=>{const c=conversations.find(c=>c.id===runs.activeKey);if(c)openChat(c);}:undefined} phase={phase} progress={progress.isError?null:progress.data?.stage??null} pending={pendingQuestion} error={visibleError} errorRetry={errorRetry} errorReference={pendingQuestion?errorReference:undefined} errorCapacity={!!pendingQuestion&&errorCapacity} onRetry={() => pending && void ask(pending.question, pending)}/>}</div>{selection && (selection.type==='document'||selectedMessage) && <SourcePanel workspaceId={workspaceId} key={selection.type === 'answer' ? `${selection.messageId}:${selection.citationId??'all'}` : selection.document.id} selection={selection} message={selectedMessage} onClose={() => setSelection(null)}/>}{deleteTarget&&<ConfirmationDialog title="Delete conversation?" description={'“'+deleteTarget.title+'” and its messages will be permanently deleted. Your documents will not be affected.'} confirmLabel="Delete conversation" busy={deleting} error={deleteError} onCancel={()=>setDeleteTarget(null)} onConfirm={()=>void removeChat()}/>}</main>;
}
