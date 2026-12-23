-- ContractorQuote Pro — phone notifications for new bookings (run in Supabase → SQL Editor, after booking.sql)
-- Safe to run again. Replace __VAPID_PRIVATE_KEY__ with the private key that matches VAPID_PUBLIC in src/config.js
-- (the copy sent to the owner already has it filled in; never commit the real key).

create extension if not exists pg_net;

-- 1) Devices that asked for notifications (one row per phone/computer per account)
create table if not exists public.push_subscriptions (
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  endpoint    text not null check (length(endpoint) < 1000 and endpoint ~ '^https://(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com)/'),
  p256dh      text not null check (length(p256dh) between 20 and 200),
  auth        text not null check (length(auth) between 8 and 100),
  device      text not null default '' check (length(device) <= 120),
  created_at  timestamptz not null default now(),
  primary key (user_id, endpoint)
);
grant select, insert, update, delete on public.push_subscriptions to authenticated;
revoke all on public.push_subscriptions from anon;
alter table public.push_subscriptions enable row level security;
drop policy if exists "push_subscriptions: own rows" on public.push_subscriptions;
create policy "push_subscriptions: own rows" on public.push_subscriptions for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- keep at most 10 devices per account (old phones drop off)
create or replace function public.cqp_trim_push() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.push_subscriptions s where s.user_id = new.user_id and s.endpoint in (
    select endpoint from public.push_subscriptions where user_id = new.user_id order by created_at desc offset 10);
  return null;
end $$;
drop trigger if exists push_subscriptions_trim on public.push_subscriptions;
create trigger push_subscriptions_trim after insert on public.push_subscriptions
  for each row execute function public.cqp_trim_push();

-- 2) The signing key lives in a schema the API can't reach
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table if not exists private.settings (key text primary key, value text not null);
revoke all on private.settings from public, anon, authenticated;
alter table private.settings enable row level security;  -- no policies: only the owner's functions read it
insert into private.settings (key, value) values
  ('vapid_public',  'BP4AnTYVOQPKF4A3IADPiveVXbq-hM3nR_W3KUDjo8K3PWxdc8K1dOvrUdxuqM-ShgbvcBI9x08ujnmjDj0eQ44'),
  ('vapid_private', '__VAPID_PRIVATE_KEY__'),
  ('push_url',      'https://contractor-quote-pro.vercel.app/api/push')
on conflict (key) do update set value = excluded.value;

-- 3) Hand a notification to the app's /api/push, which encrypts it and passes it to Apple/Google
create or replace function private.send_push(p_user uuid, p_payload jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare subs jsonb; k_pub text; k_priv text; u text;
begin
  select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'keys', jsonb_build_object('p256dh', s.p256dh, 'auth', s.auth))
         order by s.created_at desc), '[]'::jsonb)
    into subs from public.push_subscriptions s where s.user_id = p_user;
  if jsonb_array_length(subs) = 0 then return 0; end if;
  select value into k_pub  from private.settings where key = 'vapid_public';
  select value into k_priv from private.settings where key = 'vapid_private';
  select value into u      from private.settings where key = 'push_url';
  if k_priv is null or k_priv like '\_\_%' then return 0; end if;
  perform net.http_post(
    url := u,
    body := jsonb_build_object('vapid', jsonb_build_object('publicKey', k_pub, 'privateKey', k_priv), 'subscriptions', subs, 'payload', p_payload),
    headers := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 10000);
  return jsonb_array_length(subs);
end $$;
revoke all on function private.send_push(uuid, jsonb) from public, anon, authenticated;

-- 4) New booking -> notification (a notification problem never blocks the booking)
create or replace function private.on_new_appointment() returns trigger
language plpgsql security definer set search_path = '' as $$
declare tz text; svc text; unseen int;
begin
  select coalesce(bp.timezone, 'America/New_York') into tz from public.booking_profiles bp where bp.user_id = new.user_id;
  tz := coalesce(tz, 'America/New_York');
  svc := case new.service when 'sanding' then 'Sand & refinish' when 'installing' then 'Install new hardwood'
           when 'combo' then 'Install & sand' when 'painting' then 'Painting' else 'Not sure yet' end;
  select count(*) into unseen from public.appointments a
    where a.user_id = new.user_id and not a.seen and a.status <> 'cancelled' and a.end_at > now();
  perform private.send_push(new.user_id, jsonb_build_object(
    'title', 'New estimate: ' || new.customer_name,
    'body', to_char(new.start_at at time zone tz, 'Dy, Mon FMDD "at" FMHH12:MI AM') || E'\n' || svc
            || coalesce(', ' || nullif(new.city, ''), ''),
    'url', '/#schedule',
    'tag', 'appt-' || new.id::text,
    'badge', unseen));
  return null;
exception when others then
  return null;
end $$;
revoke all on function private.on_new_appointment() from public, anon, authenticated;
drop trigger if exists appointments_push on public.appointments;
create trigger appointments_push after insert on public.appointments
  for each row execute function private.on_new_appointment();

-- 5) "Send a test notification" button in the app
create or replace function public.send_test_push() returns int
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  return private.send_push(auth.uid(), jsonb_build_object(
    'title', 'Notifications are on',
    'body', 'You''ll get one like this when a customer books a visit.',
    'url', '/#schedule', 'tag', 'test'));
end $$;
revoke all on function public.send_test_push() from public, anon;
grant execute on function public.send_test_push() to authenticated;
