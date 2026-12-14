begin;

alter table public.organizations add column if not exists strategic_partner_enabled boolean not null default false;
alter table public.organizations drop constraint if exists strategic_partner_external_org;
alter table public.organizations add constraint strategic_partner_external_org
  check (not strategic_partner_enabled or type in ('client','vendor'));
create table if not exists private.strategic_partner_grants (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  approved_email text,
  role public.app_role not null check (role in ('client_manager','client_member','vendor_admin','vendor_recruiter'))
);
create table if not exists private.strategic_partner_sessions (
  user_id uuid not null references public.profiles(id) on delete cascade,
  session_id uuid not null,
  secondary_view boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, session_id)
);
alter table private.strategic_partner_grants enable row level security;
alter table private.strategic_partner_sessions enable row level security;
revoke all on private.strategic_partner_grants, private.strategic_partner_sessions from public, anon, authenticated;

create or replace function private.partner_secondary_role(p public.profiles)
returns public.app_role language sql stable security definer set search_path = '' as $$
  select g.role from private.strategic_partner_grants g
  join public.organizations o on o.id = g.org_id
  where g.user_id = p.id and g.org_id = p.org_id and g.approved_email is not distinct from lower(btrim(p.email))
    and p.status = 'active' and o.status = 'approved' and o.strategic_partner_enabled
    and ((p.role in ('client_manager','client_member') and g.role in ('vendor_admin','vendor_recruiter'))
      or (p.role in ('vendor_admin','vendor_recruiter') and g.role in ('client_manager','client_member')));
$$;
revoke all on function private.partner_secondary_role(public.profiles) from public, anon, authenticated;

create or replace function private.my_role()
returns public.app_role language sql stable security definer set search_path = '' as $$
  select case when s.secondary_view then coalesce(private.partner_secondary_role(p), p.role) else p.role end
  from public.profiles p
  left join public.organizations o on o.id = p.org_id
  left join private.strategic_partner_sessions s on s.user_id = p.id
     and s.session_id::text = auth.jwt()->>'session_id'
  where p.id = auth.uid() and p.status = 'active' and (p.org_id is null or o.status = 'approved')
    and (p.role not in ('client_manager','client_member') or o.type = 'client' or o.strategic_partner_enabled)
    and (p.role not in ('vendor_admin','vendor_recruiter')
      or private.vendor_membership_allowed(p.id,p.org_id,p.role,p.email));
$$;

create or replace function private.my_org()
returns uuid language sql stable security definer set search_path = '' as $$
  select org_id from public.profiles where id = auth.uid() and private.my_role() is not null;
$$;

create or replace function public.get_partner_workspace_access()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'active_role', private.my_role(),
    'primary_role', p.role,
    'secondary_role', case when private.my_role() is not null then private.partner_secondary_role(p) end
  ) from public.profiles p where p.id = auth.uid();
$$;

create or replace function public.switch_partner_workspace(p_role public.app_role)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  member public.profiles;
  secondary_role public.app_role;
  auth_session uuid := private.try_uuid(auth.jwt()->>'session_id');
begin
  select * into member from public.profiles where id = auth.uid();
  secondary_role := private.partner_secondary_role(member);
  if auth_session is null or private.my_role() is null or secondary_role is null
     or p_role is null or p_role not in (member.role, secondary_role) then
    raise exception 'Workspace access is not approved.' using errcode = '42501';
  end if;
  insert into private.strategic_partner_sessions (user_id, session_id, secondary_view)
    values (member.id, auth_session, p_role = secondary_role)
  on conflict (user_id, session_id)
    do update set secondary_view = excluded.secondary_view, updated_at = now();
  return public.get_partner_workspace_access();
end;
$$;

create or replace function public.admin_set_strategic_partner(p_org_id uuid, p_enabled boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_admin() then
    raise exception 'HireNest admin access required.' using errcode = '42501';
  end if;
  update public.organizations set strategic_partner_enabled = p_enabled
  where id = p_org_id and type in ('vendor','client') and (not p_enabled or status = 'approved');
  if not found then raise exception 'Choose an approved client or vendor organisation.'; end if;
  if not p_enabled then
    delete from private.strategic_partner_sessions s using public.profiles p
    where s.user_id = p.id and p.org_id = p_org_id;
  end if;
end;
$$;

create or replace function public.admin_set_partner_member_role(p_org_id uuid, p_user_id uuid, p_role public.app_role default null)
returns void language plpgsql security definer set search_path = '' as $$
declare member public.profiles;
begin
  if not private.is_admin() then
    raise exception 'HireNest admin access required.' using errcode = '42501';
  end if;
  perform 1 from public.organizations where id = p_org_id and strategic_partner_enabled and status = 'approved' for update;
  if not found then raise exception 'Enable strategic partner access for this organisation first.'; end if;
  select * into member from public.profiles where id = p_user_id and org_id = p_org_id and status = 'active' for update;
  if not found then raise exception 'Choose an active member of this organisation.'; end if;
  if p_role is null then
    delete from private.strategic_partner_grants where user_id = p_user_id and org_id = p_org_id;
  else
    if not ((member.role in ('client_manager','client_member') and p_role in ('vendor_admin','vendor_recruiter'))
        or (member.role in ('vendor_admin','vendor_recruiter') and p_role in ('client_manager','client_member'))) then
      raise exception 'Choose a role in the other workspace.' using errcode = '22023';
    end if;
    insert into private.strategic_partner_grants (user_id, org_id, approved_email, role)
      values (p_user_id, p_org_id, lower(btrim(member.email)), p_role)
    on conflict (user_id) do update set org_id = excluded.org_id, approved_email = excluded.approved_email, role = excluded.role;
  end if;
  delete from private.strategic_partner_sessions where user_id = p_user_id;
  perform private.emit_event('USER_ROLE_UPDATED', 'profile', p_user_id,
    jsonb_build_object('org_id', p_org_id, 'secondary_workspace_role', p_role));
  insert into public.audit_logs (table_name,record_id,action,actor_id,actor_role,new_data)
    values ('strategic_partner_grants',p_user_id,case when p_role is null then 'DELETE' else 'UPDATE' end,
      auth.uid(),private.my_role(),jsonb_build_object('org_id',p_org_id,'role',p_role));
end;
$$;

create or replace function public.admin_get_partner_member_roles(p_org_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_admin() then
    raise exception 'HireNest admin access required.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', p.id, 'name', p.full_name, 'primaryRole', p.role, 'secondaryRole', private.partner_secondary_role(p)
  ) order by p.full_name,p.id) from public.profiles p
  where p.org_id = p_org_id and p.status = 'active'
    and p.role in ('client_manager','client_member','vendor_admin','vendor_recruiter')), '[]'::jsonb);
end;
$$;

revoke all on function public.get_partner_workspace_access(), public.switch_partner_workspace(public.app_role),
  public.admin_set_strategic_partner(uuid,boolean), public.admin_set_partner_member_role(uuid,uuid,public.app_role),
  public.admin_get_partner_member_roles(uuid) from public, anon;
grant execute on function public.get_partner_workspace_access(), public.switch_partner_workspace(public.app_role),
  public.admin_set_strategic_partner(uuid,boolean), public.admin_set_partner_member_role(uuid,uuid,public.app_role),
  public.admin_get_partner_member_roles(uuid) to authenticated;

create or replace function private.vendor_membership_allowed(
  p_user_id uuid, p_org_id uuid, p_role public.app_role, p_email text
)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_role in ('vendor_admin', 'vendor_recruiter') and exists (
    select 1 from public.organizations o where o.id = p_org_id and (o.type = 'vendor' or o.strategic_partner_enabled)
      and (
        (btrim(p_email) ~ '^[^@[:space:]]+@[^@[:space:]]+$'
          and split_part(lower(btrim(p_email)), '@', 2) = private.approved_vendor_email_domain(o.domain))
        or exists (
          select 1 from private.vendor_membership_approvals m
          where m.user_id = p_user_id and m.org_id = p_org_id
            and m.email is not distinct from lower(btrim(p_email))
        )
      )
  )
$$;

create or replace function private.enforce_profile_consistency()
returns trigger language plpgsql set search_path = '' as $$
declare v_type public.org_type; partner boolean;
begin
  if new.org_id is not null then
    select o.type, o.strategic_partner_enabled into v_type, partner from public.organizations o where o.id = new.org_id;
  end if;

  if new.role in ('admin', 'recruiter') and v_type is distinct from 'internal' then
    raise exception 'Role % requires the HireNest internal organization', new.role;
  elsif new.role in ('client_manager', 'client_member') and v_type is distinct from 'client' and not coalesce(partner,false) then
    raise exception 'Role % requires a client organization', new.role;
  elsif new.role in ('vendor_admin', 'vendor_recruiter') and v_type is distinct from 'vendor' and not coalesce(partner,false) then
    raise exception 'Role % requires a vendor organization', new.role;
  elsif new.role in ('candidate', 'pending') and new.org_id is not null then
    raise exception 'Role % cannot belong to an organization', new.role;
  end if;
  return new;
end;
$$;

create or replace function private.requirement_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.organizations o where o.id = new.client_org_id and (o.type = 'client' or o.strategic_partner_enabled or (tg_op = 'UPDATE' and new.client_org_id = old.client_org_id))) then
    raise exception 'client_org_id must reference a client organization';
  end if;
  if tg_op = 'INSERT' and not private.is_internal() then
    new.status := 'draft';
    new.is_public := false;
    new.created_by := auth.uid();
  end if;
  return new;
end;
$$;

create or replace function private.vendor_capability_allows(p_requirement uuid,p_vendor uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.requirements r join public.organizations o on o.id=p_vendor
 where r.id=p_requirement and r.client_org_id <> p_vendor and (o.type='vendor' or o.strategic_partner_enabled) and o.status='approved'
 and case substring(r.currency from '\|cat=(it|non_it)(?:\||$)') when 'it' then 'IT' when 'non_it' then 'Non-IT' end=any(o.staffing_capabilities)
 and case r.employment_type when 'full_time' then 'FTE' when 'contract' then 'C2C' when 'contract_to_hire' then 'C2H' end=any(o.engagement_models));
$$;

create or replace function private.guard_vendor_capabilities()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.type<>'vendor' and not new.strategic_partner_enabled then return new; end if;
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

create or replace function public.publish_client_requirement(p_requirement_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare
  r public.requirements;
  caller public.profiles;
  s public.account_subscriptions;
  published_at timestamptz := now();
begin
  select * into caller from public.profiles where id=auth.uid();
  if auth.uid() is null or private.my_role() is distinct from 'client_manager' or caller.status <> 'active' or caller.org_id is null then
    raise exception 'Only an active client manager can publish requirements' using errcode='42501';
  end if;
  if not exists (select 1 from public.organizations where id=caller.org_id and (type='client' or strategic_partner_enabled) and status='approved') then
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
  from public.organizations o where (o.type='vendor' or o.strategic_partner_enabled) and o.status='approved' and o.id<>r.client_org_id
    and private.vendor_capability_allows(r.id,o.id)
  on conflict(requirement_id,vendor_org_id) do nothing;
  -- Existing requirement audit/matching triggers remain responsible for their
  -- respective workflows. Existing candidate and sharing ownership is unchanged.
end;
$$;

create or replace function public.share_requirement_with_vendors(
  p_requirement_id uuid, p_vendor_org_ids uuid[], p_sla_hours integer default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  r public.requirements;
  v_vendor uuid;
  v_hours integer;
  v_count integer := 0;
begin
  if not private.is_internal() then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  select * into r from public.requirements where id = p_requirement_id;
  if r.id is null or r.status <> 'open' then
    raise exception 'Requirement must exist and be open before sharing';
  end if;
  v_hours := coalesce(p_sla_hours, r.submission_sla_hours);

  foreach v_vendor in array coalesce(p_vendor_org_ids, '{}') loop
    if v_vendor = r.client_org_id then continue; end if;
    if not exists (select 1 from public.organizations o
                   where o.id = v_vendor and (o.type = 'vendor' or o.strategic_partner_enabled) and o.status = 'approved') then
      raise exception 'Organization % is not an approved vendor', v_vendor;
    end if;

    insert into public.requirement_vendor_shares (requirement_id, vendor_org_id, shared_by, shared_at, due_at)
    values (p_requirement_id, v_vendor, auth.uid(), now(), now() + make_interval(hours => v_hours))
    on conflict (requirement_id, vendor_org_id) do update
      set revoked_at = null,
          shared_by = excluded.shared_by,
          shared_at = excluded.shared_at,
          due_at = excluded.due_at,
          acknowledged_at = null,
          acknowledged_by = null
      where public.requirement_vendor_shares.revoked_at is not null;

    if found then
      v_count := v_count + 1;
      perform private.notify_org(v_vendor, 'requirement', 'New requirement shared with you',
                                 r.title || ' (submit within ' || v_hours || ' hours)',
                                 '/vendor/requirements/' || r.id);
      perform private.emit_event('REQUIREMENT_SHARED', 'requirement', p_requirement_id,
                                 jsonb_build_object('vendor_org_id', v_vendor, 'sla_hours', v_hours));
    end if;
  end loop;
  return v_count;
end;
$$;

create or replace function private.vendor_profile_visibility(
  p_user_id uuid, p_org_id uuid, p_role public.app_role, p_email text
)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_user_id = auth.uid() or not private.is_vendor_user() or (
    p_org_id = private.my_org() and (private.vendor_membership_allowed(p_user_id, p_org_id, p_role, p_email) or exists (
      select 1 from public.profiles p where p.id=p_user_id and private.partner_secondary_role(p) in ('vendor_admin','vendor_recruiter')
    ))
  )
$$;

create or replace function private.partner_vendor_role(p public.profiles)
returns public.app_role language sql stable security definer set search_path = '' as $$
  select case when private.vendor_membership_allowed(p.id,p.org_id,p.role,p.email) then p.role
    when private.partner_secondary_role(p) in ('vendor_admin','vendor_recruiter') then private.partner_secondary_role(p) end;
$$;
revoke all on function private.partner_vendor_role(public.profiles) from public, anon, authenticated;

create or replace function public.organization_team(p_org_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare caller_role public.app_role := private.my_role();
begin
  if (caller_role = 'admin' or (caller_role in ('vendor_admin','client_manager') and private.my_org()=p_org_id)) is not true then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id',p.id,'full_name',p.full_name,'phone',p.phone,'email',p.email,
    'designation',case when o.type='internal' then sm.designation else p.designation end,
    'department',case when o.type='internal' then d.name else p.department end,
    'business_role',p.business_role,'role',p.role,'system_role',coalesce(sm.system_role,p.role::text),'status',p.status,
    'reporting_manager_id',manager.id,'reporting_manager',manager.full_name) order by p.created_at, p.id)
    from public.profiles p join public.organizations o on o.id=p.org_id
    left join public.staff_members sm on sm.user_id=p.id and o.type='internal'
    left join public.departments d on d.id=sm.department_id
    left join public.profiles manager on manager.id=coalesce(sm.reporting_manager_id,p.reporting_manager_id)
      and manager.org_id=p.org_id
      and (caller_role <> 'vendor_admin' or (private.partner_vendor_role(manager) is not null))
    where p.org_id=p_org_id
      and (caller_role <> 'vendor_admin' or (private.partner_vendor_role(p) is not null))
    ),'[]'::jsonb);
end
$$;

create or replace function public.update_organization_member(p_user_id uuid,p_details jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare p public.profiles; manager uuid; caller_role public.app_role := private.my_role();
begin
  select * into p from public.profiles where id=p_user_id for update;
  if p.id is null or (
    caller_role = 'admin' or (p.org_id = private.my_org() and (
      caller_role = 'client_manager' or (caller_role = 'vendor_admin'
        and (private.partner_vendor_role(p) is not null))
    ))
  ) is not true then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  if exists(select 1 from public.organizations where id=p.org_id and type='internal') then
    raise exception 'Manage internal roles and hierarchy through User & Team Management';
  end if;
  if exists(select 1 from jsonb_object_keys(p_details) k where k not in ('full_name','phone','designation','department','business_role','reporting_manager_id')) then
    raise exception 'Unsupported field';
  end if;
  manager:=nullif(p_details->>'reporting_manager_id','')::uuid;
  if manager is not null and (manager=p_user_id or not exists(
    select 1 from public.profiles m where m.id=manager and m.org_id=p.org_id and m.status='active'
      and (caller_role <> 'vendor_admin' or (private.partner_vendor_role(m) is not null))
  )) then raise exception 'Reporting manager must be another active member of this organisation'; end if;
  if manager is not null and exists(with recursive chain as (
    select id,reporting_manager_id from public.profiles where id=manager
    union select p2.id,p2.reporting_manager_id from public.profiles p2 join chain c on p2.id=c.reporting_manager_id
  ) select 1 from chain where id=p_user_id) then raise exception 'Reporting hierarchy cannot contain cycles'; end if;
  update public.profiles set full_name=coalesce(nullif(btrim(p_details->>'full_name'),''),full_name),
    phone=nullif(p_details->>'phone',''),designation=nullif(p_details->>'designation',''),department=nullif(p_details->>'department',''),
    business_role=nullif(p_details->>'business_role',''),reporting_manager_id=manager where id=p_user_id;
end
$$;

create or replace function public.vendor_team_access_context(p_actor_id uuid, p_org_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('domain', private.approved_vendor_email_domain(o.domain), 'member_ids',
    coalesce((select jsonb_agg(p.id) from public.profiles p where p.org_id=o.id
      and private.partner_vendor_role(p) is not null), '[]'::jsonb),
    'member_roles', coalesce((select jsonb_object_agg(p.id,private.partner_vendor_role(p)) from public.profiles p
      where p.org_id=o.id and private.partner_vendor_role(p) is not null), '{}'::jsonb))
  from public.organizations o join public.profiles actor on actor.org_id = o.id
  where o.id = p_org_id and o.status = 'approved' and (o.type = 'vendor' or o.strategic_partner_enabled)
    and actor.id = p_actor_id and private.partner_vendor_role(actor) = 'vendor_admin' and actor.status = 'active'
$$;

create or replace function public.link_new_vendor_team_user(
  p_actor_id uuid, p_org_id uuid, p_user_id uuid, p_email text, p_role public.app_role, p_details jsonb
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare actor public.profiles; approved_domain text;
begin
  if p_role is null or p_role not in ('vendor_admin','vendor_recruiter') then return false; end if;
  select private.approved_vendor_email_domain(domain) into approved_domain from public.organizations
    where id=p_org_id and (type='vendor' or strategic_partner_enabled) and status='approved' for no key update;
  if approved_domain is null or p_email is null or p_email !~ '^[^@[:space:]]+@[^@[:space:]]+$'
    or split_part(lower(p_email),'@',2) <> approved_domain then return false; end if;
  select * into actor from public.profiles where id=p_actor_id and org_id=p_org_id for update;
  if actor.id is null or private.partner_vendor_role(actor) is distinct from 'vendor_admin' or actor.status <> 'active' then return false; end if;
  update public.profiles set org_id=p_org_id, role=p_role, status='active', full_name=p_details->>'full_name',
    phone=p_details->>'phone', designation=p_details->>'designation', department=p_details->>'department',
    business_role=p_details->>'business_role'
  where id=p_user_id and lower(email)=lower(p_email) and org_id is null and role in ('candidate','pending')
    and created_at >= now() - interval '10 minutes';
  if not found then return false; end if;
  insert into public.access_audit_log(actor_id,actor_role,target_user_id,action,after)
    values(p_actor_id,'vendor_admin',p_user_id,'vendor_user_created',jsonb_build_object('role',p_role,'org_id',p_org_id));
  return true;
end
$$;

create or replace function public.update_vendor_team_access(
  p_actor_id uuid, p_org_id uuid, p_target_id uuid, p_patch jsonb
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare actor public.profiles; target public.profiles;
begin
  if p_actor_id = p_target_id then return false; end if;
  perform 1 from public.organizations where id=p_org_id and (type='vendor' or strategic_partner_enabled) and status='approved' for no key update;
  if not found then return false; end if;
  select * into actor from public.profiles where id=p_actor_id and org_id=p_org_id for update;
  if actor.id is null or private.partner_vendor_role(actor) is distinct from 'vendor_admin' or actor.status <> 'active' then return false; end if;
  select * into target from public.profiles where id=p_target_id and org_id=p_org_id for update;
  if target.id is null
    or not private.vendor_membership_allowed(target.id,target.org_id,target.role,target.email) then return false; end if;
  if exists(select 1 from jsonb_object_keys(p_patch) key where key not in ('role','status','full_name','phone'))
    or coalesce(p_patch->>'role','vendor_admin') not in ('vendor_admin','vendor_recruiter')
    or coalesce(p_patch->>'status','active') not in ('active','suspended') then
    raise exception 'Invalid agency team update' using errcode='22023';
  end if;
  update public.profiles set
    role=coalesce((p_patch->>'role')::public.app_role,role),
    status=coalesce((p_patch->>'status')::public.user_status,status),
    full_name=coalesce(p_patch->>'full_name',full_name),
    phone=case when p_patch?'phone' then p_patch->>'phone' else phone end
  where id=target.id;
  insert into public.access_audit_log(actor_id,actor_role,target_user_id,action,after)
    values(p_actor_id,'vendor_admin',p_target_id,'vendor_user_updated',p_patch);
  return true;
end
$$;

create or replace function public.internal_update_vendor_capabilities(p_org_id uuid,p_sectors text[],p_models text[],p_reason text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not private.is_internal() then raise exception 'Internal staff access required' using errcode='42501'; end if;
 if length(trim(coalesce(p_reason,'')))<3 then raise exception 'Enter a reason for the capability change'; end if;
 if not private.valid_vendor_capabilities(p_sectors,p_models) then raise exception 'Select at least one sector and engagement model'; end if;
 update public.organizations set staffing_capabilities=p_sectors,engagement_models=p_models
 where id=p_org_id and (type='vendor' or strategic_partner_enabled);
 if not found then raise exception 'Vendor not found'; end if;
 update public.vendor_capability_requests set status='approved',reviewed_by=auth.uid(),reviewed_at=now(),review_reason=trim(p_reason)
 where org_id=p_org_id and status='pending' and sectors <@ p_sectors and sectors @> p_sectors and models <@ p_models and models @> p_models;
 perform private.notify_org(p_org_id,'account','Requirement preferences updated','Your approved sectors and engagement models have been updated.','/vendor/vendor-capabilities');
 perform private.emit_event('VENDOR_CAPABILITIES_UPDATED','organization',p_org_id,
  jsonb_build_object('sectors',p_sectors,'engagement_models',p_models,'reason',trim(p_reason),'actor',auth.uid()));
end; $$;

-- A reminder goes to one active, verified vendor recipient for the share.
create or replace function public.vendor_reminder_recipient(p_share_id uuid)
returns text language sql stable security definer set search_path = '' as $$
  select lower(btrim(p.email))
  from public.requirement_vendor_shares s
  join public.organizations o on o.id=s.vendor_org_id
  join public.requirements r on r.id=s.requirement_id
  join public.profiles p on p.org_id=s.vendor_org_id
  where s.id=p_share_id and s.acknowledged_at is not null and s.revoked_at is null and s.due_at>now()
    and o.status='approved' and r.status='open' and r.client_org_id<>o.id
    and p.status='active' and nullif(btrim(p.email),'') is not null
    and private.partner_vendor_role(p) in ('vendor_admin','vendor_recruiter')
  order by (p.id is not distinct from s.acknowledged_by) desc,
    (private.partner_vendor_role(p)='vendor_admin') desc,p.created_at,p.id
  limit 1;
$$;
revoke all on function public.vendor_reminder_recipient(uuid) from public, anon, authenticated;
grant execute on function public.vendor_reminder_recipient(uuid) to service_role;

create or replace function private.clear_stale_partner_grants()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if row(old.org_id,old.role,lower(old.email)) is distinct from row(new.org_id,new.role,lower(new.email)) then
    delete from private.strategic_partner_grants where user_id = new.id;
    delete from private.strategic_partner_sessions where user_id = new.id;
  elsif old.status is distinct from new.status then
    delete from private.strategic_partner_sessions where user_id = new.id;
  end if;
  return new;
end;
$$;
revoke all on function private.clear_stale_partner_grants() from public, anon, authenticated;
drop trigger if exists clear_stale_partner_grants on public.profiles;
create trigger clear_stale_partner_grants after update of org_id,role,email,status on public.profiles
  for each row execute function private.clear_stale_partner_grants();

create or replace function private.reject_self_share()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.requirements r where r.id = new.requirement_id and r.client_org_id = new.vendor_org_id) then
    raise exception 'An organisation cannot source on its own requirement.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function private.reject_self_share() from public, anon, authenticated;
drop trigger if exists reject_self_share on public.requirement_vendor_shares;
create trigger reject_self_share before insert or update of requirement_id, vendor_org_id
  on public.requirement_vendor_shares for each row execute function private.reject_self_share();

commit;
