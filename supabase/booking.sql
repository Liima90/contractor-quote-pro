-- ContractorQuote Pro — online booking (run once in Supabase → SQL Editor, after setup.sql)
-- Safe to run again.

-- 1) Each contractor's booking page settings
create table if not exists public.booking_profiles (
  user_id        uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  slug           text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$' and slug not in ('demo','admin','api','app','book')),
  enabled        boolean not null default false,
  business_name  text not null default '' check (length(business_name) <= 80),
  phone          text not null default '' check (length(phone) <= 30),
  area           text not null default '' check (length(area) <= 80),
  owner_name     text not null default '' check (length(owner_name) <= 60),
  about          text not null default '' check (length(about) <= 400),
  state          text not null default '' check (length(state) <= 20),
  services       text[] not null default array['sanding','installing','combo','other'],
  visit_minutes  int not null default 45 check (visit_minutes between 15 and 240),
  slot_minutes   int not null default 60 check (slot_minutes between 15 and 240),
  -- weekday (0 = Sunday) -> ["start","end"], e.g. {"1":["16:30","19:30"],"6":["08:00","12:00"]}
  hours          jsonb not null default '{"1":["16:30","19:30"],"2":["16:30","19:30"],"3":["16:30","19:30"],"4":["16:30","19:30"],"5":["16:30","19:30"],"6":["08:00","12:00"]}'::jsonb,
  blocked_dates  date[] not null default '{}',
  notice_hours   int not null default 12 check (notice_hours between 0 and 168),
  days_ahead     int not null default 30 check (days_ahead between 1 and 90),
  timezone       text not null default 'America/New_York',
  calendar_token text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  updated_at     timestamptz not null default now()
);

-- 2) Appointments booked by customers
create table if not exists public.appointments (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references auth.users(id) on delete cascade,
  start_at       timestamptz not null,
  end_at         timestamptz not null,
  service        text not null,
  customer_name  text not null,
  customer_phone text not null,
  customer_email text not null default '',
  street         text not null,
  city           text not null default '',
  zip            text not null default '',
  state          text not null default '',
  notes          text not null default '',
  photos         jsonb not null default '[]'::jsonb,
  status         text not null default 'new' check (status in ('new','confirmed','cancelled','done')),
  seen           boolean not null default false,
  quote_id       text,
  notified_at    timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
-- never two visits at the same time (cancelled ones free the slot)
create unique index if not exists appointments_no_double_booking on public.appointments (user_id, start_at) where status <> 'cancelled';
create index if not exists appointments_user_start_idx on public.appointments (user_id, start_at);

drop trigger if exists booking_profiles_touch on public.booking_profiles;
create trigger booking_profiles_touch before insert or update on public.booking_profiles
  for each row execute function public.cqp_touch_updated_at();
drop trigger if exists appointments_touch on public.appointments;
create trigger appointments_touch before insert or update on public.appointments
  for each row execute function public.cqp_touch_updated_at();

-- 3) Access: contractors reach only their own rows; the public only goes through the two functions below
grant select, insert, update, delete on public.booking_profiles to authenticated;
grant select, update, delete on public.appointments to authenticated;
revoke all on public.booking_profiles, public.appointments from anon;

alter table public.booking_profiles enable row level security;
alter table public.appointments     enable row level security;

drop policy if exists "booking_profiles: own row" on public.booking_profiles;
create policy "booking_profiles: own row" on public.booking_profiles for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "appointments: own rows" on public.appointments;
create policy "appointments: own rows" on public.appointments for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- 4) Public: what the booking page needs (no customer data, only which times are taken)
create or replace function public.get_booking_page(p_slug text) returns json
language plpgsql stable security definer set search_path = '' as $$
declare bp public.booking_profiles; taken json;
begin
  select * into bp from public.booking_profiles where slug = lower(btrim(p_slug)) and enabled;
  if not found then return null; end if;
  select coalesce(json_agg(a.start_at order by a.start_at), '[]'::json) into taken
    from public.appointments a
   where a.user_id = bp.user_id and a.status <> 'cancelled'
     and a.start_at > now() - interval '1 day' and a.start_at < now() + make_interval(days => bp.days_ahead + 2);
  return json_build_object(
    'slug', bp.slug, 'business_name', bp.business_name, 'phone', bp.phone, 'area', bp.area,
    'owner_name', bp.owner_name, 'about', bp.about, 'state', bp.state, 'services', bp.services,
    'visit_minutes', bp.visit_minutes, 'slot_minutes', bp.slot_minutes, 'hours', bp.hours,
    'blocked_dates', bp.blocked_dates, 'notice_hours', bp.notice_hours, 'days_ahead', bp.days_ahead,
    'timezone', bp.timezone, 'taken', taken, 'now', now());
end $$;

-- 5) Public: book a visit. Every rule is checked here, so the page can't be used to book outside your hours.
create or replace function public.book_appointment(
  p_slug text, p_start timestamptz, p_service text, p_name text, p_phone text,
  p_email text default '', p_street text default '', p_city text default '', p_zip text default '',
  p_notes text default '', p_photos jsonb default '[]'::jsonb, p_hp text default '')
returns json language plpgsql security definer set search_path = '' as $$
declare
  bp public.booking_profiles; loc timestamp; win jsonb; digits text; new_id uuid;
  tm int; ws int; we int;
begin
  if coalesce(p_hp, '') <> '' then raise exception 'rejected'; end if;            -- hidden field only robots fill in
  select * into bp from public.booking_profiles where slug = lower(btrim(p_slug)) and enabled;
  if not found then raise exception 'not_available'; end if;

  p_name := btrim(coalesce(p_name, '')); p_street := btrim(coalesce(p_street, ''));
  p_email := btrim(coalesce(p_email, '')); p_city := btrim(coalesce(p_city, ''));
  p_zip := btrim(coalesce(p_zip, '')); p_notes := btrim(coalesce(p_notes, ''));
  digits := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  if length(p_name) < 2 or length(p_name) > 80 then raise exception 'bad_name'; end if;
  if length(digits) < 10 or length(digits) > 15 then raise exception 'bad_phone'; end if;
  if length(p_street) < 3 or length(p_street) > 120 then raise exception 'bad_address'; end if;
  if length(p_email) > 120 or length(p_city) > 60 or length(p_zip) > 12 or length(p_notes) > 1000 then raise exception 'too_long'; end if;
  if p_email <> '' and p_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'bad_email'; end if;
  if p_service is null or not (p_service = any(bp.services)) then raise exception 'bad_service'; end if;
  if p_photos is null then p_photos := '[]'::jsonb; end if;
  if jsonb_typeof(p_photos) <> 'array' or jsonb_array_length(p_photos) > 3 or octet_length(p_photos::text) > 1600000 then raise exception 'bad_photos'; end if;

  -- the time must be one of the open times, in the contractor's own time zone
  if p_start is null or p_start < now() + make_interval(hours => bp.notice_hours)
     or p_start > now() + make_interval(days => bp.days_ahead + 1) then raise exception 'time_unavailable'; end if;
  loc := p_start at time zone bp.timezone;
  if loc::date = any(bp.blocked_dates) then raise exception 'time_unavailable'; end if;
  win := bp.hours -> extract(dow from loc)::int::text;
  if win is null or jsonb_typeof(win) <> 'array' or jsonb_array_length(win) <> 2 then raise exception 'time_unavailable'; end if;
  tm := extract(hour from loc)::int * 60 + extract(minute from loc)::int;
  ws := extract(hour from (win->>0)::time)::int * 60 + extract(minute from (win->>0)::time)::int;
  we := extract(hour from (win->>1)::time)::int * 60 + extract(minute from (win->>1)::time)::int;
  if extract(second from loc) <> 0 or tm < ws or tm + bp.visit_minutes > we or (tm - ws) % bp.slot_minutes <> 0 then
    raise exception 'time_unavailable';
  end if;

  -- limits against spam
  if (select count(*) from public.appointments a where a.user_id = bp.user_id and a.status <> 'cancelled' and a.start_at > now()
        and regexp_replace(a.customer_phone, '\D', '', 'g') = digits) >= 2 then raise exception 'too_many'; end if;
  if (select count(*) from public.appointments a where a.user_id = bp.user_id and a.created_at > now() - interval '1 hour') >= 10 then
    raise exception 'busy'; end if;

  begin
    insert into public.appointments (user_id, start_at, end_at, service, customer_name, customer_phone, customer_email,
                                     street, city, zip, state, notes, photos)
    values (bp.user_id, p_start, p_start + make_interval(mins => bp.visit_minutes), p_service, p_name, p_phone, p_email,
            p_street, p_city, p_zip, bp.state, p_notes, p_photos)
    returning id into new_id;
  exception when unique_violation then
    raise exception 'time_taken';
  end;
  return json_build_object('id', new_id);
end $$;

-- 6) Calendar feed: the contractor's private link (secret token) lists their visits for the iPhone calendar
create or replace function public.calendar_feed(p_token text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare bp public.booking_profiles; r record; out text; esc text;
  svc json := '{"sanding":"Sand & refinish","installing":"Install new hardwood","combo":"Install & sand","painting":"Painting","other":"Not sure yet"}';
begin
  if p_token is null or length(p_token) < 32 then return null; end if;
  select * into bp from public.booking_profiles where calendar_token = p_token;
  if not found then return null; end if;
  out := E'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//ContractorQuote Pro//Appointments//EN\r\nCALSCALE:GREGORIAN\r\nMETHOD:PUBLISH\r\n'
      || 'X-WR-CALNAME:' || 'Estimates' || E'\r\nX-PUBLISHED-TTL:PT15M\r\nREFRESH-INTERVAL;VALUE=DURATION:PT15M\r\n';
  for r in select * from public.appointments a where a.user_id = bp.user_id and a.status <> 'cancelled'
             and a.start_at > now() - interval '60 days' order by a.start_at loop
    out := out || E'BEGIN:VEVENT\r\n'
      || 'UID:' || r.id || E'@contractorquote.pro\r\n'
      || 'DTSTAMP:' || to_char(r.updated_at at time zone 'UTC', 'YYYYMMDD"T"HH24MISS"Z"') || E'\r\n'
      || 'DTSTART:' || to_char(r.start_at at time zone 'UTC', 'YYYYMMDD"T"HH24MISS"Z"') || E'\r\n'
      || 'DTEND:' || to_char(r.end_at at time zone 'UTC', 'YYYYMMDD"T"HH24MISS"Z"') || E'\r\n'
      || 'SUMMARY:' || replace(replace(replace(replace('Estimate: ' || r.customer_name || ' (' || coalesce(svc->>r.service, r.service) || ')', '\', '\\'), ';', '\;'), ',', '\,'), E'\n', '\n') || E'\r\n'
      || 'LOCATION:' || replace(replace(replace(replace(concat_ws(', ', nullif(r.street,''), nullif(r.city,''), nullif(btrim(r.state || ' ' || r.zip),'')), '\', '\\'), ';', '\;'), ',', '\,'), E'\n', '\n') || E'\r\n'
      || 'DESCRIPTION:' || replace(replace(replace(replace('Phone: ' || r.customer_phone || case when r.notes <> '' then E'\n' || r.notes else '' end, '\', '\\'), ';', '\;'), ',', '\,'), E'\n', '\n') || E'\r\n'
      || E'END:VEVENT\r\n';
  end loop;
  return out || E'END:VCALENDAR\r\n';
end $$;

revoke all on function public.get_booking_page(text) from public;
revoke all on function public.book_appointment(text, timestamptz, text, text, text, text, text, text, text, text, jsonb, text) from public;
revoke all on function public.calendar_feed(text) from public;
grant execute on function public.get_booking_page(text) to anon, authenticated;
grant execute on function public.book_appointment(text, timestamptz, text, text, text, text, text, text, text, text, jsonb, text) to anon, authenticated;
grant execute on function public.calendar_feed(text) to anon, authenticated;
