import type { Conversation } from './api.ts';
/** Local calendar boundaries, not rolling 24-hour buckets (DST-safe). */
export function groupByDay(items: Conversation[], now=new Date()): [string,Conversation[]][] {
    const start=new Date(now);start.setHours(0,0,0,0);
    const yesterday=new Date(start);yesterday.setDate(yesterday.getDate()-1);
    const week=new Date(start);week.setDate(week.getDate()-7);
    const groups=new Map<string,Conversation[]>([['Today',[]],['Yesterday',[]],['Previous 7 days',[]],['Earlier',[]]]);
    for(const c of items){const t=Date.parse(c.updatedAt);const k=t>=+start?'Today':t>=+yesterday?'Yesterday':t>=+week?'Previous 7 days':'Earlier';groups.get(k)!.push(c);}
    return [...groups].filter(([,items])=>items.length>0);
}
