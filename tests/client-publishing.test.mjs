import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
test('client publication checks tenant, role and trial; shares only approved vendors; private budgets are denied',async()=>{
 const db=new PGlite();
 const user='10000000-0000-0000-0000-000000000001', org='20000000-0000-0000-0000-000000000002', req='30000000-0000-0000-0000-000000000003';
 try {
 await db.exec(`create role anon;create role authenticated;create schema auth;create schema private;
 create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.user',true),'')::uuid$$;
 create function private.is_admin() returns boolean language sql as $$select current_setting('test.client',true)='admin'$$;
 create function private.is_client_user() returns boolean language sql as $$select current_setting('test.client',true)='yes'$$;
 create table public.organizations(id uuid primary key,type text,status text);
 create table public.profiles(id uuid primary key,role text,status text,org_id uuid);
 create table public.account_subscriptions(account_id text primary key,subscription_status text,plan_id text,trial_ends_at timestamptz,current_period_ends_at timestamptz);
 create table public.requirements(id uuid primary key,client_org_id uuid,status text,opened_at timestamptz,closed_at timestamptz,is_public boolean,submission_sla_hours integer);
 create table public.requirement_vendor_shares(requirement_id uuid,vendor_org_id uuid,shared_by uuid,shared_at timestamptz,due_at timestamptz,unique(requirement_id,vendor_org_id));
 create table public.requirement_financials(requirement_id uuid,actual_client_budget numeric);
 alter table public.requirement_financials enable row level security;
 create policy legacy_all on public.requirement_financials for all to authenticated using(true) with check(true);
 grant usage on schema private,auth to authenticated;
 grant select,insert,update on public.requirement_financials to authenticated;`);
 await db.exec(await readFile(new URL('../supabase/49_client_publish_and_private_budget.sql',import.meta.url),'utf8'));
 await db.query(`insert into public.organizations values($1,'client','approved'),('40000000-0000-0000-0000-000000000004','vendor','approved'),('50000000-0000-0000-0000-000000000005','vendor','pending_review')`,[org]);
 await db.query(`insert into public.profiles values($1,'client_manager','active',$2)`,[user,org]);
 await db.query(`insert into public.account_subscriptions values($1,'trialing','free_trial',now()+interval '11 days',null)`,[org]);
 await db.query(`insert into public.requirements values($1,$2,'draft',null,null,false,48)`,[req,org]);
 await db.query(`insert into public.requirement_financials values($1,16)`,[req]);
 await assert.rejects(db.query('select public.publish_client_requirement($1)',[req]),/active client manager/);
 await db.query(`select set_config('test.user',$1,false)`,[user]);
 await db.exec(`update public.profiles set role='client_member'`);
 await assert.rejects(db.query('select public.publish_client_requirement($1)',[req]),/active client manager/);
 await db.exec(`update public.profiles set role='client_manager'; update public.account_subscriptions set trial_ends_at=now()-interval '1 day'`);
 await assert.rejects(db.query('select public.publish_client_requirement($1)',[req]),/active subscription/);
 await db.exec(`update public.account_subscriptions set trial_ends_at=now()+interval '11 days'`);
 await db.query('update public.requirements set client_org_id=$1',[user]);
 await assert.rejects(db.query('select public.publish_client_requirement($1)',[req]),/access denied/);
 await db.query('update public.requirements set client_org_id=$1',[org]);
 await db.query('select public.publish_client_requirement($1)',[req]);
 assert.equal((await db.query('select status from public.requirements')).rows[0].status,'open');
 const shares=(await db.query('select * from public.requirement_vendor_shares')).rows;
 assert.equal(shares.length,1);
 await db.query('select public.publish_client_requirement($1)',[req]);
 assert.deepEqual((await db.query('select * from public.requirement_vendor_shares')).rows,shares);
 await db.exec(`select set_config('test.client','yes',false);set role authenticated;`);
 assert.equal((await db.query('select * from public.requirement_financials')).rows.length,0);
 await assert.rejects(db.query('insert into public.requirement_financials values($1,99)',[req]),/row-level security/);
 for (const role of ['vendor','recruiter']) {
   await db.query("select set_config('test.client',$1,false)",[role]);
   assert.equal((await db.query('select * from public.requirement_financials')).rows.length,0);
 }
 await db.exec("select set_config('test.client','admin',false)");
 assert.equal((await db.query('select * from public.requirement_financials')).rows.length,1);
 await db.exec('reset role');
 assert.equal((await db.query('select actual_client_budget from public.requirement_financials')).rows[0].actual_client_budget,'16');
 } finally {await db.close();}
});
