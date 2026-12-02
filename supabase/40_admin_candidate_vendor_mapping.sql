-- Admins may change the current vendor owner without changing original source
-- attribution. Keep this privileged operation behind an explicit role check.
create or replace function public.admin_reassign_candidate_vendor(
  p_candidate_id uuid,
  p_vendor_org_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_candidate public.candidates;
begin
  if not private.is_admin() then
    raise exception 'FORBIDDEN: admin access required' using errcode = '42501';
  end if;

  if p_vendor_org_id is not null and not exists (
    select 1 from public.organizations
    where id = p_vendor_org_id and type = 'vendor' and status = 'approved'
  ) then
    raise exception 'Selected vendor is not an approved vendor organisation';
  end if;

  update public.candidates
  set owner_vendor_org_id = p_vendor_org_id
  where id = p_candidate_id
  returning * into v_candidate;

  if not found then
    raise exception 'Candidate not found';
  end if;

  return jsonb_build_object(
    'candidate_id', v_candidate.id,
    'owner_vendor_org_id', v_candidate.owner_vendor_org_id,
    'source_vendor_org_id', v_candidate.source_vendor_org_id,
    'original_source', v_candidate.original_source
  );
end;
$$;

revoke all on function public.admin_reassign_candidate_vendor(uuid, uuid) from public, anon;
grant execute on function public.admin_reassign_candidate_vendor(uuid, uuid) to authenticated;
