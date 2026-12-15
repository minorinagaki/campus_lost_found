-- Private item details and database-side matching.
-- Apply after schema.sql, backend_features.sql, ewha_features.sql, and any
-- other older migration that grants SELECT on items (including reports or
-- account_suspension_guardian_ai.sql). Apply this migration last.
-- This migration preserves legacy description/category/date values in the
-- owner-only table before revoking public access to those item columns.

begin;

alter table public.profiles
  add column if not exists is_admin boolean not null default false;
revoke update on public.profiles from authenticated;
grant update (display_name) on public.profiles to authenticated;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select p.is_admin from public.profiles p where p.id = auth.uid()), false);
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to anon, authenticated;

alter table public.items add column if not exists is_hidden boolean not null default false;

create table if not exists public.item_private_details (
  item_id uuid primary key references public.items(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  item_category text not null default '기타',
  item_object_type text not null default '',
  item_color text not null default '',
  item_material text not null default '',
  item_features text[] not null default '{}',
  item_keywords text not null default '',
  description text not null default '',
  item_date date,
  ai_summary text,
  created_at timestamptz not null default now()
);

create or replace function public.owns_item(p_item_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_user_id = auth.uid() and exists (
    select 1 from public.items i where i.id = p_item_id and i.user_id = p_user_id
  );
$$;
revoke all on function public.owns_item(uuid, uuid) from public, anon;
grant execute on function public.owns_item(uuid, uuid) to authenticated;

create index if not exists item_private_details_user_id_idx
  on public.item_private_details(user_id, created_at desc);

-- Move legacy form analysis, free-form descriptions, categories, and incident
-- dates before removing them from the public items projection.
with parsed as (
  select i.*,
    regexp_match(i.description, E'\\[물건 분석\\]\\n종류: ([^\\n]*)') as type_match,
    regexp_match(i.description, E'\\[물건 분석\\](?:\\n[^\\n]*)*\\n색상: ([^\\n]*)') as color_match,
    regexp_match(i.description, E'\\[물건 분석\\](?:\\n[^\\n]*)*\\n특징: ([^\\n]*)') as features_match,
    regexp_match(i.description, E'\\[물건 분석\\](?:\\n[^\\n]*)*\\n검색 키워드: ([^\\n]*)') as keywords_match,
    position('[물건 분석]' in coalesce(i.description, '')) as marker_position
  from public.items as i
)
insert into public.item_private_details (
  item_id, user_id, item_category, item_object_type, item_color, item_features,
  item_keywords, description, item_date
)
select
  p.id,
  p.user_id,
  coalesce(nullif(btrim(p.category), ''), '기타'),
  coalesce(nullif(btrim(p.type_match[1]), ''), nullif(btrim(p.category), ''), '기타'),
  coalesce(nullif(btrim(p.color_match[1]), ''), ''),
  array(
    select btrim(feature)
    from unnest(string_to_array(coalesce(p.features_match[1], ''), ',')) as features(feature)
    where btrim(feature) <> ''
  ),
  coalesce(nullif(btrim(p.keywords_match[1]), ''), ''),
  case when p.marker_position > 0
    then btrim(left(p.description, p.marker_position - 1))
    else coalesce(p.description, '')
  end,
  p.item_date
from parsed as p
on conflict (item_id) do nothing;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'items' and column_name = 'ai_summary'
  ) then
    execute 'update public.item_private_details d set ai_summary = i.ai_summary from public.items i where i.id = d.item_id and d.ai_summary is null';
  end if;
end;
$$;

-- Keep non-sensitive placeholders in the legacy columns; the user's real
-- values now live in item_private_details and all existing content is retained.
update public.items set category = '기타', description = null
where category is distinct from '기타' or description is not null;

alter table public.item_private_details enable row level security;
revoke all on public.item_private_details from public, anon, authenticated;
grant select, insert, update, delete on public.item_private_details to authenticated;
grant all on public.item_private_details to service_role;

drop policy if exists "item private owner access" on public.item_private_details;
create policy "item private owner access"
  on public.item_private_details for select to authenticated
  using (public.owns_item(item_id, user_id));
drop policy if exists "item private owner insert" on public.item_private_details;
create policy "item private owner insert"
  on public.item_private_details for insert to authenticated
  with check (public.owns_item(item_id, user_id));
drop policy if exists "item private owner update" on public.item_private_details;
create policy "item private owner update"
  on public.item_private_details for update to authenticated
  using (public.owns_item(item_id, user_id))
  with check (public.owns_item(item_id, user_id));
drop policy if exists "item private owner delete" on public.item_private_details;
create policy "item private owner delete"
  on public.item_private_details for delete to authenticated
  using (public.owns_item(item_id, user_id));

-- Remove the broad SELECT grants and publish only fields explicitly designated
-- as public. A direct select=* cannot retrieve private columns.
revoke select on public.items from public, anon, authenticated;
revoke select (user_id, category, description, item_date) on public.items from public, anon, authenticated;
grant select (
  id, item_type, status, title, location, image_url, created_at,
  verification_question
) on public.items to anon, authenticated;
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'items' and column_name = 'ai_summary'
  ) then
    execute 'revoke select (ai_summary) on public.items from public, anon, authenticated';
  end if;
end;
$$;

drop policy if exists "게시물 공개 조회" on public.items;
create policy "게시물 공개 조회"
  on public.items for select to anon, authenticated
  using (
    not coalesce(is_hidden, false)
    or auth.uid() = user_id
    or public.is_admin()
  );

drop policy if exists "관리자 게시물 수정" on public.items;
create policy "관리자 게시물 수정"
  on public.items for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists "관리자 게시물 삭제" on public.items;
create policy "관리자 게시물 삭제"
  on public.items for delete to authenticated using (public.is_admin());

create or replace function public.save_item_post(
  p_item_id uuid,
  p_title text,
  p_item_category text,
  p_item_object_type text,
  p_item_color text,
  p_item_material text,
  p_item_features text[],
  p_item_keywords text,
  p_description text,
  p_item_date date,
  p_location text,
  p_image_url text,
  p_item_type text,
  p_status text,
  p_verification_question text,
  p_verification_answer text default null
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_saved_id uuid;
begin
  if v_user_id is null then
    raise exception using errcode = '28000', message = 'Sign in to save a post.';
  end if;
  if not public.is_ewha_user() then
    raise exception using errcode = '42501', message = 'Use a verified campus account.';
  end if;
  if p_item_type not in ('lost', 'found') or p_status not in ('open', 'returned') then
    raise exception using errcode = '22023', message = 'Invalid item type or status.';
  end if;
  if char_length(btrim(coalesce(p_title, ''))) not between 1 and 120
     or char_length(btrim(coalesce(p_location, ''))) not between 1 and 120
     or p_item_date is null then
    raise exception using errcode = '22023', message = 'Check the required post fields.';
  end if;

  if exists (select 1 from public.items i where i.id = p_item_id) then
    update public.items i set
      title = btrim(p_title),
      category = '기타',
      description = null,
      location = btrim(p_location),
      item_date = p_item_date,
      image_url = p_image_url,
      item_type = p_item_type,
      status = p_status,
      verification_question = p_verification_question,
      verification_answer_hash = case
        when nullif(btrim(p_verification_answer), '') is null then i.verification_answer_hash
        else btrim(p_verification_answer)
      end
    where i.id = p_item_id
    returning i.id into v_saved_id;
    if v_saved_id is null then
      raise exception using errcode = '42501', message = 'You can edit only your own post.';
    end if;
  else
    insert into public.items (
      id, user_id, title, category, description, location, item_date,
      image_url, item_type, status, verification_question, verification_answer_hash
    ) values (
      p_item_id, v_user_id, btrim(p_title), '기타', null, btrim(p_location), p_item_date,
      p_image_url, p_item_type, p_status, p_verification_question, btrim(p_verification_answer)
    ) returning id into v_saved_id;
  end if;

  insert into public.item_private_details (
    item_id, user_id, item_category, item_object_type, item_color, item_material,
    item_features, item_keywords, description, item_date
  ) values (
    v_saved_id, v_user_id, coalesce(nullif(btrim(p_item_category), ''), '기타'),
    coalesce(btrim(p_item_object_type), ''), coalesce(btrim(p_item_color), ''),
    coalesce(btrim(p_item_material), ''), coalesce(p_item_features, '{}'),
    coalesce(btrim(p_item_keywords), ''), coalesce(btrim(p_description), ''), p_item_date
  )
  on conflict (item_id) do update set
    item_category = excluded.item_category,
    item_object_type = excluded.item_object_type,
    item_color = excluded.item_color,
    item_material = excluded.item_material,
    item_features = excluded.item_features,
    item_keywords = excluded.item_keywords,
    description = excluded.description,
    item_date = excluded.item_date
  where public.item_private_details.user_id = v_user_id;

  return v_saved_id;
end;
$$;
revoke all on function public.save_item_post(
  uuid, text, text, text, text, text, text[], text, text, date, text, text, text, text, text, text
) from public, anon;
grant execute on function public.save_item_post(
  uuid, text, text, text, text, text, text[], text, text, date, text, text, text, text, text, text
) to authenticated;

create or replace function public.match_item_candidates(
  p_item_id uuid,
  p_limit integer default 5
)
returns table (candidate_item_id uuid, match_score integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception using errcode = '28000', message = 'Sign in to find matches.';
  end if;
  if not public.is_ewha_user() then
    raise exception using errcode = '42501', message = 'Use a verified campus account.';
  end if;
  if not exists (
    select 1 from public.items i where i.id = p_item_id and i.user_id = v_user_id
  ) then
    raise exception using errcode = '42501', message = 'You can match only your own post.';
  end if;

  return query
  with target as (
    select i.id, i.user_id, i.item_type, i.location, d.item_object_type,
      d.item_color, d.item_material, d.item_features, d.item_date
    from public.items i
    join public.item_private_details d on d.item_id = i.id
    where i.id = p_item_id and i.user_id = v_user_id and not coalesce(i.is_hidden, false)
  ), scored as (
    select i.id as match_id,
      (
        case when nullif(lower(btrim(t.item_object_type)), '') is not null
          and lower(btrim(t.item_object_type)) = lower(btrim(d.item_object_type)) then 25 else 0 end
        + case when nullif(lower(btrim(t.item_color)), '') is not null
          and lower(btrim(t.item_color)) = lower(btrim(d.item_color)) then 20 else 0 end
        + case when nullif(lower(btrim(t.item_material)), '') is not null
          and nullif(lower(btrim(d.item_material)), '') is not null
          and (lower(btrim(t.item_material)) = lower(btrim(d.item_material))
            or position(lower(btrim(t.item_material)) in lower(btrim(d.item_material))) > 0
            or position(lower(btrim(d.item_material)) in lower(btrim(t.item_material))) > 0) then 15 else 0 end
        + case when cardinality(t.item_features) > 0 and cardinality(d.item_features) > 0 then
          floor(20.0 * (
            select count(*) from unnest(t.item_features) as target_feature(feature)
            where exists (
              select 1 from unnest(d.item_features) as candidate_feature(feature)
              where lower(btrim(candidate_feature.feature)) = lower(btrim(target_feature.feature))
            )
          ) / greatest(cardinality(t.item_features), cardinality(d.item_features)))::integer
          else 0 end
        + case when lower(btrim(t.location)) = lower(btrim(i.location)) then 10
          when position(lower(btrim(t.location)) in lower(btrim(i.location))) > 0
            or position(lower(btrim(i.location)) in lower(btrim(t.location))) > 0 then 5 else 0 end
        + case when t.item_date is not null and d.item_date is not null
          and abs(t.item_date - d.item_date) <= 1 then 10
          when t.item_date is not null and d.item_date is not null
            and abs(t.item_date - d.item_date) <= 7 then 5 else 0 end
      )::integer as score
    from target t
    join public.items i on i.item_type <> t.item_type and i.status = 'open'
      and i.user_id <> v_user_id and not coalesce(i.is_hidden, false)
    join public.item_private_details d on d.item_id = i.id
  )
  select s.match_id, s.score
  from scored s
  where s.score >= 25
  order by s.score desc, s.match_id
  limit least(greatest(coalesce(p_limit, 5), 1), 10);
end;
$$;
revoke all on function public.match_item_candidates(uuid, integer) from public, anon;
grant execute on function public.match_item_candidates(uuid, integer) to authenticated;

commit;
