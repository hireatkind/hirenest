-- HireNest SQL Editor: apply before testing client publishing.
-- No existing requirements or financial records are changed.
begin;
-- Restrictive policy intersects all existing permissive policies. Clients may
-- neither read nor write HQ's private financials using direct REST requests.
drop policy if exists financials_exclude_clients on public.requirement_financials;
create policy financials_exclude_clients on public.requirement_financials
as restrictive for all to authenticated
using (not private.is_client_user()) with check (not private.is_client_user());

create or replace function public.publish_client_requirement(p_requirement_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare
  r public.requirements;
  caller public.profiles;
  s public.account_subscriptions;
  published_at timestamptz := now();
begin
  select * into caller from public.profiles where id=auth.uid();
  if auth.uid() is null or caller.role <> 'client_manager' or caller.status <> 'active' or caller.org_id is null then
    raise exception 'Only an active client manager can publish requirements' using errcode='42501';
  end if;
  if not exists (select 1 from public.organizations where id=caller.org_id and type='client' and status='approved') then
    raise exception 'Client organisation must be approved before publishing' using errcode='42501';
  end if;
  select * into s from public.account_subscriptions where account_id=caller.org_id::text;
  if s.account_id is null or s.subscription_status not in ('active','trialing')
     or (s.plan_id='free_trial' and (s.trial_ends_at is null or s.trial_ends_at<=now()))
     or (s.plan_id<>'free_trial' and s.current_period_ends_at is not null and s.current_period_ends_at<=now()) then
    raise exception 'An active subscription or trial is required to publish' using errcode='42501';
  end if;
  select * into r from public.requirements where id=p_requirement_id for update;
  if r.id is null or r.client_org_id<>caller.org_id then
    raise exception 'Requirement access denied' using errcode='42501';
  end if;
  -- Idempotence: repeated publication never restarts vendor SLA timers.
  if r.status='open' then return; end if;
  if r.status not in ('draft','pending_approval') then
    raise exception 'Only draft or pending requirements can be published here';
  end if;
  update public.requirements set status='open',opened_at=published_at,closed_at=null,is_public=true
  where id=r.id;
  insert into public.requirement_vendor_shares(requirement_id,vendor_org_id,shared_by,shared_at,due_at)
  select r.id,o.id,auth.uid(),published_at,published_at+make_interval(hours=>r.submission_sla_hours)
  from public.organizations o where o.type='vendor' and o.status='approved'
  on conflict(requirement_id,vendor_org_id) do nothing;
  -- Existing requirement audit/matching triggers remain responsible for their
  -- respective workflows. Existing candidate and sharing ownership is unchanged.
end;
$$;
revoke all on function public.publish_client_requirement(uuid) from public,anon;
grant execute on function public.publish_client_requirement(uuid) to authenticated;
commit;
