import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
test('vendor sector/model gates, requests and internal approvals cannot be bypassed',async()=>{
 const db=new PGlite();
 const org='10000000-0000-0000-0000-000000000001', user='20000000-0000-0000-0000-000000000002';
 const ids=Array.from({length:8},(_,i)=>`30000000-0000-0000-0000-${String(i+1).padStart(12,'0')}`);
 try{
 await db.exec(`create role anon;create role authenticated;create role supabase_auth_admin;create schema auth;create schema private;
 create table auth.users(id uuid primary key default gen_random_uuid(),raw_user_meta_data jsonb default '{}');
 create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.user',true),'')::uuid$$;
 create function private.my_org() returns uuid language sql as $$select nullif(current_setting('test.org',true),'')::uuid$$;
 create function private.is_vendor_user() returns boolean language sql as $$select current_setting('test.role',true)='vendor'$$;
 create function private.is_internal() returns boolean language sql as $$select current_setting('test.role',true)='internal'$$;
 create function private.can_view_requirement(p_req uuid) returns boolean language sql stable security definer as $$select true$$;
 create function private.internal_org() returns uuid language sql as $$select '90000000-0000-0000-0000-000000000009'::uuid$$;
 create function private.emit_event(text,text,uuid,jsonb) returns void language sql as $$select$$;
 create function private.notify_org(uuid,text,text,text,text) returns void language sql as $$select$$;
 create table public.organizations(id uuid primary key,name text,type text,status text,staffing_capabilities text[],engagement_models text[]);
 create table public.profiles(id uuid primary key,org_id uuid,role text,status text);
 create table public.notifications(user_id uuid,kind text,title text,body text,link text);
 create table public.requirements(id uuid primary key,title text,currency text,employment_type text);
 create table public.requirement_vendor_shares(requirement_id uuid,vendor_org_id uuid);
 create table public.candidate_matches(requirement_id uuid);
 create table public.submissions(requirement_id uuid);
 alter table public.requirements enable row level security;
 alter table public.requirement_vendor_shares enable row level security;
 alter table public.candidate_matches enable row level security;
 create policy requirements_base on public.requirements for select to authenticated using(private.is_internal() or exists(select 1 from public.requirement_vendor_shares s where s.requirement_id=id and s.vendor_org_id=private.my_org()));
 create policy shares_base on public.requirement_vendor_shares for select to authenticated using(private.is_internal() or vendor_org_id=private.my_org());
 create policy matches_base on public.candidate_matches for select to authenticated using(true);
 grant usage on schema private,auth to authenticated;
 grant select,update,insert on all tables in schema public to authenticated;`);
 await db.query('insert into auth.users(id) values($1)',[user]);
 await db.query("insert into public.profiles values($1,$2,'vendor_admin','active')",[user,org]);
 await db.query("insert into public.organizations values($1,'Agency','vendor','approved',array['IT'],array['C2C'])",[org]);
 for(let i=0;i<ids.length;i++){
  const sector=i<3?'it':i<6?'non_it':i===6?'it':null;
  const model=['full_time','contract','contract_to_hire','full_time','contract','contract_to_hire','part_time','full_time'][i];
  await db.query('insert into public.requirements values($1,$2,$3,$4)',[ids[i],`Role ${i}`,sector?`INR|cat=${sector}`:'INR',model]);
  await db.query('insert into public.requirement_vendor_shares values($1,$2)',[ids[i],org]);
  await db.query('insert into public.candidate_matches values($1)',[ids[i]]);
 }
 const migration=await readFile(new URL('../supabase/51_vendor_requirement_capabilities.sql',import.meta.url),'utf8');
 await db.exec(migration);await db.exec(migration);
 assert.equal((await db.query('select count(*)::int n from public.notifications')).rows[0].n,1);
 await assert.rejects(db.query("insert into auth.users(raw_user_meta_data) values($1)",[JSON.stringify({signup_intent:'vendor',onboarding:{staffing_capabilities:[],engagement_models:['FTE']}})]),/Select at least one/);
 await db.query("select set_config('test.user',$1,false),set_config('test.org',$2,false),set_config('test.role','vendor',false)",[user,org]);
 await db.exec('set role authenticated');
 const visible=async()=> (await db.query('select id from public.requirements order by id')).rows.map(r=>r.id);
 assert.deepEqual(await visible(),[ids[1]]);
 assert.equal((await db.query('select private.can_view_requirement($1) ok',[ids[4]])).rows[0].ok,false);
 await assert.rejects(db.query('insert into public.submissions values($1)',[ids[4]]),/approved sectors/);
 await db.query("update public.organizations set staffing_capabilities=array['IT','Non-IT'] where id=$1",[org]);
 assert.deepEqual(await visible(),[ids[1]],'profile edits must not self-approve new capability access');
 await db.exec("select set_config('test.role','internal',false)");
 const profileRequest=(await db.query("select id from public.vendor_capability_requests where status='pending'")).rows[0].id;
 await db.query('select public.reject_vendor_capability_request($1,$2)',[profileRequest,'Use the complete preference request']);
 await db.exec("select set_config('test.role','vendor',false)");
 await db.query("select public.request_vendor_capabilities(array['IT','Non-IT'],array['FTE','C2C','C2H'],'Need more requirements')");
 assert.deepEqual(await visible(),[ids[1]],'pending request grants no access');
 await assert.rejects(db.query("select public.internal_update_vendor_capabilities($1,array['IT','Non-IT'],array['FTE'],'Self approval')",[org]),/Internal staff/);
 for(const [sectors,models,expected] of [
  [['IT'],['FTE'],[ids[0]]],[['Non-IT'],['FTE'],[ids[3]]],
  [['IT'],['C2C','C2H'],[ids[1],ids[2]]],
  [['IT','Non-IT'],['FTE','C2C','C2H'],ids.slice(0,6)]
 ]){
  await db.exec("select set_config('test.role','internal',false)");
  await db.query('select public.internal_update_vendor_capabilities($1,$2,$3,$4)',[org,sectors,models,'Reviewed request']);
  await db.exec("select set_config('test.role','vendor',false)");
  assert.deepEqual(await visible(),expected);
  assert.equal((await db.query('select * from public.candidate_matches')).rows.length,expected.length);
 }
 assert.equal((await db.query("select status from public.vendor_capability_requests where status='approved'")).rows[0].status,'approved');
 await db.query("select public.request_vendor_capabilities(array['IT'],array['FTE'],'Please narrow my agency preferences')");
 await db.exec("select set_config('test.role','internal',false)");
 const pending=(await db.query("select id from public.vendor_capability_requests where status='pending'")).rows[0].id;
 await db.query('select public.reject_vendor_capability_request($1,$2)',[pending,'Please confirm the requested scope']);
 await db.exec("select set_config('test.role','vendor',false)");
 assert.equal((await db.query("select status from public.vendor_capability_requests where id=$1",[pending])).rows[0].status,'rejected');
 assert.deepEqual(await visible(),ids.slice(0,6));
 await db.exec('reset role');
 await db.query('delete from public.requirement_vendor_shares where requirement_id=$1',[ids[0]]);
 await db.exec('set role authenticated');assert.equal((await visible()).includes(ids[0]),false,'capabilities never override sharing');
 }finally{await db.close();}
});
