-- Run this only after reports.sql has been applied.
-- Replace the email below with the verified Ewha account that should review reports.
-- This grants the admin role to exactly one existing campus account.

update public.profiles as p
set is_admin = true
from auth.users as u
where p.id = u.id
  and lower(u.email) = lower('YOUR_EWHA_EMAIL@ewha.ac.kr')
  and lower(split_part(u.email, '@', 2)) in ('ewha.ac.kr', 'ewhain.net')
returning u.email, p.id as user_id, p.is_admin;

-- A returned row with is_admin = true means the assignment succeeded.
-- If no row is returned, check that this email has already registered and
-- replace the placeholder above with the exact account email.
