begin;
alter table public.alert_log
  add column if not exists requirement_share_id uuid references public.requirement_vendor_shares(id) on delete cascade,
  add column if not exists reminder_kind text,
  add column if not exists sent_at timestamptz,
  add column if not exists included_profile_follow_up boolean not null default false,
  add column if not exists triggered_by uuid references auth.users(id) on delete set null;
create index if not exists alert_log_requirement_share_sent
  on public.alert_log (requirement_share_id, sent_at desc)
  where requirement_share_id is not null;
commit;
