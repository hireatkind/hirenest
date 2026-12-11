import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
test('bulk import defers only matching, retains validation and restores trigger behaviour', async()=>{
 const db=new PGlite();
 try {
 await db.exec(`create role anon; create role authenticated;
 create schema auth; create schema private;
 create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.user',true),'')::uuid$$;
 create table public.candidates(id uuid primary key, full_name text, parsed_data jsonb default '{"preserved":true}');
 create table public.candidate_contacts(candidate_id uuid primary key);
 create table public.requirements(id uuid primary key,status text,created_at timestamptz);
 create table public.candidate_matches(candidate_id uuid,requirement_id uuid);
 create table public.match_calls(candidate_id uuid);
 create function private.recompute_for_candidate(p uuid) returns void language sql as $$insert into public.match_calls values(p)$$;
 create function private.can_manage_candidate(p uuid) returns boolean language sql as $$select p=auth.uid()$$;
 create function private.upsert_match(r uuid,c uuid) returns void language sql as $$insert into public.candidate_matches values(c,r)$$;
 create function private.trg_candidate_matches() returns trigger language plpgsql as $$begin perform private.recompute_for_candidate(new.id);return null;end$$;
 create trigger candidate_matches after insert on public.candidates for each row execute function private.trg_candidate_matches();
 create function public.create_candidate_with_employment(c jsonb,e jsonb) returns jsonb language plpgsql as $$begin
 if c->>'name'='invalid' then raise exception 'Validation failed';end if;
 insert into public.candidates(id,full_name) values((c->>'id')::uuid,c->>'name');
 insert into public.candidate_contacts(candidate_id) values((c->>'id')::uuid);
 return jsonb_build_object('status','created','candidate_id',c->>'id');end$$;`);
 await db.exec(`create function public.trg_fn_recompute_matches_on_candidate() returns trigger language plpgsql as $$begin perform private.recompute_for_candidate(new.id);return null;end$$;
 create trigger trg_recompute_matches_on_candidate after insert or update of full_name, parsed_data on public.candidates for each row execute function public.trg_fn_recompute_matches_on_candidate();`);
 await db.exec(await readFile(new URL('../supabase/47_bulk_import_timeout_repair.sql',import.meta.url),'utf8'));
 const repair=await readFile(new URL('../supabase/48_bulk_import_secondary_trigger_guard.sql',import.meta.url),'utf8');
 await db.exec(repair);
 await db.exec(repair); // Re-running the repair is safe.
 await db.exec(await readFile(new URL('../supabase/55_fte_candidate_relevant_experience.sql',import.meta.url),'utf8'));


 const id='10000000-0000-0000-0000-000000000001';
 await assert.rejects(db.query(`select public.create_candidate_for_bulk($1,'{}')`,[JSON.stringify({id,name:'Candidate'})]),/Sign in/);
 await db.query(`select set_config('test.user',$1,false)`,[id]);
 await db.query(`select public.create_candidate_for_bulk($1,'{}')`,[JSON.stringify({id,name:'Candidate'})]);
 assert.equal((await db.query('select count(*)::int as n from public.candidates')).rows[0].n,1);
 assert.equal((await db.query('select count(*)::int as n from public.match_calls')).rows[0].n,0);
 await db.exec(`insert into public.candidates(id,full_name) values('20000000-0000-0000-0000-000000000002','Normal');`);
 assert.equal((await db.query('select count(*)::int as n from public.match_calls')).rows[0].n,2);
 await assert.rejects(db.query(`select public.create_candidate_for_bulk($1,'{}')`,[JSON.stringify({id,name:'invalid'})]),/Validation failed/);
 const rid='30000000-0000-0000-0000-000000000003';
 await db.query(`insert into public.requirements values($1,'open',now())`,[rid]);
 assert.equal((await db.query('select public.recompute_next_candidate_match_for_import($1) as done',[id])).rows[0].done,true);
 assert.equal((await db.query('select public.recompute_next_candidate_match_for_import($1) as done',[id])).rows[0].done,false);
 await assert.rejects(db.query('select public.recompute_next_candidate_match_for_import($1)',[rid]),/access denied/);

 const fteId='40000000-0000-0000-0000-000000000004';
 const candidate={id:fteId,name:'FTE candidate',p_total_experience_years:4,preferred_location:' Pune ',notice_period_days:0};
 const createFte=years=>db.query("select public.create_candidate_with_intake_details($1,'{\"employment_type\":\"FTE\"}',$2)",[JSON.stringify(candidate),years]);
 await assert.rejects(createFte(5),/Relevant experience must be between/);
 candidate.notice_period_days=3.5;
 await assert.rejects(createFte(0),/whole number/);
 candidate.notice_period_days=0;
 await createFte(0);
 const { rows }=await db.query('select parsed_data from public.candidates where id=$1',[fteId]);
 assert.deepEqual(rows[0].parsed_data,{preserved:true,relevant_experience_years:0,preferred_location:"Pune",notice_period_days:0});
 assert.equal((await db.query('select count(*)::int as n from public.match_calls where candidate_id=$1',[fteId])).rows[0].n,0);
 const c2hId='50000000-0000-0000-0000-000000000005';
 const addressed={id:c2hId,name:'Contract to hire candidate',address:' 123 Test Street '};
 await assert.rejects(db.query("select public.create_candidate_with_intake_details($1,$2,null)",[addressed,{employment_type:'C2C'}]),/Choose FTE or C2H/);
 await db.query("select public.create_candidate_with_intake_details($1,$2,null)",[addressed,{employment_type:'C2H'}]);
 const addressResult=await db.query('select address from public.candidate_contacts where candidate_id=$1',[c2hId]);
 assert.equal(addressResult.rows[0].address,'123 Test Street');
  } finally {await db.close();}
});
