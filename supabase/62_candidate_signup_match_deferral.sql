-- Keep candidate signup independent of the number of open requirements.
begin;

create or replace function private.trg_candidate_matches()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if current_setting('hirenest.defer_candidate_matches', true) is distinct from 'on' then
    perform private.recompute_for_candidate(new.id);
  end if;
  return null;
end;
$$;
revoke all on function private.trg_candidate_matches() from public, anon, authenticated;

do $guard$
declare trigger_definition text;
begin
  select pg_get_triggerdef(t.oid, false) into trigger_definition
  from pg_trigger t
  where t.tgrelid = 'public.candidates'::regclass
    and t.tgname = 'trg_recompute_matches_on_candidate' and not t.tgisinternal;
  if trigger_definition is null then
    raise notice 'Secondary matching trigger is absent; nothing to change.';
    return;
  end if;
  if position('hirenest.defer_candidate_matches' in trigger_definition) > 0 then
    raise notice 'Secondary matching trigger already guarded.';
    return;
  end if;
  if position(' WHEN ' in trigger_definition) > 0 then
    raise exception 'Secondary trigger already has a condition. Review its definition before combining conditions.';
  end if;
  if position('FOR EACH ROW EXECUTE' in trigger_definition) = 0 then
    raise exception 'Unexpected secondary trigger definition; no changes made.';
  end if;
  execute 'drop trigger trg_recompute_matches_on_candidate on public.candidates';
  execute replace(trigger_definition, 'FOR EACH ROW EXECUTE',
    'FOR EACH ROW WHEN (current_setting(''hirenest.defer_candidate_matches'', true) IS DISTINCT FROM ''on'') EXECUTE');
end;
$guard$;

create or replace function private.handle_new_user()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 m jsonb:=new.raw_user_meta_data;
 intent text:=coalesce(m->>'signup_intent','candidate');
 d jsonb:=coalesce(m->'onboarding','{}'::jsonb);
 c uuid;
 previous_match_mode text;
begin
 if intent not in ('candidate','client','vendor') then intent:='candidate'; end if;
 if m->>'onboarding_version'='1' then
  if pg_column_size(d)>8192 then raise exception 'Onboarding details are too large';end if;
  if char_length(btrim(coalesce(m->>'full_name','')))<2 or char_length(regexp_replace(coalesce(d->>'phone',''),'\D','','g'))<7 then
   raise exception 'Name and valid mobile number are required';
  end if;
  if intent='candidate' then
   if coalesce(d->>'location','')='' or coalesce(d->>'employment_type','') not in ('FTE','C2C','C2H') then
    raise exception 'Location and employment type are required';
   end if;
  elsif coalesce(m->>'company_name','')='' or coalesce(d->>'designation','')='' or coalesce(d->>'department','')=''
    or coalesce(d->>'company_location','')='' or coalesce(d->>'industry','')='' then
   raise exception 'Company, designation, department, location and industry are required';
  end if;
 end if;
 insert into public.profiles(id,email,full_name,phone,designation,department,business_role,role,status,requested_role,requested_company)
 values(new.id,new.email,coalesce(m->>'full_name',''),nullif(d->>'phone',''),nullif(d->>'designation',''),
 nullif(d->>'department',''),nullif(d->>'business_role',''),
 case when intent='candidate' then 'candidate'::public.app_role else 'pending'::public.app_role end,
 case when intent='candidate' then 'active'::public.user_status else 'pending_approval'::public.user_status end,
 intent,left(m->>'company_name',200));
 insert into public.registration_details(user_id,details,verification_status)
 values(new.id,d,case when intent='candidate' then 'not_required' else 'pending' end);
 -- Invitations and legacy registrations retain their existing completion flow.
 if intent='candidate' and m->>'onboarding_version'='1' then
  if not exists(select 1 from public.candidate_contacts where email_normalized=lower(btrim(new.email))
    or (char_length(regexp_replace(coalesce(d->>'phone',''),'\D','','g'))>=10
      and phone_normalized=right(regexp_replace(d->>'phone','\D','','g'),10))) then
   -- A new applicant has no skills or experience to index yet. Keep signup
   -- independent of the number of open requirements.
   previous_match_mode := current_setting('hirenest.defer_candidate_matches', true);
   perform set_config('hirenest.defer_candidate_matches', 'on', true);
   insert into public.candidates(user_id,full_name,current_title,location,original_source,created_by)
   values(new.id,m->>'full_name',nullif(d->>'designation',''),d->>'location','direct',new.id) returning id into c;
   perform set_config('hirenest.defer_candidate_matches', coalesce(previous_match_mode, 'off'), true);
   insert into public.candidate_contacts(candidate_id,email,phone) values(c,new.email,d->>'phone');
   perform private.save_candidate_employment(c,d);
   update public.registration_details set details='{}' where user_id=new.id;
  end if;
  -- An existing candidate is never claimed merely by submitting matching contact data.
 end if;
 update auth.users set raw_user_meta_data=raw_user_meta_data-'onboarding' where id=new.id and raw_user_meta_data?'onboarding';
 return new;
end $$;

create or replace function public.apply_to_requirement(p_requirement_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_cand uuid := private.my_candidate_id();
  r public.requirements;
  v_id uuid;
begin
  if v_cand is null then
    raise exception 'Create your candidate profile before applying';
  end if;
  select * into r from public.requirements where id = p_requirement_id;
  if r.id is null or r.status <> 'open' or not r.is_public then
    raise exception 'This requirement is not open for direct applications';
  end if;
  insert into public.submissions (requirement_id, candidate_id, source, vendor_org_id, submitted_by, stage, validation_state)
  values (p_requirement_id, v_cand, 'direct', null, auth.uid(), 'recruiter_review', 'pending_assessment')
  on conflict (requirement_id, candidate_id) do nothing
  returning id into v_id;
  if v_id is null then
    return jsonb_build_object('status', 'duplicate', 'reason', 'You are already in the pipeline for this requirement');
  end if;

  -- A new direct signup only needs a match row for the role being applied to.
  if not exists (
    select 1 from public.candidate_matches where requirement_id = r.id and candidate_id = v_cand
  ) then
    perform private.upsert_match(r.id, v_cand);
  end if;

  insert into public.submission_stage_history (submission_id, from_stage, to_stage, actor_id, actor_role, reason)
  values (v_id, null, 'recruiter_review', auth.uid(), 'candidate', 'Direct application - routed to Admin review');

  insert into public.submission_assessments (submission_id) values (v_id);

  perform private.emit_event('DIRECT_APPLICATION_CREATED', 'submission', v_id, '{}'::jsonb,
                             'DIRECT_APPLICATION_CREATED:' || v_id);
  perform private.notify_org(private.internal_org(), 'submission', 'New direct application',
                             r.title, '/admin/submissions/' || v_id);
  return jsonb_build_object('status', 'created', 'submission_id', v_id);
end;
$$;

commit;
