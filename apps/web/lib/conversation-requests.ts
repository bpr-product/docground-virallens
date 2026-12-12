import {savedMessage,chatErrorDetails,type ChatAttempt,type ChatPhase} from './chat-request.ts';
import type {Chat} from './api.ts';
export type TurnIssue=ReturnType<typeof chatErrorDetails>;
export type PendingTurn={attempt:ChatAttempt;phase:ChatPhase;busy:boolean;issue?:TurnIssue};
export type RunToken={key:string;attempt:ChatAttempt;controller:AbortController};
export type RequestSnapshot={entries:ReadonlyMap<string,PendingTurn>;activeKey:string|null;busy:boolean};
/** Workspace-owned state, independent of navigation. One active request per
 * workspace; all transitions are fenced by the immutable request identity. */
export class ConversationRequests{
    private entries=new Map<string,PendingTurn>();
    private active:RunToken|null=null;
    snapshot():RequestSnapshot{return {entries:new Map(this.entries),activeKey:this.active?.key??null,busy:!!this.active};}
    start(key:string,attempt:ChatAttempt):RunToken|null{
        if(this.active)return null;
        const token={key,attempt,controller:new AbortController()};
        this.active=token;this.entries.set(key,{attempt,phase:'answering',busy:true});return token;
    }
    current(token:RunToken){return this.active===token&&!token.controller.signal.aborted;}
    bind(token:RunToken,conversationId:string):boolean{
        if(!this.current(token))return false;
        const entry=this.entries.get(token.key);
        if(!entry||entry.attempt.requestId!==token.attempt.requestId)return false;
        this.entries.delete(token.key);token.key=conversationId;token.attempt={...token.attempt,conversationId};
        this.entries.set(token.key,{...entry,attempt:token.attempt});return true;
    }
    phase(token:RunToken,phase:ChatPhase){
        if(!this.current(token))return;
        const entry=this.entries.get(token.key);
        if(entry?.attempt.requestId===token.attempt.requestId)this.entries.set(token.key,{...entry,phase});
    }
    fail(token:RunToken,issue:TurnIssue){
        if(!this.current(token))return;
        const entry=this.entries.get(token.key);
        if(entry?.attempt.requestId===token.attempt.requestId)this.entries.set(token.key,{...entry,busy:false,issue});
    }
    complete(token:RunToken){
        if(this.current(token)&&this.entries.get(token.key)?.attempt.requestId===token.attempt.requestId)this.entries.delete(token.key);
    }
    release(token:RunToken){
        if(this.active!==token)return;
        this.active=null;
        const entry=this.entries.get(token.key);
        if(entry?.busy&&entry.attempt.requestId===token.attempt.requestId)this.entries.delete(token.key);
    }
    discardInactiveDraft(key:string){if(key.startsWith('draft:')&&this.active?.key!==key)this.entries.delete(key);}
    cancel(key:string){this.entries.delete(key);if(this.active?.key===key)this.active.controller.abort();}
    cancelAll(){this.entries.clear();this.active?.controller.abort();}
    reconcile(key:string,history:Chat|undefined):boolean{
        const entry=this.entries.get(key);
        if(!entry||entry.busy||!savedMessage(history,entry.attempt))return false;
        this.entries.delete(key);return true;
    }
}
