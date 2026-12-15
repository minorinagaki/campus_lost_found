-- User reporting and moderation. Apply after schema.sql, backend_features.sql,
-- and ewha_features.sql. Designate the first administrator manually using the
-- SQL comment at the end of this file; never grant that role from the browser.
begin;

alter table public.profiles
  add column if not exists is_admin boolean not null default false;

-- Prevent users from changing is_admin via their own profile update endpoint.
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

-- Hidden items remain visible to their owner and administrators only.
alter table public.items add column if not exists is_hidden boolean not null default false;
drop policy if exists "게시물 공개 조회" on public.items;
create policy "게시물 공개 조회"
  on public.items for select to anon, authenticated
  using (not coalesce(is_hidden, false) or (select auth.uid()) = user_id or (select public.is_admin()));
drop policy if exists "관리자 게시물 수정" on public.items;
create policy "관리자 게시물 수정"
  on public.items for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));
drop policy if exists "관리자 게시물 삭제" on public.items;
create policy "관리자 게시물 삭제"
  on public.items for delete to authenticated
  using ((select public.is_admin()));

drop policy if exists "CAMPUS BOARD 관리자 사진 파일 삭제" on storage.objects;
create policy "CAMPUS BOARD 관리자 사진 파일 삭제"
  on storage.objects for delete to authenticated
  using (bucket_id = 'campus-item-images' and (select public.is_admin()));

create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references auth.users(id) on delete cascade,
  -- Keep the reported ID even if the item is later removed, preserving the audit record.
  item_id uuid not null,
  reason text not null check (reason in (
    'scam', 'false_information', 'inappropriate', 'personal_information', 'duplicate', 'other'
  )),
  description text check (description is null or char_length(description) <= 1000),
  status text not null default 'pending' check (status in ('pending', 'reviewing', 'resolved')),
  created_at timestamptz not null default now(),
  constraint reports_reporter_item_unique unique (reporter_id, item_id)
);

create index if not exists reports_status_created_at_idx
  on public.reports(status, created_at desc);
create index if not exists reports_item_id_idx
  on public.reports(item_id);

alter table public.reports enable row level security;
revoke all on public.reports from public, anon, authenticated;
grant select on public.reports to authenticated;
grant update (status) on public.reports to authenticated;
grant all on public.reports to service_role;

drop policy if exists "reporter reads own reports" on public.reports;
create policy "reporter reads own reports"
  on public.reports for select to authenticated
  using ((select auth.uid()) = reporter_id or (select public.is_admin()));

drop policy if exists "admins update report status" on public.reports;
create policy "admins update report status"
  on public.reports for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

-- No authenticated INSERT/UPDATE/DELETE grants are given. The RPC derives the
-- reporter from auth.uid(), inserts only pending reports, and cannot be used to
-- edit or delete an existing report. Authenticated admins can only update the
-- status column, and RLS independently checks their database-managed role.
create or replace function public.submit_item_report(
  p_item_id uuid,
  p_reason text,
  p_description text default null
)
returns table (report_id uuid, already_reported boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reporter_id uuid := auth.uid();
  v_report_id uuid;
  v_item_owner uuid;
  v_description text := nullif(btrim(p_description), '');
begin
  if v_reporter_id is null then
    raise exception using errcode = '28000', message = 'Sign in to report a post.';
  end if;

  if not public.is_ewha_user() then
    raise exception using errcode = '42501', message = 'Only verified campus accounts may report posts.';
  end if;

  if p_reason is null or p_reason not in ('scam', 'false_information', 'inappropriate', 'personal_information', 'duplicate', 'other') then
    raise exception using errcode = '22023', message = 'Choose a valid report reason.';
  end if;

  if v_description is not null and char_length(v_description) > 1000 then
    raise exception using errcode = '22023', message = 'Report details must be 1000 characters or fewer.';
  end if;

  select i.user_id into v_item_owner
    from public.items as i
    where i.id = p_item_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'The reported post does not exist.';
  end if;
  if v_item_owner = v_reporter_id then
    raise exception using errcode = '42501', message = 'You cannot report your own post.';
  end if;

  insert into public.reports (reporter_id, item_id, reason, description)
    values (v_reporter_id, p_item_id, p_reason, v_description)
    on conflict (reporter_id, item_id) do nothing
    returning id into v_report_id;

  if v_report_id is null then
    select r.id into v_report_id
      from public.reports as r
      where r.reporter_id = v_reporter_id and r.item_id = p_item_id;
    return query select v_report_id, true;
    return;
  end if;

  return query select v_report_id, false;
end;
$$;

revoke all on function public.submit_item_report(uuid, text, text) from public, anon;
grant execute on function public.submit_item_report(uuid, text, text) to authenticated;

-- Run once as the project owner after replacing the email with the intended
-- administrator's verified campus email. This is a SQL-editor-only operation:
-- update public.profiles p set is_admin = true from auth.users u
-- where p.id = u.id and lower(u.email) = lower('admin@ewha.ac.kr');

commit;
