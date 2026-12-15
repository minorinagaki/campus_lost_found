-- Admin console data and actions.
-- Apply after schema.sql, backend_features.sql, ewha_features.sql,
-- reports.sql, and private_item_matching.sql.
-- Every function checks the database-managed profiles.is_admin flag.

begin;

alter table public.profiles
  add column if not exists is_suspended boolean not null default false,
  add column if not exists suspended_at timestamptz,
  add column if not exists suspension_reason text;

create or replace function public.is_account_suspended()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select p.is_suspended from public.profiles p where p.id = auth.uid()), false);
$$;
revoke all on function public.is_account_suspended() from public, anon;
grant execute on function public.is_account_suspended() to authenticated;

drop policy if exists "인증 사용자 본인 게시물 작성" on public.items;
create policy "인증 사용자 본인 게시물 작성" on public.items for insert to authenticated
  with check ((select auth.uid()) = user_id and (select public.is_ewha_user()) and not (select public.is_account_suspended()));
drop policy if exists "작성자 본인 게시물 수정" on public.items;
create policy "작성자 본인 게시물 수정" on public.items for update to authenticated
  using ((select auth.uid()) = user_id and (select public.is_ewha_user()) and not (select public.is_account_suspended()))
  with check ((select auth.uid()) = user_id and (select public.is_ewha_user()) and not (select public.is_account_suspended()));
drop policy if exists "작성자 본인 게시물 삭제" on public.items;
create policy "작성자 본인 게시물 삭제" on public.items for delete to authenticated
  using ((select auth.uid()) = user_id and (select public.is_ewha_user()) and not (select public.is_account_suspended()));

drop policy if exists "CAMPUS BOARD 이미지 본인 폴더 업로드" on storage.objects;
create policy "CAMPUS BOARD 이미지 본인 폴더 업로드" on storage.objects for insert to authenticated
  with check (bucket_id = 'campus-item-images' and (storage.foldername(name))[1] = (select auth.uid()::text)
    and (select public.is_ewha_user()) and not (select public.is_account_suspended()));
drop policy if exists "CAMPUS BOARD 이미지 본인 파일 수정" on storage.objects;
create policy "CAMPUS BOARD 이미지 본인 파일 수정" on storage.objects for update to authenticated
  using (bucket_id = 'campus-item-images' and owner_id = (select auth.uid()::text)
    and (storage.foldername(name))[1] = (select auth.uid()::text) and (select public.is_ewha_user())
    and not (select public.is_account_suspended()))
  with check (bucket_id = 'campus-item-images' and owner_id = (select auth.uid()::text)
    and (storage.foldername(name))[1] = (select auth.uid()::text) and (select public.is_ewha_user())
    and not (select public.is_account_suspended()));
drop policy if exists "CAMPUS BOARD 이미지 본인 파일 삭제" on storage.objects;
create policy "CAMPUS BOARD 이미지 본인 파일 삭제" on storage.objects for delete to authenticated
  using (bucket_id = 'campus-item-images' and owner_id = (select auth.uid()::text)
    and (storage.foldername(name))[1] = (select auth.uid()::text) and (select public.is_ewha_user())
    and not (select public.is_account_suspended()));

create or replace function public.admin_dashboard_summary()
returns table (
  total_posts bigint,
  total_lost bigint,
  total_found bigint,
  open_posts bigint,
  hidden_posts bigint,
  pending_reports bigint,
  total_members bigint,
  suspended_members bigint,
  active_failed_verification_accounts bigint
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception using errcode = '42501', message = 'Administrator access required.';
  end if;

  return query
  select
    (select count(*) from public.items),
    (select count(*) from public.items i where i.item_type = 'lost'),
    (select count(*) from public.items i where i.item_type = 'found'),
    (select count(*) from public.items i where i.status = 'open' and not coalesce(i.is_hidden, false)),
    (select count(*) from public.items i where coalesce(i.is_hidden, false)),
    (select count(*) from public.reports r where r.status = 'pending'),
    (select count(*) from auth.users),
    (select count(*) from public.profiles p where p.is_suspended),
    (select count(*) from public.item_verification_attempts a where a.attempt_count > 0);
end;
$$;
revoke all on function public.admin_dashboard_summary() from public, anon;
grant execute on function public.admin_dashboard_summary() to authenticated;

create or replace function public.admin_list_posts(p_limit integer default 300)
returns table (
  post_id uuid,
  item_type text,
  status text,
  title text,
  location text,
  image_url text,
  created_at timestamptz,
  is_hidden boolean
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception using errcode = '42501', message = 'Administrator access required.';
  end if;

  return query
  select i.id, i.item_type, i.status, i.title, i.location, i.image_url, i.created_at,
    coalesce(i.is_hidden, false)
  from public.items i
  order by i.created_at desc
  limit least(greatest(coalesce(p_limit, 300), 1), 500);
end;
$$;
revoke all on function public.admin_list_posts(integer) from public, anon;
grant execute on function public.admin_list_posts(integer) to authenticated;

create or replace function public.admin_list_verification_attempts(p_limit integer default 200)
returns table (
  item_id uuid,
  item_title text,
  item_type text,
  claimant_id uuid,
  claimant_email text,
  attempt_count integer,
  window_started_at timestamptz,
  claimant_suspended boolean
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception using errcode = '42501', message = 'Administrator access required.';
  end if;

  return query
  select a.item_id, i.title, i.item_type, a.user_id, u.email, a.attempt_count,
    a.window_started_at, coalesce(p.is_suspended, false)
  from public.item_verification_attempts a
  left join public.items i on i.id = a.item_id
  left join auth.users u on u.id = a.user_id
  left join public.profiles p on p.id = a.user_id
  where a.attempt_count > 0
  order by a.window_started_at desc
  limit least(greatest(coalesce(p_limit, 200), 1), 500);
end;
$$;
revoke all on function public.admin_list_verification_attempts(integer) from public, anon;
grant execute on function public.admin_list_verification_attempts(integer) to authenticated;

create or replace function public.admin_list_members(p_limit integer default 300)
returns table (
  user_id uuid,
  display_name text,
  email text,
  is_admin boolean,
  is_suspended boolean,
  suspended_at timestamptz,
  suspension_reason text,
  joined_at timestamptz,
  post_count bigint
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception using errcode = '42501', message = 'Administrator access required.';
  end if;

  return query
  select u.id, coalesce(p.display_name, '새 사용자'), u.email,
    coalesce(p.is_admin, false), coalesce(p.is_suspended, false), p.suspended_at,
    p.suspension_reason, u.created_at,
    (select count(*) from public.items i where i.user_id = u.id)
  from auth.users u
  left join public.profiles p on p.id = u.id
  order by u.created_at desc
  limit least(greatest(coalesce(p_limit, 300), 1), 500);
end;
$$;
revoke all on function public.admin_list_members(integer) from public, anon;
grant execute on function public.admin_list_members(integer) to authenticated;

create or replace function public.admin_set_member_suspension(
  p_user_id uuid,
  p_is_suspended boolean,
  p_reason text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target_is_admin boolean;
begin
  if not public.is_admin() then
    raise exception using errcode = '42501', message = 'Administrator access required.';
  end if;
  if p_user_id is null or p_is_suspended is null then
    raise exception using errcode = '22023', message = 'A member and suspension state are required.';
  end if;
  if p_user_id = auth.uid() then
    raise exception using errcode = '42501', message = 'Administrators cannot suspend their own account.';
  end if;

  select coalesce(p.is_admin, false) into v_target_is_admin
  from public.profiles p where p.id = p_user_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'Member not found.';
  end if;
  if v_target_is_admin then
    raise exception using errcode = '42501', message = 'Administrator accounts cannot be suspended here.';
  end if;

  update public.profiles p set
    is_suspended = p_is_suspended,
    suspended_at = case when p_is_suspended then coalesce(p.suspended_at, now()) else null end,
    suspension_reason = case when p_is_suspended then nullif(btrim(p_reason), '') else null end
  where p.id = p_user_id;
  return true;
end;
$$;
revoke all on function public.admin_set_member_suspension(uuid, boolean, text) from public, anon;
grant execute on function public.admin_set_member_suspension(uuid, boolean, text) to authenticated;

create or replace function public.admin_statistics(p_months integer default 12)
returns table (
  month_start date,
  lost_posts bigint,
  found_posts bigint,
  reports bigint
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_months integer := least(greatest(coalesce(p_months, 12), 3), 24);
begin
  if not public.is_admin() then
    raise exception using errcode = '42501', message = 'Administrator access required.';
  end if;

  return query
  with months as (
    select generate_series(
      date_trunc('month', now()) - ((v_months - 1) * interval '1 month'),
      date_trunc('month', now()), interval '1 month'
    )::date as month_start
  ), item_counts as (
    select date_trunc('month', i.created_at)::date as month_start,
      count(*) filter (where i.item_type = 'lost') as lost_posts,
      count(*) filter (where i.item_type = 'found') as found_posts
    from public.items i
    group by 1
  ), report_counts as (
    select date_trunc('month', r.created_at)::date as month_start, count(*) as reports
    from public.reports r group by 1
  )
  select m.month_start, coalesce(ic.lost_posts, 0), coalesce(ic.found_posts, 0),
    coalesce(rc.reports, 0)
  from months m
  left join item_counts ic using (month_start)
  left join report_counts rc using (month_start)
  order by m.month_start;
end;
$$;
revoke all on function public.admin_statistics(integer) from public, anon;
grant execute on function public.admin_statistics(integer) to authenticated;

commit;
