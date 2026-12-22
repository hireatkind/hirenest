begin;

create or replace function private.candidate_prompt_document(p_title text, p_skills text[], p_summary text)
returns tsvector language sql immutable parallel safe set search_path = '' as $$
  select setweight(to_tsvector('pg_catalog.english', normalize.title_skills), 'A')
      || setweight(to_tsvector('pg_catalog.english', normalize.summary), 'C')
  from (
    select
      replace(replace(replace(replace(replace(
        lower(coalesce(p_title, '') || ' ' || coalesce(array_to_string(p_skills, ' '), '')),
        'c++', 'cplusplus'), 'c#', 'csharp'), '.net', 'dotnet'), 'node.js', 'nodejs'), 'react.js', 'react') as title_skills,
      replace(replace(replace(replace(replace(
        lower(coalesce(p_summary, '')), 'c++', 'cplusplus'), 'c#', 'csharp'),
        '.net', 'dotnet'), 'node.js', 'nodejs'), 'react.js', 'react') as summary
  ) normalize;
$$;

create index if not exists candidates_prompt_document_gin on public.candidates
using gin (private.candidate_prompt_document(current_title, skills, summary));

create or replace function private.prompt_location(p_location text)
returns text language sql immutable parallel safe set search_path = '' as $$
  select trim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
    regexp_replace(regexp_replace(regexp_replace(lower(coalesce(p_location, '')),
      '\m(bangalore)\M', 'bengaluru', 'g'), '\m(bombay)\M', 'mumbai', 'g'), '\m(madras)\M', 'chennai', 'g'),
    '\m(calcutta)\M', 'kolkata', 'g'), '\m(gurgaon)\M', 'gurugram', 'g'),
    '\m(cochin)\M', 'kochi', 'g'), '\m(secunderabad)\M', 'hyderabad', 'g'),
    '\m(new delhi|delhi ncr)\M', 'delhi', 'g'), '[^[:alnum:]]+', ' ', 'g'));
$$;

-- Check the consent record without giving search callers access to the privacy ledger.
create or replace function private.candidate_prompt_can_search(p_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.candidates c where c.id = p_id
      and (private.is_internal() or (private.is_vendor_user() and c.owner_vendor_org_id = private.my_org()))
      and not exists (
        select 1 from (
          select distinct on (a.subject_ref) a.action
          from public.privacy_acknowledgements a
          where a.subject_ref in ('cand_' || c.id::text, c.id::text, c.user_id::text, 'user_' || c.user_id::text)
            and a.action in ('consented', 'withdrawn')
          order by a.subject_ref, a.timestamp desc, (a.action = 'withdrawn') desc, a.id desc
        ) latest where latest.action = 'withdrawn'
      )
  );
$$;

create or replace function public.search_candidate_prompts(
  p_terms text[] default '{}',
  p_location text default null,
  p_min_years numeric default null,
  p_max_years numeric default null,
  p_engagement text default null,
  p_immediate boolean default false,
  p_page integer default 1
) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_role public.app_role := private.my_role();
  v_org uuid := private.my_org();
  v_location text := private.prompt_location(left(p_location, 80));
begin
  if auth.uid() is null or v_role is null or v_role not in ('admin', 'recruiter', 'vendor_admin', 'vendor_recruiter')
    or (v_role in ('vendor_admin', 'vendor_recruiter') and v_org is null) then
    raise exception 'Candidate sourcing access required' using errcode = '42501';
  end if;
  if coalesce(cardinality(p_terms), 0) > 16
    or (p_min_years is not null and p_min_years not between 0 and 60)
    or (p_max_years is not null and p_max_years not between 0 and 60)
    or p_min_years > p_max_years
    or (p_engagement is not null and p_engagement not in ('FTE', 'C2C', 'C2H')) then
    raise exception 'Check experience, engagement, and search terms';
  end if;

  return (
    with terms as materialized (
      select term, min(ord) as ord, plainto_tsquery('pg_catalog.english', term) as query
      from unnest(p_terms) with ordinality q(term, ord)
      where term ~ '^[[:alnum:]]{2,48}$'
      group by term
      having numnode(plainto_tsquery('pg_catalog.english', term)) > 0
    ),
    search_query as (
      select string_agg(query::text, ' | ')::tsquery as query from terms
    ),
    ranked as (
      select c.id, c.full_name, c.current_title, c.location, c.total_experience_years, c.skills,
        staff.employment_type, staff.notice_period, coalesce(found.matched_terms, '{}'::text[]) as matched_terms,
        cardinality(found.matched_terms) as coverage, ts_rank(document.value, sq.query) as relevance,
        c.updated_at
      from public.candidates c
      cross join search_query sq
      cross join lateral (select private.candidate_prompt_document(c.current_title, c.skills, c.summary) as value) document
      left join public.candidate_employment staff on staff.candidate_id = c.id
      left join lateral (
        select array_agg(t.term order by t.ord) as matched_terms from terms t where document.value @@ t.query
      ) found on true
      where (v_role in ('admin', 'recruiter') or c.owner_vendor_org_id = v_org)
        and (sq.query is not null or v_location <> '' or p_min_years is not null or p_max_years is not null
          or p_engagement is not null or p_immediate)
        and (sq.query is null or document.value @@ sq.query)
        and (v_location = '' or strpos(' ' || private.prompt_location(c.location) || ' ', ' ' || v_location || ' ') > 0)
        and (p_min_years is null or c.total_experience_years >= p_min_years)
        and (p_max_years is null or c.total_experience_years <= p_max_years)
        and (p_engagement is null or staff.employment_type = p_engagement)
        and (not coalesce(p_immediate, false) or staff.notice_period = 'immediate')
        and private.candidate_prompt_can_search(c.id)
      order by coverage desc nulls last, relevance desc nulls last, c.updated_at desc, c.id
      limit 21 offset (greatest(1, least(coalesce(p_page, 1), 10000)) - 1) * 20
    )
    select coalesce(jsonb_agg(to_jsonb(ranked) - 'updated_at' - 'relevance' - 'coverage'
      order by coverage desc nulls last, relevance desc nulls last, updated_at desc, id), '[]'::jsonb)
    from ranked
  );
end;
$$;

revoke all on function private.candidate_prompt_document(text, text[], text), private.prompt_location(text),
  private.candidate_prompt_can_search(uuid), public.search_candidate_prompts(text[], text, numeric, numeric, text, boolean, integer)
  from public, anon;
grant execute on function private.candidate_prompt_document(text, text[], text), private.prompt_location(text),
  private.candidate_prompt_can_search(uuid), public.search_candidate_prompts(text[], text, numeric, numeric, text, boolean, integer)
  to authenticated;

notify pgrst, 'reload schema';
commit;
