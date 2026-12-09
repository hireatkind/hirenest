-- Agency users must have an exact HQ-configured email domain or an explicit
-- HQ assignment for the same account, organisation and email.
begin;

create table if not exists private.vendor_membership_approvals (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  email text,
  approved_by uuid not null,
  approved_at timestamptz not null default now()
);
alter table private.vendor_membership_approvals enable row level security;
revoke all on private.vendor_membership_approvals from public, anon, authenticated;

-- Recognise deliberate HQ assignments that are still current. A later
-- reassignment, role removal or email change invalidates the old evidence.
with admin_assignments as (
  select distinct on (e.entity_id, e.payload->>'org_id')
    e.entity_id, e.payload->>'org_id' as org_id, e.actor_id, e.created_at
  from public.event_outbox e
  where e.entity_type = 'profile' and e.event_type = 'USER_ROLE_UPDATED'
    and e.actor_id is not null and e.payload->>'role' in ('vendor_admin', 'vendor_recruiter')
  order by e.entity_id, e.payload->>'org_id', e.created_at desc, e.id desc
)
insert into private.vendor_membership_approvals(user_id, org_id, email, approved_by, approved_at)
select p.id, p.org_id, lower(btrim(p.email)), assignment.actor_id, assignment.created_at
from public.profiles p
join admin_assignments assignment on assignment.entity_id = p.id and assignment.org_id = p.org_id::text
where p.role in ('vendor_admin', 'vendor_recruiter')
  and not exists (
    select 1 from public.audit_logs a
    where a.table_name = 'profiles' and a.record_id = p.id and a.created_at > assignment.created_at
      and (
        a.old_data->>'org_id' is distinct from a.new_data->>'org_id'
        or lower(a.old_data->>'email') is distinct from lower(a.new_data->>'email')
        or coalesce(a.new_data->>'role', '') not in ('vendor_admin', 'vendor_recruiter')
      )
  )
on conflict (user_id) do nothing;

create or replace function private.approved_vendor_email_domain(p_domain text)
returns text language sql immutable set search_path = '' as $$
  select case
    when lower(btrim(p_domain)) ~ '^([a-z0-9]([a-z0-9-]*[a-z0-9])?[.])+[a-z][a-z0-9-]*[a-z0-9]$'
      and lower(btrim(p_domain)) not in (
        'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.in', 'yahoo.in', 'hotmail.com',
        'outlook.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me',
        'protonmail.com', 'rediffmail.com', 'ymail.com', 'gmx.com', 'mail.com'
      )
    then lower(btrim(p_domain))
  end
$$;

create or replace function private.vendor_membership_allowed(
  p_user_id uuid, p_org_id uuid, p_role public.app_role, p_email text
)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_role in ('vendor_admin', 'vendor_recruiter') and exists (
    select 1 from public.organizations o where o.id = p_org_id and o.type = 'vendor'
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
revoke all on function private.vendor_membership_allowed(uuid,uuid,public.app_role,text) from public,anon;
grant execute on function private.vendor_membership_allowed(uuid,uuid,public.app_role,text) to authenticated;

create or replace function private.clear_stale_vendor_membership()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.org_id is distinct from new.org_id or lower(old.email) is distinct from lower(new.email)
     or new.role not in ('vendor_admin', 'vendor_recruiter') then
    delete from private.vendor_membership_approvals where user_id = new.id;
  end if;
  return new;
end
$$;
revoke all on function private.clear_stale_vendor_membership() from public,anon,authenticated;
drop trigger if exists clear_stale_vendor_membership on public.profiles;
create trigger clear_stale_vendor_membership after update of org_id, role, email on public.profiles
  for each row execute function private.clear_stale_vendor_membership();

create or replace function public.admin_assign_user(
  p_user_id uuid, p_role public.app_role, p_org_id uuid default null,
  p_status public.user_status default 'active')
returns void language plpgsql security definer set search_path = '' as $$
declare assigned_email text;
begin
  if not private.is_admin() then
    raise exception 'FORBIDDEN: admin only' using errcode = '42501';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'You cannot change your own role or status';
  end if;
  update public.profiles set role = p_role, org_id = p_org_id, status = p_status
    where id = p_user_id returning email into assigned_email;
  if not found then raise exception 'User not found'; end if;
  if p_role in ('vendor_admin', 'vendor_recruiter') then
    insert into private.vendor_membership_approvals(user_id, org_id, email, approved_by)
    values (p_user_id, p_org_id, lower(btrim(assigned_email)), auth.uid())
    on conflict (user_id) do update set org_id = excluded.org_id, email = excluded.email,
      approved_by = excluded.approved_by, approved_at = now();
  end if;
  perform private.emit_event('USER_ROLE_UPDATED', 'profile', p_user_id,
    jsonb_build_object('role', p_role, 'org_id', p_org_id, 'status', p_status));
  perform private.notify_user(p_user_id, 'account', 'Your account access was updated',
    'Your role is now ' || p_role::text || '.', '/');
end
$$;

-- Keep ordinary workspace RLS aligned with agency membership so an invalid
-- assignment cannot grant access to the organisation's broader workspace.
create or replace function private.my_role()
returns public.app_role language sql stable security definer set search_path = '' as $$
  select p.role from public.profiles p left join public.organizations o on o.id = p.org_id
  where p.id = auth.uid() and p.status = 'active' and (p.org_id is null or o.status = 'approved')
    and (p.role not in ('vendor_admin','vendor_recruiter')
      or private.vendor_membership_allowed(p.id, p.org_id, p.role, p.email))
$$;

create or replace function private.my_org()
returns uuid language sql stable security definer set search_path = '' as $$
  select p.org_id from public.profiles p join public.organizations o on o.id = p.org_id
  where p.id = auth.uid() and p.status = 'active' and o.status = 'approved'
    and (p.role not in ('vendor_admin','vendor_recruiter')
      or private.vendor_membership_allowed(p.id, p.org_id, p.role, p.email))
$$;

-- Intersect the existing profile policies, including direct REST reads.
create or replace function private.vendor_profile_visibility(
  p_user_id uuid, p_org_id uuid, p_role public.app_role, p_email text
)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_user_id = auth.uid() or not exists (
    select 1 from public.profiles actor where actor.id = auth.uid()
      and actor.role in ('vendor_admin', 'vendor_recruiter')
  ) or (
    p_org_id = private.my_org() and private.vendor_membership_allowed(p_user_id, p_org_id, p_role, p_email)
  )
$$;
revoke all on function private.vendor_profile_visibility(uuid,uuid,public.app_role,text) from public,anon;
grant execute on function private.vendor_profile_visibility(uuid,uuid,public.app_role,text) to authenticated;

drop policy if exists vendor_profile_membership on public.profiles;
create policy vendor_profile_membership on public.profiles as restrictive for select to authenticated
using (private.vendor_profile_visibility(id, org_id, role, email));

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
      and (caller_role <> 'vendor_admin' or private.vendor_membership_allowed(manager.id, manager.org_id, manager.role, manager.email))
    where p.org_id=p_org_id
      and (caller_role <> 'vendor_admin' or private.vendor_membership_allowed(p.id, p.org_id, p.role, p.email))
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
        and private.vendor_membership_allowed(p.id, p.org_id, p.role, p.email))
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
      and (caller_role <> 'vendor_admin' or private.vendor_membership_allowed(m.id, m.org_id, m.role, m.email))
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

-- Server-only contract for the existing service-role team endpoints.
create or replace function public.vendor_team_access_context(p_actor_id uuid, p_org_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('domain', private.approved_vendor_email_domain(o.domain), 'member_ids',
    coalesce((select jsonb_agg(p.id) from public.profiles p where p.org_id=o.id
      and private.vendor_membership_allowed(p.id,p.org_id,p.role,p.email)), '[]'::jsonb))
  from public.organizations o join public.profiles actor on actor.org_id = o.id
  where o.id = p_org_id and o.status = 'approved' and o.type = 'vendor'
    and actor.id = p_actor_id and actor.role = 'vendor_admin' and actor.status = 'active'
    and private.vendor_membership_allowed(actor.id,actor.org_id,actor.role,actor.email)
$$;
revoke all on function public.vendor_team_access_context(uuid,uuid) from public,anon,authenticated;
grant execute on function public.vendor_team_access_context(uuid,uuid) to service_role;

-- The invite endpoint can link only a freshly created, unassigned account
-- whose exact email domain is still approved at the time of the write.
create or replace function public.link_new_vendor_team_user(
  p_actor_id uuid, p_org_id uuid, p_user_id uuid, p_email text, p_role public.app_role, p_details jsonb
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare actor public.profiles; approved_domain text;
begin
  if p_role is null or p_role not in ('vendor_admin','vendor_recruiter') then return false; end if;
  select private.approved_vendor_email_domain(domain) into approved_domain from public.organizations
    where id=p_org_id and type='vendor' and status='approved' for no key update;
  if approved_domain is null or p_email is null or p_email !~ '^[^@[:space:]]+@[^@[:space:]]+$'
    or split_part(lower(p_email),'@',2) <> approved_domain then return false; end if;
  select * into actor from public.profiles where id=p_actor_id and org_id=p_org_id for update;
  if actor.id is null or actor.role <> 'vendor_admin' or actor.status <> 'active'
    or not private.vendor_membership_allowed(actor.id,actor.org_id,actor.role,actor.email) then return false; end if;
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
revoke all on function public.link_new_vendor_team_user(uuid,uuid,uuid,text,public.app_role,jsonb) from public,anon,authenticated;
grant execute on function public.link_new_vendor_team_user(uuid,uuid,uuid,text,public.app_role,jsonb) to service_role;

-- Check both memberships under a lock shared by role and status changes in
-- this agency. Concurrent suspensions cannot remove every active admin.
create or replace function public.update_vendor_team_access(
  p_actor_id uuid, p_org_id uuid, p_target_id uuid, p_patch jsonb
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare actor public.profiles; target public.profiles;
begin
  if p_actor_id = p_target_id then return false; end if;
  perform 1 from public.organizations where id=p_org_id and type='vendor' and status='approved' for no key update;
  if not found then return false; end if;
  select * into actor from public.profiles where id=p_actor_id and org_id=p_org_id for update;
  if actor.id is null or actor.role <> 'vendor_admin' or actor.status <> 'active'
    or not private.vendor_membership_allowed(actor.id,actor.org_id,actor.role,actor.email) then return false; end if;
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
revoke all on function public.update_vendor_team_access(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.update_vendor_team_access(uuid,uuid,uuid,jsonb) to service_role;

revoke all on function public.organization_team(uuid) from public,anon;
revoke all on function public.update_organization_member(uuid,jsonb) from public,anon;
grant execute on function public.organization_team(uuid) to authenticated;
grant execute on function public.update_organization_member(uuid,jsonb) to authenticated;

commit;
