begin;

alter table public.candidate_employment
  add column if not exists expected_ctc_reason text;

-- SQL Editor installs may have assigned a different name to the old check.
do $$
declare
  constraint_name text;
begin
  for constraint_name in
    select conname
    from pg_constraint
    where conrelid = 'public.candidate_employment'::regclass
      and contype = 'c'
      and regexp_replace(pg_get_expr(conbin, conrelid), '[[:space:]()]', '', 'g') in (
        'notice_period=''serving''::textORlast_working_dayISNULL',
        'last_working_dayISNULLORnotice_period=''serving''::text',
        'notice_periodISNOTDISTINCTFROM''serving''::textORlast_working_dayISNULL',
        'last_working_dayISNULLORnotice_periodISNOTDISTINCTFROM''serving''::text'
      )
  loop
    execute format('alter table public.candidate_employment drop constraint %I', constraint_name);
  end loop;
end $$;

-- Existing compensation can be retained. New or changed exceptions require a reason.
create or replace function private.validate_expected_ctc_reason()
returns trigger language plpgsql set search_path='' as $$
begin
  if tg_op = 'UPDATE' then
    if row(new.employment_type, new.current_ctc, new.expected_ctc, new.currency, new.expected_ctc_reason)
        is not distinct from row(old.employment_type, old.current_ctc, old.expected_ctc, old.currency, old.expected_ctc_reason) then
      return new;
    end if;
  end if;

  if new.employment_type = 'FTE' and new.current_ctc > 0
    and new.expected_ctc > round(new.current_ctc * 1.45, 2)
    and coalesce(new.expected_ctc_reason, '') !~ '[^[:space:]]' then
    raise exception 'Explain why the expected CTC exceeds a 45%% increase.' using errcode='22023';
  end if;
  return new;
end $$;

revoke all on function private.validate_expected_ctc_reason() from public, anon, authenticated;
drop trigger if exists employment_validate_expected_ctc_reason on public.candidate_employment;
create trigger employment_validate_expected_ctc_reason
  after insert or update on public.candidate_employment
  for each row execute function private.validate_expected_ctc_reason();

create or replace function private.save_candidate_employment(p_candidate uuid, p_details jsonb)
returns void language plpgsql security definer set search_path='' as $$
begin
  insert into public.candidate_employment as employment (
    candidate_id, current_company, employment_type, current_ctc, expected_ctc, expected_ctc_reason,
    notice_period, last_working_day, expected_joining_date, joining_availability,
    current_rate, expected_rate, currency, rate_period
  ) values (
    p_candidate, nullif(p_details->>'current_company',''), nullif(p_details->>'employment_type',''),
    nullif(p_details->>'current_ctc','')::numeric, nullif(p_details->>'expected_ctc','')::numeric,
    nullif(btrim(p_details->>'expected_ctc_reason'),''),
    nullif(p_details->>'notice_period',''), nullif(p_details->>'last_working_day','')::date,
    nullif(p_details->>'expected_joining_date','')::date, nullif(p_details->>'joining_availability',''),
    nullif(p_details->>'current_rate','')::numeric, nullif(p_details->>'expected_rate','')::numeric,
    coalesce(nullif(p_details->>'currency',''),'INR'), nullif(p_details->>'rate_period','')
  )
  on conflict(candidate_id) do update set
    current_company=excluded.current_company,
    employment_type=excluded.employment_type,
    current_ctc=excluded.current_ctc,
    expected_ctc=excluded.expected_ctc,
    expected_ctc_reason=case
      when p_details ? 'expected_ctc_reason' then excluded.expected_ctc_reason
      when (employment.employment_type, employment.current_ctc, employment.expected_ctc, employment.currency)
        is not distinct from (excluded.employment_type, excluded.current_ctc, excluded.expected_ctc, excluded.currency)
        then employment.expected_ctc_reason
      else null
    end,
    notice_period=excluded.notice_period,
    last_working_day=excluded.last_working_day,
    expected_joining_date=case when p_details ? 'expected_joining_date'
      then excluded.expected_joining_date else employment.expected_joining_date end,
    joining_availability=excluded.joining_availability,
    current_rate=excluded.current_rate,
    expected_rate=excluded.expected_rate,
    currency=excluded.currency,
    rate_period=excluded.rate_period;
end $$;

create or replace function public.admin_link_candidate_account(p_candidate_id uuid,p_user_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare p public.profiles; c public.candidates; d jsonb; existing jsonb;
begin
 if not private.is_admin() then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 select * into p from public.profiles where id=p_user_id for update;
 if p.id is null or p.role<>'candidate' then raise exception 'User must have the candidate role';end if;
 select details into d from public.registration_details where user_id=p_user_id for update;
 select * into c from public.candidates where id=p_candidate_id for update;
 if c.id is null or (c.user_id is not null and c.user_id<>p_user_id) then raise exception 'Candidate not found or already linked';end if;
 if exists(select 1 from public.candidates where user_id=p_user_id and id<>p_candidate_id) then raise exception 'User already has another candidate profile';end if;
 -- Capture verified profile values before identity-sync triggers run.
 update public.candidates set user_id=p_user_id,full_name=p.full_name,
 current_title=coalesce(nullif(d->>'designation',''),p.designation,current_title),
 location=coalesce(nullif(d->>'location',''),location) where id=c.id;
 insert into public.candidate_contacts(candidate_id,email,phone) values(c.id,p.email,p.phone)
 on conflict(candidate_id) do update set email=excluded.email,phone=excluded.phone;
 if nullif(d->>'employment_type','') is not null then
  select to_jsonb(e) into existing from public.candidate_employment e where candidate_id=c.id;
  d:=coalesce(existing,'{}') || jsonb_strip_nulls(d);
  if d->>'employment_type'='FTE' then d:=d || jsonb_build_object('current_rate',null,'expected_rate',null,'rate_period',null);
  else d:=d || jsonb_build_object('current_ctc',null,'expected_ctc',null,'expected_ctc_reason',null,'notice_period',null);end if;
  perform private.save_candidate_employment(c.id,d);
 end if;
 update public.registration_details set details='{}' where user_id=p_user_id;
 perform private.emit_event('CANDIDATE_ACCOUNT_LINKED','candidate',c.id,jsonb_build_object('user_id',p_user_id));
end $$;

create or replace function public.complete_my_onboarding(p_details jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare p public.profiles; o public.organizations; c uuid; kind text; company_edit boolean; d jsonb:=p_details;
begin
 select * into p from public.profiles where id=auth.uid() for update;
 if p.id is null or p.status<>'active' then raise exception 'Active account required';end if;
 if char_length(btrim(coalesce(d->>'full_name','')))<2 or char_length(regexp_replace(coalesce(d->>'phone',''),'\D','','g'))<7 then raise exception 'Name and valid mobile number are required';end if;
 select * into o from public.organizations where id=p.org_id for update;
 kind:=case when p.role='candidate' then 'candidate' when o.type in ('vendor','client') then o.type::text else 'member' end;
 company_edit:=p.org_id is not null and o.type in ('vendor','client') and (o.primary_contact_user_id=p.id or p.role in ('vendor_admin','client_manager'));
 if kind in ('candidate','vendor','client') and nullif(btrim(d->>'designation'),'') is null then raise exception 'Designation is required';end if;
 if kind in ('vendor','client') and nullif(btrim(d->>'department'),'') is null then raise exception 'Department is required';end if;
 update public.profiles set full_name=btrim(d->>'full_name'),phone=btrim(d->>'phone'),
 designation=case when kind='member' then designation else nullif(btrim(d->>'designation'),'') end,
 department=case when kind='member' then department else nullif(btrim(d->>'department'),'') end,
 business_role=case when kind='member' then business_role else nullif(btrim(d->>'business_role'),'') end where id=p.id;
 if kind='candidate' then
  select id into c from public.candidates where user_id=p.id for update;
  if c is null then raise exception 'Ask Admin to link your existing candidate record before completing onboarding';end if;
  if not coalesce(private.can_access_candidate_employment(c,'edit'),false) then raise exception 'Candidate edit denied';end if;
  if nullif(btrim(d->>'location'),'') is null then raise exception 'Current location is required';end if;
  if d->>'employment_type'='FTE' then
   d:=d || jsonb_build_object('current_rate',null,'expected_rate',null,'rate_period',null);
   if d->>'notice_period'='serving' and nullif(d->>'last_working_day','') is null then raise exception 'Last working day is required when serving notice';end if;
  else d:=d || jsonb_build_object('current_ctc',null,'expected_ctc',null,'expected_ctc_reason',null,'notice_period',null);end if;
  update public.candidates set current_title=btrim(d->>'designation'),location=btrim(d->>'location') where id=c;
  perform private.save_candidate_employment(c,d);
 elsif company_edit then
  if nullif(btrim(d->>'company_location'),'') is null or nullif(btrim(d->>'industry'),'') is null then raise exception 'Company location and industry are required';end if;
  if nullif(d->>'company_website','') is not null and d->>'company_website' !~ '^https?://' then raise exception 'Company website must start with http:// or https://';end if;
  if kind='vendor' and (coalesce(jsonb_array_length(d->'staffing_capabilities'),0)=0 or coalesce(jsonb_array_length(d->'engagement_models'),0)=0) then raise exception 'Staffing capabilities and engagement models are required';end if;
  update public.organizations set primary_contact_user_id=coalesce(primary_contact_user_id,p.id),website=nullif(btrim(d->>'company_website'),''),location=btrim(d->>'company_location'),industry=btrim(d->>'industry'),
   business_classification=nullif(btrim(d->>'business_classification'),''),
   staffing_capabilities=array(select jsonb_array_elements_text(coalesce(d->'staffing_capabilities','[]'))),
   engagement_models=array(select jsonb_array_elements_text(coalesce(d->'engagement_models','[]'))) where id=o.id;
 end if;
end $$;

create or replace function private.candidate_availability(p_requirement uuid,p_candidate uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare r public.requirements; e public.candidate_employment; policy text; reason text;
begin
 select * into r from public.requirements where id=p_requirement;
 policy := lower(coalesce(r.description,'') || E'\n' || private.decode_requirement_text(coalesce(substring(r.currency from '\|join=([^|]*)'),'')));
 -- Require explicit mandatory wording. "Immediate preferred" does not qualify.
 if policy !~ '\m(immediate(ly)?([[:space:]-]+joiners?)?[[:space:]]+only|only[[:space:]]+immediate(ly)?([[:space:]-]+joiners?)?)\M'
    or policy ~ '\m(not|no)[[:space:]]+(immediate(ly)?([[:space:]-]+joiners?)?[[:space:]]+only|only[[:space:]]+immediate)' then
   return jsonb_build_object('status','not_applicable','reason','No explicit immediate-only joining restriction.');
 end if;
 select * into e from public.candidate_employment where candidate_id=p_candidate;
 if e.notice_period in ('15_30','30_plus') then reason := 'Notice period is ' || case e.notice_period when '15_30' then '15–30 days' else '30 days+' end || '.';
 elsif e.expected_joining_date > (now() at time zone 'UTC')::date then reason := 'Expected joining date is ' || e.expected_joining_date || '.';
 elsif e.last_working_day > (now() at time zone 'UTC')::date then reason := 'Last working day is ' || e.last_working_day || '.';
 end if;
 if reason is not null then
   return jsonb_build_object('status','ineligible','reason','Availability mismatch: this requirement accepts immediate joiners only. ' || reason);
 elsif e.notice_period='immediate' or (e.notice_period='serving' and e.last_working_day <= (now() at time zone 'UTC')::date)
    or (e.notice_period is null and e.expected_joining_date <= (now() at time zone 'UTC')::date) then
   return jsonb_build_object('status','eligible','reason','Immediate availability confirmed.');
 end if;
 return jsonb_build_object('status','needs_review','reason','Immediate-only requirement: availability is missing or needs verification.');
end $$;

commit;
