-- HireNest SQL Editor. Reuses existing organisation capability arrays and audit
-- triggers; preserves all sharing records and existing submissions.
-- Existing vendors with empty selections must be reviewed by internal staff.
begin;
create table if not exists public.vendor_capability_requests (
 id uuid primary key default gen_random_uuid(),org_id uuid not null references public.organizations(id),
 requested_by uuid not null references auth.users(id),sectors text[] not null,models text[] not null,
 reason text not null,status text not null default 'pending' check(status in ('pending','approved','rejected')),
 created_at timestamptz not null default now(),reviewed_by uuid,review_reason text,reviewed_at timestamptz
);
create unique index if not exists vendor_capability_one_pending on public.vendor_capability_requests(org_id) where status='pending';
alter table public.vendor_capability_requests enable row level security;
drop policy if exists capability_requests_read on public.vendor_capability_requests;
create policy capability_requests_read on public.vendor_capability_requests for select to authenticated
using(private.is_internal() or (private.is_vendor_user() and org_id=private.my_org()));
revoke all on public.vendor_capability_requests from anon,authenticated;
grant select on public.vendor_capability_requests to authenticated;

create or replace function private.valid_vendor_capabilities(sectors text[],models text[])
returns boolean language sql immutable set search_path='' as $$
 select coalesce(cardinality(sectors)>0 and sectors <@ array['IT','Non-IT']::text[]
 and array_position(sectors,null) is null and cardinality(models)>0
 and models <@ array['FTE','C2C','C2H']::text[] and array_position(models,null) is null,false);
$$;

create or replace function private.check_vendor_signup_capabilities()
returns trigger language plpgsql security definer set search_path='' as $$
declare d jsonb:=coalesce(new.raw_user_meta_data->'onboarding','{}'::jsonb);
begin
 if new.raw_user_meta_data->>'signup_intent'='vendor' then
  if not private.valid_vendor_capabilities(
   array(select jsonb_array_elements_text(coalesce(d->'staffing_capabilities','[]'))),
   array(select jsonb_array_elements_text(coalesce(d->'engagement_models','[]')))) then
   raise exception 'Select at least one sector (IT / Non-IT) and one engagement model (FTE / C2C / C2H)' using errcode='22023';
  end if;
 end if;
 return new;
end; $$;
drop trigger if exists vendor_capabilities_signup on auth.users;
create trigger vendor_capabilities_signup before insert on auth.users
for each row execute function private.check_vendor_signup_capabilities();

create or replace function private.guard_vendor_capabilities()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.type<>'vendor' then return new; end if;
 if tg_op='UPDATE' then
  if row(new.staffing_capabilities,new.engagement_models) is not distinct from row(old.staffing_capabilities,old.engagement_models) then return new; end if;
 end if;
 if not private.valid_vendor_capabilities(new.staffing_capabilities,new.engagement_models) then
  raise exception 'Select at least one valid sector and engagement model' using errcode='22023';
 end if;
 if auth.uid() is not null and not private.is_internal() then
  if tg_op='UPDATE' and private.is_vendor_user() and new.id=private.my_org() then
   -- Existing profile-completion RPCs may write these fields. Preserve their
   -- contact updates, but convert capability edits into a pending request.
   insert into public.vendor_capability_requests(org_id,requested_by,sectors,models,reason)
   values(new.id,auth.uid(),new.staffing_capabilities,new.engagement_models,'Requested during vendor profile update')
   on conflict(org_id) where status='pending' do nothing;
   if found then perform private.notify_org(private.internal_org(),'account','Vendor requirement preferences requested','Review the vendor profile capability update.','/admin/vendor-capabilities');end if;
   new.staffing_capabilities:=old.staffing_capabilities;
   new.engagement_models:=old.engagement_models;
  else
   raise exception 'Only internal staff can change approved vendor capabilities' using errcode='42501';
  end if;
 end if;
 return new;
end; $$;
drop trigger if exists vendor_capabilities_guard on public.organizations;
create trigger vendor_capabilities_guard before insert or update of staffing_capabilities,engagement_models on public.organizations
for each row execute function private.guard_vendor_capabilities();

-- No keyword inference: only the requirement's explicit IT/Non-IT selection
-- and structured employment type determine vendor eligibility.
create or replace function private.vendor_capability_allows(p_requirement uuid,p_vendor uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.requirements r join public.organizations o on o.id=p_vendor
 where r.id=p_requirement and o.type='vendor' and o.status='approved'
 and case substring(r.currency from '\|cat=(it|non_it)(?:\||$)') when 'it' then 'IT' when 'non_it' then 'Non-IT' end=any(o.staffing_capabilities)
 and case r.employment_type when 'full_time' then 'FTE' when 'contract' then 'C2C' when 'contract_to_hire' then 'C2H' end=any(o.engagement_models));
$$;
revoke all on function private.vendor_capability_allows(uuid,uuid) from public,anon;
grant execute on function private.vendor_capability_allows(uuid,uuid) to authenticated;

-- Existing privileged read RPCs keep their sharing check and also enforce capabilities.
do $wrap$
declare source text; lang text;
begin
 select p.prosrc,l.lanname into source,lang from pg_proc p join pg_language l on l.oid=p.prolang
 where p.oid='private.can_view_requirement(uuid)'::regprocedure;
 if position('vendor_capability_allows' in source)>0 then return;end if;
 if lang<>'sql' then raise exception 'Review private.can_view_requirement before applying capability enforcement';end if;
 execute $prefix$create or replace function private.can_view_requirement(p_req uuid) returns boolean language sql stable security definer set search_path='' as $prefix$
 ||quote_literal('select ('||rtrim(source,E'; \n\r\t')||') and (not private.is_vendor_user() or private.vendor_capability_allows(p_req,private.my_org()))');
end;
$wrap$;

-- Restrictive policies add AND checks to existing tenant/sharing/status rules.
drop policy if exists vendor_capability_requirements on public.requirements;
create policy vendor_capability_requirements on public.requirements as restrictive for select to authenticated
using(not private.is_vendor_user() or private.vendor_capability_allows(id,private.my_org()));
drop policy if exists vendor_capability_matches on public.candidate_matches;
create policy vendor_capability_matches on public.candidate_matches as restrictive for select to authenticated
using(not private.is_vendor_user() or private.vendor_capability_allows(requirement_id,private.my_org()));
drop policy if exists vendor_capability_shares on public.requirement_vendor_shares;
create policy vendor_capability_shares on public.requirement_vendor_shares as restrictive for select to authenticated
using(not private.is_vendor_user() or private.vendor_capability_allows(requirement_id,private.my_org()));

create or replace function private.guard_vendor_submission_capabilities()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if private.is_vendor_user() and not private.vendor_capability_allows(new.requirement_id,private.my_org()) then
  raise exception 'This requirement does not match your approved sectors and engagement models. Contact HireNest to update your capabilities.' using errcode='42501';
 end if;
 return new;
end; $$;
drop trigger if exists vendor_capability_submission on public.submissions;
create trigger vendor_capability_submission before insert on public.submissions
for each row execute function private.guard_vendor_submission_capabilities();

-- Acknowledgement RPCs must enforce capabilities even when they bypass RLS.
drop trigger if exists vendor_capability_share_update on public.requirement_vendor_shares;
create trigger vendor_capability_share_update before update on public.requirement_vendor_shares
for each row execute function private.guard_vendor_submission_capabilities();

create or replace function public.request_vendor_capabilities(p_sectors text[],p_models text[],p_reason text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not private.is_vendor_user() or private.my_org() is null then raise exception 'Vendor access required' using errcode='42501';end if;
 if not private.valid_vendor_capabilities(p_sectors,p_models) or length(trim(coalesce(p_reason,'')))<3 then raise exception 'Select sectors and engagement models, and explain the change';end if;
 insert into public.vendor_capability_requests(org_id,requested_by,sectors,models,reason)
 values(private.my_org(),auth.uid(),p_sectors,p_models,trim(p_reason));
 perform private.notify_org(private.internal_org(),'account','Vendor requirement preferences requested','Review the vendor capability request.','/admin/vendor-capabilities');
end;$$;
revoke all on function public.request_vendor_capabilities(text[],text[],text) from public,anon;
grant execute on function public.request_vendor_capabilities(text[],text[],text) to authenticated;

create or replace function public.reject_vendor_capability_request(p_request_id uuid,p_reason text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not private.is_internal() then raise exception 'Internal access required' using errcode='42501';end if;
 if length(trim(coalesce(p_reason,'')))<3 then raise exception 'Enter a rejection reason';end if;
 update public.vendor_capability_requests set status='rejected',reviewed_by=auth.uid(),reviewed_at=now(),review_reason=trim(p_reason) where id=p_request_id and status='pending';
 if not found then raise exception 'Pending request not found';end if;
end;$$;
revoke all on function public.reject_vendor_capability_request(uuid,text) from public,anon;
grant execute on function public.reject_vendor_capability_request(uuid,text) to authenticated;

create or replace function public.internal_update_vendor_capabilities(p_org_id uuid,p_sectors text[],p_models text[],p_reason text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not private.is_internal() then raise exception 'Internal staff access required' using errcode='42501'; end if;
 if length(trim(coalesce(p_reason,'')))<3 then raise exception 'Enter a reason for the capability change'; end if;
 if not private.valid_vendor_capabilities(p_sectors,p_models) then raise exception 'Select at least one sector and engagement model'; end if;
 update public.organizations set staffing_capabilities=p_sectors,engagement_models=p_models
 where id=p_org_id and type='vendor';
 if not found then raise exception 'Vendor not found'; end if;
 update public.vendor_capability_requests set status='approved',reviewed_by=auth.uid(),reviewed_at=now(),review_reason=trim(p_reason)
 where org_id=p_org_id and status='pending' and sectors <@ p_sectors and sectors @> p_sectors and models <@ p_models and models @> p_models;
 perform private.notify_org(p_org_id,'account','Requirement preferences updated','Your approved sectors and engagement models have been updated.','/vendor/vendor-capabilities');
 perform private.emit_event('VENDOR_CAPABILITIES_UPDATED','organization',p_org_id,
  jsonb_build_object('sectors',p_sectors,'engagement_models',p_models,'reason',trim(p_reason),'actor',auth.uid()));
end; $$;
revoke all on function public.internal_update_vendor_capabilities(uuid,text[],text[],text) from public,anon;
grant execute on function public.internal_update_vendor_capabilities(uuid,text[],text[],text) to authenticated;
revoke all on function private.valid_vendor_capabilities(text[],text[]) from public,anon;
-- The auth signup trigger needs the validation helper as part of auth insertion.
grant execute on function private.valid_vendor_capabilities(text[],text[]) to supabase_auth_admin;
revoke all on function private.check_vendor_signup_capabilities() from public,anon,authenticated;
revoke all on function private.guard_vendor_capabilities() from public,anon,authenticated;
revoke all on function private.guard_vendor_submission_capabilities() from public,anon,authenticated;
-- One in-app announcement for every active existing vendor user. Safe to rerun.
insert into public.notifications(user_id,kind,title,body,link)
select p.id,'account','Review your requirement preferences',
 'Select IT / Non-IT and FTE / C2C / C2H. Your agency sees requirements matching its approved selections. Request changes from My requirement preferences.',
 '/vendor/vendor-capabilities'
from public.profiles p where p.role in ('vendor_admin','vendor_recruiter') and p.status='active'
and not exists(select 1 from public.notifications n where n.user_id=p.id and n.title='Review your requirement preferences' and n.link='/vendor/vendor-capabilities');
commit;
-- Review this list: empty arrays or unclassified requirements receive no vendor access.
select id,name,staffing_capabilities,engagement_models from public.organizations where type='vendor';
select id,title,employment_type from public.requirements where substring(currency from '\|cat=(it|non_it)(?:\||$)') is null;
