/** Run ONLY against a dedicated, disposable local PostgreSQL/pgvector database.
 * Never point this test or its migration step at Neon or the reviewer database. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {Answer} from '../../packages/core/contracts.ts';
import {AppError} from '../../packages/core/errors.ts';
const target=new URL(process.env.DATABASE_URL??'postgresql://localhost/invalid');
if(process.env.AI_PROVIDER!=='cloudflare'||process.env.DOCGROUND_SYSTEM_TEST!=='1'||!['127.0.0.1','localhost','[::1]'].includes(target.hostname)||target.protocol!=='postgresql:'||target.pathname!=='/docground_system_test'||!!target.search||!!target.hash||(process.env.MIGRATION_DATABASE_URL&&process.env.MIGRATION_DATABASE_URL!==process.env.DATABASE_URL))throw new Error('Use DOCGROUND_SYSTEM_TEST=1 with a dedicated local docground_system_test database only.');
const {forUser,queueTransaction,transaction,lockWorkspace,bumpRevision,pool}=await import('../../packages/database/db.ts');
const {acquireChat,releaseChat,reserveCall,settleCall,checkAiSchema,purgeExpiredAiState}=await import('../../packages/database/ai-admission.ts');
const {aiPolicy,budgetLimits,chargeMilli}=await import('../../packages/core/ai-budget.ts');
const {guardedAI,withChatAdmission}=await import('../../packages/providers/ai-gateway.ts');
const {readCachedAnswer,writeCachedAnswer,readQueryEmbedding,writeQueryEmbedding}=await import('../../packages/database/rag-cache.ts');
const expected=(code:string)=>(error:unknown)=>error instanceof AppError&&error.code===code;
const users=[randomUUID(),randomUUID(),randomUUID()];
const ids:string[]=[];
const estimate={kind:'generation' as const,input:100,output:100};
async function meter(provider:string,subject='*'){
    return queueTransaction(async tx=>{const {rows:[row]}=await tx.query<{spent:string;reported:string;calls:string}>(`SELECT spent_milli::text AS spent,reported_calls::text AS reported,calls::text AS calls FROM docground.ai_meter WHERE provider=$1 AND subject=$2 AND day=(clock_timestamp() AT TIME ZONE 'UTC')::date`,[provider,subject]);return row;});
}
test('shared PostgreSQL admission, tenant boundaries and revision-safe caches',async t=>{
    try{
        await checkAiSchema();
        // This global cleanup is intentionally restricted to the disposable test DB.
        await queueTransaction(async tx=>{await tx.query('DELETE FROM docground.ai_rate_events');await tx.query('DELETE FROM docground.ai_leases');await tx.query('DELETE FROM docground.ai_meter');await tx.query('DELETE FROM docground.ai_control');});
        for(const user of users)ids.push(await forUser(user,async(_tx,ws)=>ws));
        const [a,b,c]=ids as [string,string,string];
        await t.test('one concurrent request per workspace; lease expiry recovers capacity',async()=>{
            const both=await Promise.allSettled([acquireChat('cloudflare',a),acquireChat('cloudflare',a)]);
            assert.equal(both.filter(r=>r.status==='fulfilled').length,1);
            const rejected=both.find(r=>r.status==='rejected');assert.ok(rejected&&rejected.status==='rejected'&&expected('AI_BUSY')(rejected.reason));
            const lease=both.find(r=>r.status==='fulfilled');assert.ok(lease&&lease.status==='fulfilled');
            await queueTransaction(async tx=>{await tx.query(`UPDATE docground.ai_leases SET expires_at=now()-interval '1 second' WHERE id=$1`,[lease.value]);});
            const recovered=await acquireChat('cloudflare',a);assert.notEqual(recovered,lease.value);await releaseChat('cloudflare',recovered);
            if(aiPolicy.chats===2){const first=await acquireChat('cloudflare',a),second=await acquireChat('cloudflare',b);try{await assert.rejects(acquireChat('cloudflare',c),expected('AI_BUSY'));}finally{await releaseChat('cloudflare',first);await releaseChat('cloudflare',second);}}
        });
        await t.test('reserves shared capacity atomically; reconciles exactly once',async()=>{
            const r=await reserveCall('cloudflare',a,'chat',estimate);
            assert.equal(Number((await meter('cloudflare'))?.spent),chargeMilli('cloudflare','generation',estimate));
            await settleCall(r,{input:60,output:10},null);
            await settleCall(r,{input:60,output:10},null);
            const actual=chargeMilli('cloudflare','generation',{input:60,output:10});
            assert.equal(Number((await meter('cloudflare'))?.spent),actual);
            assert.equal(Number((await meter('cloudflare',a))?.spent),actual);
            assert.equal(Number((await meter('cloudflare'))?.reported),1);
            const failed=await reserveCall('cloudflare',b,'chat',estimate);await settleCall(failed,undefined,'AI_INVALID_RESPONSE');
            assert.equal(Number((await meter('cloudflare'))?.spent),actual+failed.reserved);
            const expired=await reserveCall('cloudflare',b,'chat',estimate);
            await queueTransaction(async tx=>{await tx.query(`UPDATE docground.ai_leases SET expires_at=now()-interval '1 second' WHERE id=$1`,[expired.id]);});
            await settleCall(expired,{input:1,output:1},null);
            assert.equal(Number((await meter('cloudflare'))?.spent),actual+failed.reserved+expired.reserved);
        });
        await t.test('concurrent reservations cannot overspend the same workspace allowance',async()=>{
            const limits=budgetLimits('openai','chat');
            // Synthetic metering inputs, not real provider calls or model prompts.
            const near={kind:'embedding' as const,input:Math.floor(limits.workspace/1000*.7),output:0};
            const both=await Promise.allSettled([reserveCall('openai',a,'chat',near),reserveCall('openai',a,'chat',near)]);
            const ok=both.filter(r=>r.status==='fulfilled');assert.equal(ok.length,1);
            assert.ok(both.some(r=>r.status==='rejected'&&expected('AI_BUDGET_EXHAUSTED')(r.reason)));
            for(const r of ok)if(r.status==='fulfilled')await settleCall(r.value,undefined,'AI_INVALID_RESPONSE');
            assert.ok(Number((await meter('openai',a))?.spent)<=limits.workspace);
            assert.ok(Number((await meter('openai'))?.spent)<=limits.global);
        });
        await t.test('old successful call cannot close a newer outage circuit',async()=>{
            const old=await reserveCall('cloudflare',a,'chat',estimate);
            const newer=await reserveCall('cloudflare',b,'chat',estimate);
            await settleCall(newer,undefined,'AI_RATE_LIMITED');await settleCall(old,{input:1,output:1},null);
            await assert.rejects(reserveCall('cloudflare',a,'chat',estimate),expected('AI_CIRCUIT_OPEN'));
            await queueTransaction(async tx=>{await tx.query(`UPDATE docground.ai_control SET open_until=now()-interval '1 second' WHERE provider='cloudflare'`);});
            const probe=await reserveCall('cloudflare',a,'chat',estimate);
            await assert.rejects(reserveCall('cloudflare',b,'chat',estimate),expected('AI_CIRCUIT_OPEN'));
            await settleCall(probe,{input:1,output:1},null);
            const healthy=await reserveCall('cloudflare',b,'chat',estimate);await settleCall(healthy,{input:1,output:1},null);
        });
        await t.test('the gateway refuses unadmitted inference and meters admitted calls',async()=>{
            let executed=0;
            await assert.rejects(guardedAI(estimate,async()=>{executed++;return 1;}),expected('AI_CONTEXT_REQUIRED'));
            assert.equal(executed,0);
            const before=Number((await meter('cloudflare'))?.calls??0);
            const result=await withChatAdmission(a,()=>guardedAI(estimate,async(_signal,report)=>{executed++;report({input:8,output:2});return 7;}));
            assert.equal(result,7);assert.equal(executed,1);
            assert.equal(Number((await meter('cloudflare'))?.calls),before+1);
        });
        await t.test('backup has independent token ledger and shared rolling-window admission',async()=>{
            const before=Number((await meter('cloudflare'))?.spent??0);
            const near={kind:'generation' as const,input:Math.floor(aiPolicy.groqMinuteTokens*.7),output:0};
            const reserved=await reserveCall('groq',a,'chat',near);
            try{await assert.rejects(reserveCall('groq',b,'chat',near),expected('AI_PROVIDER_WINDOW'));}
            finally{await settleCall(reserved,{input:20,output:10},null);}
            assert.equal(Number((await meter('groq'))?.spent),30000);
            assert.equal(Number((await meter('cloudflare'))?.spent??0),before);
            const next=await reserveCall('groq',b,'chat',near);await settleCall(next,undefined,'AI_RATE_LIMITED',60000);
            await assert.rejects(reserveCall('groq',a,'chat',estimate),expected('AI_CIRCUIT_OPEN'));
            const healthy=await reserveCall('cloudflare',a,'chat',estimate);await settleCall(healthy,{input:10,output:1},null);
        });
        const doc=randomUUID(),version=randomUUID(),chunk=randomUUID(),conversation=randomUUID(),message=randomUUID(),citation=randomUUID();
        const keys={exact:'a'.repeat(64),semantic:'b'.repeat(64)},vectorKey='c'.repeat(64);
        const answer:Answer={status:'answered',explanation:'',claims:[{text:'RF-240 costs 1,450 INR per sheet.',citationIds:[citation]}],citations:[{id:citation,chunkId:chunk,documentId:doc,versionId:version,documentName:'Synthetic.pdf',pageNumber:1,claimIndex:0,quote:'RF-240 costs 1,450 INR per sheet.'}]};
        let revision='0';
        await t.test('seed exact and semantic cache under real RLS and composite foreign keys',async()=>{
            await forUser(users[0]!,async(tx,ws)=>{
                revision=await lockWorkspace(tx,ws);
                await tx.query(`INSERT INTO docground.documents(id,workspace_id,name,status) VALUES($1,$2,'Synthetic.pdf','ready')`,[doc,ws]);
                await tx.query(`INSERT INTO docground.versions(id,workspace_id,document_id,number,storage_key,checksum,byte_size,status) VALUES($1,$2,$3,1,$1::uuid::text,'synthetic',1,'ready')`,[version,ws,doc]);
                await tx.query(`UPDATE docground.documents SET active_version_id=$2 WHERE id=$1`,[doc,version]);
                await tx.query(`INSERT INTO docground.chunks(id,workspace_id,version_id,ordinal,page_number,kind,content) VALUES($1,$2,$3,0,1,'text',$4)`,[chunk,ws,version,answer.claims[0]!.text]);
                await tx.query(`INSERT INTO docground.conversations(id,workspace_id,document_ids) VALUES($1,$2,ARRAY[$3::uuid])`,[conversation,ws,doc]);
                await tx.query(`INSERT INTO docground.messages(id,workspace_id,conversation_id,request_id,question,answer,knowledge_revision) VALUES($1,$2,$3,$4,'Price?', $5,$6)`,[message,ws,conversation,randomUUID(),JSON.stringify(answer),revision]);
                await tx.query(`INSERT INTO docground.message_dependencies(workspace_id,message_id,version_id) VALUES($1,$2,$3)`,[ws,message,version]);
                await writeCachedAnswer(tx,ws,revision,keys,message,answer,[version],true);
                await writeQueryEmbedding(tx,ws,conversation,revision,vectorKey,'synthetic',[0,1],2);
                const hit=await readCachedAnswer(tx,ws,revision,keys);assert.equal(hit?.hit,'exact');assert.notEqual(hit?.answer.citations[0]?.id,citation);
                assert.equal((await readCachedAnswer(tx,ws,revision,{exact:'d'.repeat(64),semantic:keys.semantic}))?.hit,'semantic');
                assert.deepEqual(await readQueryEmbedding(tx,ws,conversation,revision,vectorKey,'synthetic',2),[0,1]);
                assert.equal(await readQueryEmbedding(tx,ws,conversation,revision,vectorKey,'other',2),null);
            });
        });
        await t.test('other tenant cannot read or write cached content; role boundaries enforced',async()=>{
            await forUser(users[1]!,async(tx,ws)=>{
                assert.equal(await readCachedAnswer(tx,ws,revision,keys),null);
                assert.equal(await readCachedAnswer(tx,a,revision,keys),null);
                assert.equal(await readQueryEmbedding(tx,a,conversation,revision,vectorKey,'synthetic',2),null);
            });
            await assert.rejects(forUser(users[1]!,async(tx)=>{await tx.query(`INSERT INTO docground.answer_cache(workspace_id,cache_key,revision,message_id,dependency_count,expires_at) VALUES($1,$2,$3,$4,1,now()+interval '1 minute')`,[a,'e'.repeat(64),revision,message]);}));
            await assert.rejects(forUser(users[0]!,async tx=>{await tx.query('SELECT * FROM docground.ai_meter');}));
            await assert.rejects(queueTransaction(async tx=>{await tx.query('SELECT * FROM docground.answer_cache');}));
            await assert.rejects(queueTransaction(async tx=>{await tx.query('SELECT * FROM docground.messages');}));
            const blocked=await queueTransaction(async tx=>tx.query('DELETE FROM docground.answer_cache WHERE expires_at>now()'));assert.equal(blocked.rowCount,0);
            await forUser(users[0]!,async tx=>{await tx.query(`UPDATE docground.query_embedding_cache SET expires_at=now()-interval '1 second'`);});
            await purgeExpiredAiState();
            await forUser(users[0]!,async(tx,ws)=>{assert.equal((await tx.query('SELECT cache_key FROM docground.query_embedding_cache')).rowCount,0);assert.equal((await tx.query('SELECT cache_key FROM docground.answer_cache')).rowCount,1);await writeQueryEmbedding(tx,ws,conversation,revision,vectorKey,'synthetic',[0,1],2);});
        });
        await t.test('text-only retrieval uses current authorized chunks without manufacturing vectors',async()=>{
            const {retrieve,retrieveDiscovery}=await import('../../packages/rag/retrieval.ts');
            const {activeModels}=await import('../../packages/providers/ai.ts');
            await forUser(users[0]!,async(tx,ws)=>{
                await tx.query('UPDATE docground.versions SET embedding_model=$2 WHERE id=$1',[version,activeModels.embedding]);
                const hits=await retrieve(tx,ws,[doc],'RF-240 price',null);
                assert.ok(hits.some(h=>h.chunkId===chunk&&h.versionId===version));
                const matches=await retrieveDiscovery(tx,ws,[doc],'material pricing',null);
                assert.ok(matches.some(h=>h.chunkId===chunk));
            });
            await forUser(users[1]!,async(tx,ws)=>assert.deepEqual(await retrieve(tx,ws,null,'RF-240 price',null),[]));
        });
        await t.test('actual chat returns cited rates and quantities from native text despite absent vectors',async()=>{
            const {ask}=await import('../../packages/rag/conversations.ts');
            const {semanticWarning}=await import('../../packages/documents/health.ts');
            const {activeModels}=await import('../../packages/providers/ai.ts');
            await forUser(users[0]!,async(tx,ws)=>{
                await lockWorkspace(tx,ws);
                await tx.query("UPDATE docground.documents SET status='partial' WHERE id=$1",[doc]);
                await tx.query("UPDATE docground.versions SET status='partial',embedding_model=$2,warnings=$3 WHERE id=$1",[version,activeModels.embedding,JSON.stringify([semanticWarning])]);
                await tx.query("UPDATE docground.chunks SET source=jsonb_build_object('method','pdf_text'),embedding=NULL WHERE id=$1",[chunk]);
            });
            const before=Number((await meter('cloudflare'))?.calls??0);
            try{
                const rate=await ask(users[0]!,conversation,'What is the current unit price of rf-240 ?',randomUUID());
                assert.equal(rate.answer.status,'answered');
                assert.equal(rate.answer.claims[0]?.text,'RF-240 costs 1,450 INR per sheet.');
                assert.equal(rate.answer.citations[0]?.chunkId,chunk);
                const cost=await ask(users[0]!,conversation,'What would 10 sheets of that product cost ?',randomUUID());
                assert.equal(cost.answer.status,'answered');
                assert.match(cost.answer.claims[0]!.text,/14,500 INR/);
                assert.equal(cost.answer.citations[0]?.versionId,version);
                assert.equal(Number((await meter('cloudflare'))?.calls??0),before);
                await assert.rejects(ask(users[1]!,conversation,'What is the current unit price of RF-240?',randomUUID()),expected('NOT_FOUND'));
            }finally{
                await forUser(users[0]!,async(tx)=>{
                    await tx.query("UPDATE docground.documents SET status='ready' WHERE id=$1",[doc]);
                    await tx.query("UPDATE docground.versions SET status='ready',warnings='[]' WHERE id=$1",[version]);
                });
            }
        });
        await t.test('all-documents chat locates a unique native part rate and keeps other vector spaces text-searchable',async()=>{
            const {ask,createConversation,deleteConversation}=await import('../../packages/rag/conversations.ts');
            const {retrieve,retrieveStructuredRateEvidence}=await import('../../packages/rag/retrieval.ts');
            const {retryIndex,getDocument}=await import('../../packages/documents/lifecycle.ts');
            const {semanticWarning}=await import('../../packages/documents/health.ts');
            const {activeModels}=await import('../../packages/providers/ai.ts');
            const partDoc=randomUUID(),partVersion=randomUUID(),partChunk=randomUUID();
            await forUser(users[0]!,async(tx,ws)=>{
                await lockWorkspace(tx,ws);
                await tx.query("INSERT INTO docground.documents(id,workspace_id,name,status) VALUES($1,$2,'Parts.pdf','partial')",[partDoc,ws]);
                await tx.query("INSERT INTO docground.versions(id,workspace_id,document_id,number,storage_key,checksum,byte_size,page_count,embedding_model,status,warnings) VALUES($1,$2,$3,1,$1::uuid::text,'synthetic',1,1,$4,'partial',$5)",[partVersion,ws,partDoc,activeModels.embedding,JSON.stringify([semanticWarning])]);
                await tx.query("UPDATE docground.documents SET active_version_id=$2 WHERE id=$1",[partDoc,partVersion]);
                // Library inventory represents accepted uploads, not just a
                // fabricated active version. Mirror the completed ingest job
                // that the actual storage-acceptance lifecycle creates.
                await tx.query("INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind,status) VALUES($1,$2,$3,'ingest','completed')",[ws,partDoc,partVersion]);
                await tx.query("INSERT INTO docground.chunks(id,workspace_id,version_id,ordinal,page_number,kind,content,source) VALUES($1,$2,$3,0,1,'table',$4,jsonb_build_object('method','pdf_text'))",[partChunk,ws,partVersion,'Part code: TX-840\nDescription: Motor relay\nUnit: Piece\nUnit rate (INR): 3,150']);
                await bumpRevision(tx,ws);
            });
            const all=await createConversation(users[0]!,null);
            const before=Number((await meter('cloudflare'))?.calls??0);
            try{
                const rate=await ask(users[0]!,all.id,'What is the unit rate of tx-840?',randomUUID());
                assert.equal(rate.answer.status,'answered');
                assert.match(rate.answer.claims[0]!.text,/3,150 INR per piece/);
                assert.equal(rate.answer.citations[0]?.chunkId,partChunk);
                const follow=await ask(users[0]!,all.id,'How much would 5 pieces of that product cost?',randomUUID());
                assert.equal(follow.answer.status,'answered');
                assert.match(follow.answer.claims[0]!.text,/15,750 INR/);
                assert.equal(Number((await meter('cloudflare'))?.calls??0),before);
                const groqBefore=Number((await meter('groq'))?.calls??0);
                for(const question of ['What are the documents we have?','Which files do we have?','Show me our documents']){
                    const inventory=await ask(users[0]!,all.id,question,randomUUID());
                    assert.equal(inventory.answer.status,'metadata');
                    assert.ok(inventory.answer.metadataSources?.some(s=>s.documentId===partDoc&&s.documentName==='Parts.pdf'));
                    // The earlier cache-only fixture was never accepted by
                    // storage; a list must not falsely claim it was uploaded.
                    assert.ok(!inventory.answer.metadataSources?.some(s=>s.documentId===doc));
                    assert.match(inventory.answer.claims[0]!.text,/1 uploaded document/);
                }
                for(const question of ['Do we have any motor relay documents?','Give me the relay documents']){
                    const found=await ask(users[0]!,all.id,question,randomUUID());
                    assert.equal(found.answer.status,'answered');
                    assert.equal(found.answer.contextRole,'discovery');
                    assert.equal(found.answer.claims.length,1);
                    assert.match(found.answer.claims[0]!.text,/Parts\.pdf/);
                    assert.equal(found.answer.citations[0]?.chunkId,partChunk);
                }
                assert.equal(Number((await meter('cloudflare'))?.calls??0),before);
                assert.equal(Number((await meter('groq'))?.calls??0),groqBefore);
                await forUser(users[1]!,async(tx,ws)=>assert.deepEqual(await retrieveStructuredRateEvidence(tx,ws,null,null,'TX-840'),[]));
                // Real database table group reads must be scope/current-version
                // fenced, including the second table read after model selection.
                const {readTableCatalog,readTableRows}=await import('../../packages/rag/retrieval.ts');
                const {tableAnswer}=await import('../../packages/rag/structured-tables.ts');
                const headers=['Station code','Depth (cm)','Samples'];
                const stationRows=Array.from({length:7},(_,i)=>({row:i+2,cells:['ST-'+(i+1),String(10+i),String(2+i)]}));
                await forUser(users[0]!,async(tx,ws)=>{
                    await lockWorkspace(tx,ws);
                    // The pre-existing rate fixture is intentionally not a
                    // parser-derived table group. Add a separate current table.
                    for(const [i,record] of stationRows.entries()){
                        const content='Table 1, row '+record.row+'\n'+headers.map((h,j)=>h+': '+record.cells[j]).join('\n');
                        await tx.query("INSERT INTO docground.chunks(workspace_id,version_id,ordinal,page_number,kind,content,source) VALUES($1,$2,$3,2,'table',$4,$5)",[ws,partVersion,10+i,content,JSON.stringify({method:'pdf_text',table:0,row:record.row,headers,cells:record.cells})]);
                    }
                    const catalog=await readTableCatalog(tx,ws,[partDoc]);
                    // The earlier synthetic rate row has no table identity;
                    // the catalog truthfully marks this document incomplete.
                    assert.equal(catalog.complete,false);
                    const table=catalog.tables.find(t=>t.pageNumber===2);
                    assert.ok(table);assert.equal(table.rowCount,7);
                    const read=await readTableRows(tx,ws,[partDoc],[table]);
                    assert.equal(read.length,7);assert.equal(tableAnswer([table],read,true)?.claims.length,7);
                    assert.deepEqual(await readTableRows(tx,ws,[doc],[table]),[]);
                    await tx.query('DELETE FROM docground.chunks WHERE version_id=$1 AND ordinal>=10',[partVersion]);
                });
                await forUser(users[1]!,async(tx,ws)=>assert.deepEqual((await readTableCatalog(tx,ws,null)).tables,[]));
                await forUser(users[0]!,async(tx,ws)=>{
                    await lockWorkspace(tx,ws);
                    await tx.query("UPDATE docground.versions SET embedding_model='old-space',status='ready',warnings='[]' WHERE id=$1",[partVersion]);
                    await tx.query("UPDATE docground.documents SET status='ready' WHERE id=$1",[partDoc]);
                    await tx.query('UPDATE docground.chunks SET embedding=$2::vector WHERE id=$1',[partChunk,'['+Array.from({length:activeModels.dimensions},(_,i)=>i===0?1:0).join(',')+']']);
                    await bumpRevision(tx,ws);
                    assert.ok((await retrieve(tx,ws,[partDoc],'TX-840 rate',null)).some(e=>e.chunkId===partChunk));
                });
                const old=await getDocument(users[0]!,partDoc);
                assert.equal(old.status,'partial');assert.equal(old.indexedChunks,0);assert.equal(old.canRetryIndex,true);
                await retryIndex(users[0]!,partDoc);
                await forUser(users[0]!,async(tx)=>{
                    const result=await tx.query('SELECT embedding_model,status FROM docground.versions WHERE id=$1',[partVersion]);
                    assert.equal(result.rows[0]?.embedding_model,activeModels.embedding);assert.equal(result.rows[0]?.status,'partial');
                    assert.equal((await tx.query('SELECT embedding IS NULL AS missing FROM docground.chunks WHERE id=$1',[partChunk])).rows[0]?.missing,true);
                    assert.equal((await tx.query("SELECT id FROM docground.jobs WHERE version_id=$1 AND status='queued'",[partVersion])).rowCount,1);
                });
            }finally{
                await deleteConversation(users[0]!,all.id);
                await forUser(users[0]!,async(tx)=>{
                    await tx.query('DELETE FROM docground.jobs WHERE document_id=$1',[partDoc]);
                    await tx.query('DELETE FROM docground.documents WHERE id=$1',[partDoc]);
                });
            }
        });
        await t.test('repair queues one current version, preserves original access and fills only missing embeddings',async()=>{
            const {retryIndex,getDocument,authorizedFile}=await import('../../packages/documents/lifecycle.ts');
            const {repairPartialIndex,claimJob}=await import('../../packages/documents/jobs.ts');
            const {activeModels}=await import('../../packages/providers/ai.ts');
            const {semanticWarning}=await import('../../packages/documents/health.ts');
            const repairDoc=randomUUID(),repairVersion=randomUUID(),repairChunk=randomUUID(),failedDoc=randomUUID(),failedVersion=randomUUID();
            await forUser(users[2]!,async(tx,ws)=>{
                await tx.query(`INSERT INTO docground.documents(id,workspace_id,name,status) VALUES($1,$2,'repair.pdf','partial'),($3,$2,'failed.pdf','failed')`,[repairDoc,ws,failedDoc]);
                await tx.query(`INSERT INTO docground.versions(id,workspace_id,document_id,number,storage_key,checksum,byte_size,page_count,embedding_model,status,warnings) VALUES($1,$2,$3,1,$1::uuid::text,'synthetic',1,1,$4,'partial',$5),($6,$2,$7,1,$6::uuid::text,'synthetic',1,1,$4,'failed','[]')`,[repairVersion,ws,repairDoc,activeModels.embedding,JSON.stringify([semanticWarning]),failedVersion,failedDoc]);
                await tx.query('UPDATE docground.documents SET active_version_id=$2 WHERE id=$1',[repairDoc,repairVersion]);
                await tx.query('UPDATE docground.documents SET pending_version_id=$2 WHERE id=$1',[failedDoc,failedVersion]);
                await tx.query(`INSERT INTO docground.jobs(workspace_id,document_id,version_id,kind,status) VALUES($1,$2,$3,'ingest','completed'),($1,$4,$5,'ingest','failed')`,[ws,repairDoc,repairVersion,failedDoc,failedVersion]);
                await tx.query(`INSERT INTO docground.chunks(id,workspace_id,version_id,ordinal,page_number,kind,content) VALUES($1,$2,$3,0,1,'text','Synthetic source text.')`,[repairChunk,ws,repairVersion]);
            });
            const before=await getDocument(users[2]!,repairDoc);assert.equal(before.canRetryIndex,true);assert.equal(before.readablePages,1);assert.equal(before.indexedChunks,0);
            assert.equal((await authorizedFile(users[2]!,failedDoc,failedVersion)).versionId,failedVersion);
            await assert.rejects(authorizedFile(users[2]!,failedDoc),expected('NOT_FOUND'));
            await assert.rejects(authorizedFile(users[1]!,failedDoc,failedVersion),expected('NOT_FOUND'));
            await assert.rejects(retryIndex(users[1]!,repairDoc),expected('STATE_CHANGED'));
            await Promise.all([retryIndex(users[2]!,repairDoc),retryIndex(users[2]!,repairDoc)]);
            const job=await claimJob();assert.ok(job&&job.version_id===repairVersion);
            let calls=0;await repairPartialIndex(job,new AbortController().signal,async(values)=>{calls++;return values.map(()=>Array.from({length:activeModels.dimensions},(_,i)=>i===0?1:0));});
            assert.equal(calls,1);const after=await getDocument(users[2]!,repairDoc);assert.equal(after.status,'ready');assert.equal(after.versionId,repairVersion);assert.equal(after.indexedChunks,1);assert.equal(after.canRetryIndex,false);assert.deepEqual(after.warnings,[]);
            await forUser(users[2]!,async(tx)=>{const r=await tx.query('SELECT id,content FROM docground.chunks WHERE version_id=$1',[repairVersion]);assert.deepEqual(r.rows,[{id:repairChunk,content:'Synthetic source text.'}]);});
            await assert.rejects(retryIndex(users[2]!,repairDoc),expected('STATE_CHANGED'));
        });
        await t.test('stale dependency, TTL and revision fences prevent reuse; source deletion cascades',async()=>{
            await forUser(users[0]!,async(tx,ws)=>{
                await lockWorkspace(tx,ws);
                await tx.query(`UPDATE docground.versions SET status='suspended' WHERE id=$1`,[version]);
                assert.equal(await readCachedAnswer(tx,ws,revision,keys),null);
                await tx.query(`UPDATE docground.versions SET status='ready' WHERE id=$1`,[version]);
                await tx.query(`UPDATE docground.answer_cache SET expires_at=now()-interval '1 second' WHERE workspace_id=$1`,[ws]);
                assert.equal(await readCachedAnswer(tx,ws,revision,keys),null);
                await writeCachedAnswer(tx,ws,revision,keys,message,answer,[version],true);
                await bumpRevision(tx,ws);
                assert.equal((await tx.query('SELECT cache_key FROM docground.answer_cache')).rowCount,0);
                assert.equal((await tx.query('SELECT cache_key FROM docground.query_embedding_cache')).rowCount,0);
                await writeQueryEmbedding(tx,ws,conversation,await lockWorkspace(tx,ws),vectorKey,'synthetic',[0,1],2);
                await tx.query('DELETE FROM docground.conversations WHERE id=$1',[conversation]);
                assert.equal((await tx.query('SELECT cache_key FROM docground.query_embedding_cache')).rowCount,0);
            });
        });
    }finally{
        // The integration test uses the local database owner, not the hosted runtime.
        await transaction(async tx=>{await tx.query('DELETE FROM docground.workspaces WHERE owner_id=ANY($1::text[])',[users]);}).catch(()=>{});
        await pool.end();
    }
});
