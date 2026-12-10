// Offline test only. Run with @electric-sql/pglite 0.3.15 installed separately. No connection string.
const {PGlite}=require('@electric-sql/pglite');
const assert=require('node:assert/strict');
const fs=require('fs');
(async()=>{
 const db=new PGlite();
 await db.exec(`create role anon;create role authenticated;create role service_role;
 create table profiles(id uuid primary key,role text,status text,access_expires_at timestamptz);
 create table flow_broker_connections(id uuid primary key,user_id uuid,status text,broker text,environment text);
 create table flow_broker_accounts(user_id uuid,connection_id uuid,environment text,account_id text,acc_num text,autotrade_enabled boolean,manage_trades boolean,kill_switch_at timestamptz,permissions jsonb);
 create table gold_live_links(user_id uuid,account_id text);`);
 await db.exec(fs.readFileSync(__dirname+'/gold-execution-ledger.sql','utf8'));
 const uid='11111111-1111-1111-1111-111111111111', cid='22222222-2222-2222-2222-222222222222',other='33333333-3333-3333-3333-333333333333';
 const a={memberId:uid,connectionId:cid,accountId:"111",accNum:"1",env:"live"};
 await db.exec(`insert into profiles values ('${uid}','member','active',null);insert into flow_broker_connections values ('${cid}','${uid}','connected','tradelocker','live');
 insert into flow_broker_accounts values ('${uid}','${cid}','live','111','1',true,true,null,'{}');insert into gold_live_links values ('${uid}','111');
 insert into gold_review.approvals(owner_id,environment,account_id,connection_id,acc_num,version,risk_pct,trade_usd,daily_usd,approved,isolated,valid_until)
 values ('${uid}','live','111','${cid}','1','test',.25,30,50,true,true,clock_timestamp()+interval '1 hour');`);
 const run=async(sql,params)=> (await db.query("select "+sql+" as val",params)).rows[0].val;
 const approve=(x,y)=>run('gold_review_consent($1,1,$2)',[x,y]);
 await db.exec('set role service_role');
 assert.equal(await approve(other,'confirm_real_money'),false);
 assert.equal(await approve(uid,'confirm_demo'),false);
 assert.equal(await approve(uid,'confirm_real_money'),true);
 await db.exec('reset role');
 const t=Date.now(),s={mode:'execution',symbol:'XAUUSD',version:'test',id:'x',signalAt:t,expiresAt:t+30000,entry:3000,sl:2995,tp:3010,side:'buy'};
 await db.query("insert into gold_review.verdicts values(1,$1,$2,$2,2999.9,'700',100,8,.1,.4,1,true,true,true,true)",[s,t]);
 await db.exec('set role service_role');
 const perm=()=>run('gold_review_permission($1,$2,$3)',[uid,a,s]); const p=await perm();
 assert.ok(p);
 const i={account:a,signal:s,key:'gold:live:111:'+Math.floor(t/300000),snapshot:{equity:10000,asOf:t,units:100},notAfterMs:t+2000,maxLossUsd:25,worstEntry:3000.1,revision:1,instrumentId:'700',qty:.04};
 const claim=(x=i)=>run('gold_review_claim($1,$2,$3)',[uid,x,p]);
 assert.equal(await claim({...i,qty:1}),false);
 assert.deepEqual(await Promise.all([claim(),claim()]),[true,false]);
 const result=status=>run('gold_review_record($1,$2)',[uid,{key:i.key,status}]);
 assert.equal(await result('settled'),false);assert.equal(await result('unknown'),true);assert.equal(await result('protected'),false);
 assert.equal(await perm(),null);assert.equal(await claim(),false);
 assert.equal(await approve(uid,'revoke'),true);
 await db.exec('set role authenticated');
 await assert.rejects(()=>perm(),/permission denied/);
 console.log('postgres checks passed');
 await db.close()
})().catch(e=>{console.error(e.message,e.detail,e.where,e.position,e.stack?.slice(0,700));process.exitCode=1})
