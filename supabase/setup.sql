-- ContractorQuote Pro — cloud setup (run once in Supabase → SQL Editor)
-- Safe to run again: everything uses "if not exists" / "or replace".

-- 1) Quotes: one row per quote, per user. The full quote lives in "data".
create table if not exists public.quotes (
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id                text not null,
  data              jsonb not null default '{}'::jsonb,
  deleted           boolean not null default false,
  client_updated_at bigint not null default 0,          -- when the device made the change (ms)
  updated_at        timestamptz not null default now(), -- set by the server, used to fetch changes
  primary key (user_id, id)
);
create index if not exists quotes_user_updated_idx on public.quotes (user_id, updated_at);

-- 2) Profile: the user's prices and company info
create table if not exists public.profiles (
  user_id           uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  pricing           jsonb,
  company           jsonb,
  client_updated_at bigint not null default 0,
  updated_at        timestamptz not null default now()
);

-- 3) Server timestamp on every write
create or replace function public.cqp_touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end $$;

drop trigger if exists quotes_touch on public.quotes;
create trigger quotes_touch before insert or update on public.quotes
  for each row execute function public.cqp_touch_updated_at();
drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before insert or update on public.profiles
  for each row execute function public.cqp_touch_updated_at();

-- 4) Let signed-in users of the app reach these two tables (logged-out visitors get nothing)
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.quotes, public.profiles to authenticated;
revoke all on public.quotes, public.profiles from anon;

-- 5) Security: every account can only see and change its own rows
alter table public.quotes   enable row level security;
alter table public.profiles enable row level security;

drop policy if exists "quotes: own rows" on public.quotes;
create policy "quotes: own rows" on public.quotes for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "profiles: own row" on public.profiles;
create policy "profiles: own row" on public.profiles for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- 6) Job photos: private bucket, each account has its own folder (<user id>/...)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('quote-photos', 'quote-photos', false, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

drop policy if exists "quote-photos: read own"   on storage.objects;
drop policy if exists "quote-photos: add own"    on storage.objects;
drop policy if exists "quote-photos: change own" on storage.objects;
drop policy if exists "quote-photos: delete own" on storage.objects;
create policy "quote-photos: read own" on storage.objects for select to authenticated
  using (bucket_id = 'quote-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "quote-photos: add own" on storage.objects for insert to authenticated
  with check (bucket_id = 'quote-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "quote-photos: change own" on storage.objects for update to authenticated
  using (bucket_id = 'quote-photos' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'quote-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "quote-photos: delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'quote-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
