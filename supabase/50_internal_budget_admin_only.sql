-- Apply after SQL 49 if it was already run. No existing budget data is changed.
begin;
drop policy if exists financials_exclude_clients on public.requirement_financials;
create policy financials_exclude_clients on public.requirement_financials
as restrictive for all to authenticated
using (private.is_admin()) with check (private.is_admin());
commit;
