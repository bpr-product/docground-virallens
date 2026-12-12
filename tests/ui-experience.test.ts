import {test} from 'node:test';
import assert from 'node:assert/strict';
import {groupByDay} from '../apps/web/lib/conversation-groups.ts';
import {themeBootScript,themeKey} from '../apps/web/lib/theme-boot.ts';
import {chatErrorDetails} from '../apps/web/lib/chat-request.ts';
import {ApiError,type Conversation} from '../apps/web/lib/api.ts';
import {runInNewContext} from 'node:vm';

test('history groups use local calendar days and retain all conversations',()=>{
    const now=new Date(2026,11,12,15);
    const entry=(id:string,day:number):Conversation=>({id,title:id,documentIds:null,createdAt:new Date(2026,11,day,13).toISOString(),updatedAt:new Date(2026,11,day,13).toISOString()});
    assert.deepEqual(groupByDay([entry('old',1),entry('today',12),entry('week',9),entry('yesterday',11)],now).map(([k,v])=>[k,v.map(c=>c.id)]),[['Today',['today']],['Yesterday',['yesterday']],['Previous 7 days',['week']],['Earlier',['old']]]);
});
test('prepaint theme reads only a valid stored choice and handles blocked storage',()=>{
    for(const value of ['dark','light','system','bad']){
        const document={documentElement:{dataset:{} as Record<string,string>}};
        runInNewContext(themeBootScript,{document,localStorage:{getItem:(key:string)=>{assert.equal(key,themeKey);return value;}}});
        assert.equal(document.documentElement.dataset.theme,['dark','light'].includes(value)?value:undefined);
    }
    assert.doesNotThrow(()=>runInNewContext(themeBootScript,{localStorage:{getItem(){throw Error('blocked');}}}));
});
test('capacity notice does not remove error reference or retry guidance',()=>{
    const e=chatErrorDetails(new ApiError(503,'AI_PROVIDER_LIMIT','blocked','ref',true));
    assert.equal(e.capacity,true);assert.equal(e.reference,'ref');assert.equal(e.retry,true);
    assert.equal(chatErrorDetails(new ApiError(422,'AI_INPUT_BUDGET','large')).capacity,false);
});
