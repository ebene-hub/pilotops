-- 0043_logbook_phase1.sql
-- DroneLogbook-style compliance layer, Phase 1:
--   1. flight_track   — every FlightHub 2 drone fix the gateway writes on a live
--                       flight is appended here (trigger), so a finished flight
--                       has a GPS trace + replay.
--   2. flight rollup  — on completion: distance / max altitude / max range from
--                       the track onto the flight; aircraft hours + flight count;
--                       +1 cycle on each battery flown (flights.battery_ids).
--   3. maintenance    — recurring rules by hours / flights / days, a completion
--                       RPC that resets the baseline, and a maintenance_log history.
--   4. documents      — currencies gains doc number / issue date / file; pilots
--                       manage their own.
--   5. alerts         — deduped in-app notifications for maintenance due/overdue,
--                       battery end-of-life, and document expiry (30d / 7d / expired).
--                       run_compliance_alerts() is called hourly by stream-gateway.
-- Idempotent.

-- ---------------------------------------------------------------- helpers --
create or replace function tele_num(j jsonb, k text)
returns double precision language sql immutable as $$
  select case when jsonb_typeof(j -> k) = 'number' then (j ->> k)::double precision end
$$;

create or replace function geo_dist_m(lat1 float8, lng1 float8, lat2 float8, lng2 float8)
returns float8 language sql immutable as $$
  select 2 * 6371008.8 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)))
$$;

-- Notification dedupe (alerts fire once per task/state, doc/bucket, …).
alter table notifications add column if not exists dedupe_key text;
create unique index if not exists notifications_dedupe_key on notifications(dedupe_key) where dedupe_key is not null;

-- ------------------------------------------------------------ 1. track ----
create table if not exists flight_track (
  id        bigserial primary key,
  flight_id uuid not null references flights(id) on delete cascade,
  org_id    uuid references organizations(id) on delete cascade,
  t         timestamptz not null default now(),
  lat double precision not null, lng double precision not null,
  alt real, speed real, heading real, battery real, home real
);
create index if not exists flight_track_flight_t on flight_track(flight_id, t);

alter table flight_track enable row level security;
drop policy if exists track_read on flight_track;
create policy track_read on flight_track for select to authenticated using (true);
drop policy if exists org_isolate on flight_track;
create policy org_isolate on flight_track as restrictive to authenticated
  using (org_id = auth_org()) with check (org_id = auth_org());
grant select on flight_track to authenticated;
-- (no insert/update policy: rows are written only by the trigger below)

create or replace function record_flight_track()
returns trigger language plpgsql security definer set search_path = public, extensions as $$
declare v_lat float8; v_lng float8;
begin
  if new.status = 'live' and new.telemetry is not null
     and new.telemetry_at is distinct from old.telemetry_at then
    v_lat := tele_num(new.telemetry, 'lat');
    v_lng := tele_num(new.telemetry, 'lng');
    -- (0,0) / out-of-range = no GPS fix on DJI aircraft → skip
    if v_lat is not null and v_lng is not null and not (v_lat = 0 and v_lng = 0)
       and abs(v_lat) <= 90 and abs(v_lng) <= 180 then
      insert into flight_track (flight_id, org_id, t, lat, lng, alt, speed, heading, battery, home)
      values (new.id, new.org_id, coalesce(new.telemetry_at, now()), v_lat, v_lng,
              tele_num(new.telemetry, 'alt'), tele_num(new.telemetry, 'speed'),
              tele_num(new.telemetry, 'heading'), tele_num(new.telemetry, 'battery'),
              tele_num(new.telemetry, 'homeDistance'));
    end if;
  end if;
  return new;
end; $$;

drop trigger if exists trg_flight_track on flights;
create trigger trg_flight_track after update of telemetry_at on flights
  for each row execute function record_flight_track();

-- --------------------------------------------- 2. flight / fleet columns ---
alter table flights
  add column if not exists battery_ids  uuid[],
  add column if not exists track_points int,
  add column if not exists distance_m   numeric,
  add column if not exists max_alt_m    numeric,
  add column if not exists max_home_m   numeric;

alter table aircraft add column if not exists flight_count int default 0;

-- ------------------------------------------------------ 3. maintenance ----
alter table maintenance
  add column if not exists interval_hours    numeric,
  add column if not exists interval_flights  int,
  add column if not exists interval_days     int,
  add column if not exists last_done_at      date,
  add column if not exists last_done_hours   numeric,
  add column if not exists last_done_flights int,
  add column if not exists priority          text default 'normal',
  add column if not exists assignee          uuid references profiles(id) on delete set null,
  add column if not exists completed_at      timestamptz;

create table if not exists maintenance_log (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid references organizations(id) on delete cascade,
  maintenance_id uuid references maintenance(id) on delete set null,
  aircraft_id    uuid references aircraft(id) on delete cascade,
  task           text,
  done_at        timestamptz default now(),
  done_by        uuid references profiles(id) on delete set null,
  hours_at       numeric,
  flights_at     int,
  notes          text
);
create index if not exists maintenance_log_aircraft on maintenance_log(aircraft_id, done_at desc);

alter table maintenance_log enable row level security;
drop policy if exists mxlog_read on maintenance_log;
create policy mxlog_read on maintenance_log for select to authenticated using (true);
drop policy if exists org_isolate on maintenance_log;
create policy org_isolate on maintenance_log as restrictive to authenticated
  using (org_id = auth_org()) with check (org_id = auth_org());
grant select on maintenance_log to authenticated;

-- Maintenance Tech (fleet.manage) can manage tasks, not just admins.
drop policy if exists maintenance_fleet_manage on maintenance;
create policy maintenance_fleet_manage on maintenance for all to authenticated
  using (auth_has_perm('fleet.manage')) with check (auth_has_perm('fleet.manage'));

-- Due state for one task given the aircraft's current hours / flight count.
-- Hours/flight rules count from the last completion baseline; a day rule is
-- carried in `due` (set to last_done_at + interval_days on completion).
create or replace function maint_eval(m maintenance, a_hours numeric, a_flights int)
returns jsonb language sql stable as $$
  with x as (
    select
      case when m.interval_hours   is not null then coalesce(m.last_done_hours, 0)   + m.interval_hours   - coalesce(a_hours, 0)   end as hl,
      case when m.interval_flights is not null then coalesce(m.last_done_flights, 0) + m.interval_flights - coalesce(a_flights, 0) end as fl,
      case when m.due is not null then (m.due - current_date) end as dl
  )
  select jsonb_build_object(
    'hours_left', round(hl, 1), 'flights_left', fl, 'days_left', dl,
    'state', case
      when coalesce(m.status, 'scheduled') in ('done', 'cancelled') then 'done'
      when hl <= 0 or fl <= 0 or dl < 0 then 'overdue'
      -- "due soon" window: 10% of the interval (min 2 h / 1 flight / 7 d),
      -- capped at 25% so short intervals aren't due-soon right after completion
      when hl <= least(greatest(2, m.interval_hours * 0.1), m.interval_hours * 0.25)
        or fl <= least(greatest(1, ceil(m.interval_flights * 0.1)), floor(m.interval_flights * 0.25))
        or dl <= least(7, greatest(1, coalesce(m.interval_days, 28) / 4)) then 'due_soon'
      else 'ok' end)
  from x
$$;

create or replace function maint_alerts(p_aircraft uuid)
returns int language plpgsql security definer set search_path = public, extensions as $$
declare a aircraft; m maintenance; e jsonb; n int := 0; k int;
begin
  select * into a from aircraft where id = p_aircraft;
  if a.id is null then return 0; end if;
  for m in select * from maintenance
           where aircraft_id = p_aircraft and coalesce(status, 'scheduled') not in ('done', 'cancelled') loop
    e := maint_eval(m, a.flight_hours, a.flight_count);
    if e ->> 'state' in ('due_soon', 'overdue') then
      insert into notifications (type, payload, org_id, dedupe_key)
      values ('maintenance_due',
              jsonb_build_object('maintenance', m.id, 'task', m.type, 'aircraft', coalesce(a.code, a.model),
                                 'state', e ->> 'state', 'hours_left', e -> 'hours_left',
                                 'flights_left', e -> 'flights_left', 'days_left', e -> 'days_left'),
              coalesce(m.org_id, a.org_id),
              'mx:' || m.id || ':' || (e ->> 'state') || ':' || coalesce(m.last_done_at::text, '0'))
      on conflict (dedupe_key) where dedupe_key is not null do nothing;
      get diagnostics k = row_count; n := n + k;
    end if;
  end loop;
  return n;
end; $$;
revoke all on function maint_alerts(uuid) from public;

-- Mark a task done: log it, then either close it (one-off) or reset its
-- baseline to the aircraft's current hours / flights / today (recurring).
create or replace function complete_maintenance(p_id uuid, p_notes text default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare m maintenance; a aircraft;
begin
  select * into m from maintenance where id = p_id;
  if m.id is null or m.org_id is distinct from auth_org() then raise exception 'NOT_FOUND'; end if;
  if not auth_has_perm('fleet.manage') then raise exception 'FORBIDDEN'; end if;
  select * into a from aircraft where id = m.aircraft_id;

  insert into maintenance_log (org_id, maintenance_id, aircraft_id, task, done_at, done_by, hours_at, flights_at, notes)
  values (m.org_id, m.id, m.aircraft_id, m.type, now(), auth.uid(), a.flight_hours, a.flight_count, nullif(trim(p_notes), ''));

  if m.interval_hours is null and m.interval_flights is null and m.interval_days is null then
    update maintenance set status = 'done', completed_at = now(), last_done_at = current_date,
           last_done_hours = a.flight_hours, last_done_flights = a.flight_count
     where id = p_id;
  else
    update maintenance set status = 'scheduled', completed_at = null, last_done_at = current_date,
           last_done_hours = a.flight_hours, last_done_flights = a.flight_count,
           due = case when interval_days is not null then current_date + interval_days else null end
     where id = p_id;
  end if;
end; $$;
revoke all on function complete_maintenance(uuid, text) from public;
grant execute on function complete_maintenance(uuid, text) to authenticated;

-- ------------------------------------------- 2b. rollup on completion -----
-- BEFORE UPDATE so the track stats land on the same row write (no re-trigger).
create or replace function flight_complete_rollup()
returns trigger language plpgsql security definer set search_path = public, extensions as $$
declare s record; v_min numeric := 0;
begin
  if new.status = 'completed' and old.status is distinct from 'completed' then
    with p as (
      select t, lat, lng, alt, home,
             lag(lat) over w as plat, lag(lng) over w as plng, lag(t) over w as pt,
             first_value(lat) over w as flat, first_value(lng) over w as flng
        from flight_track where flight_id = new.id
      window w as (order by t, id)
    ), d as (
      select *, case when plat is not null then geo_dist_m(plat, plng, lat, lng) end as seg from p
    )
    select count(*) as n,
           -- drop GPS jumps (> 40 m/s + 50 m slack between consecutive fixes)
           coalesce(sum(seg) filter (where seg <= 50 + 40 * greatest(1, extract(epoch from (t - pt)))), 0) as dist,
           max(alt) as maxalt,
           max(greatest(coalesce(home, 0), geo_dist_m(flat, flng, lat, lng))) as maxhome
      into s from d;
    if s.n > 0 then
      new.track_points := s.n;
      new.distance_m   := round(s.dist::numeric);
      new.max_alt_m    := round(s.maxalt::numeric, 1);
      new.max_home_m   := round(s.maxhome::numeric);
    end if;

    if new.started_at is not null then
      v_min := greatest(0, extract(epoch from (coalesce(new.ended_at, now()) - new.started_at)) / 60);
    end if;

    if new.aircraft_id is not null then
      update aircraft set flight_hours = coalesce(flight_hours, 0) + round(v_min / 60.0, 2),
                          flight_count = coalesce(flight_count, 0) + 1,
                          updated_at = now()
       where id = new.aircraft_id;
      perform maint_alerts(new.aircraft_id);
    end if;

    if coalesce(array_length(new.battery_ids, 1), 0) > 0 then
      update batteries set cycles = coalesce(cycles, 0) + 1, last_updated_at = now()
       where id = any(new.battery_ids) and org_id is not distinct from new.org_id;
      insert into notifications (type, payload, org_id, dedupe_key)
      select 'battery_cycles',
             jsonb_build_object('battery', coalesce(b.code, left(b.id::text, 8)), 'cycles', b.cycles, 'rating', b.cycle_rating,
                                'state', case when b.cycles >= b.cycle_rating then 'eol' else 'near' end),
             b.org_id,
             'bat:' || b.id || ':' || case when b.cycles >= b.cycle_rating then 'eol' else 'near' end
        from batteries b
       where b.id = any(new.battery_ids) and b.cycle_rating > 0 and b.cycles >= ceil(b.cycle_rating * 0.9)
      on conflict (dedupe_key) where dedupe_key is not null do nothing;
    end if;
  end if;
  return new;
end; $$;

drop trigger if exists trg_flight_rollup on flights;
create trigger trg_flight_rollup before update on flights
  for each row execute function flight_complete_rollup();

-- Backfill: flight counts from completed history; hours only for aircraft whose
-- hours were never entered (0/null), so manually-set totals aren't doubled.
update aircraft a set flight_count = x.n
  from (select aircraft_id, count(*) n from flights where status = 'completed' and aircraft_id is not null group by aircraft_id) x
 where x.aircraft_id = a.id and coalesce(a.flight_count, 0) = 0;
update aircraft a set flight_hours = round(x.h, 2)
  from (select aircraft_id, sum(greatest(0, extract(epoch from (ended_at - started_at)) / 3600.0)) h
          from flights where status = 'completed' and aircraft_id is not null
           and started_at is not null and ended_at is not null group by aircraft_id) x
 where x.aircraft_id = a.id and coalesce(a.flight_hours, 0) = 0;

-- ------------------------------------------------------ 4. documents ------
alter table currencies
  add column if not exists title      text,
  add column if not exists doc_number text,
  add column if not exists issued_on  date,
  add column if not exists file_path  text,
  add column if not exists file_name  text,
  add column if not exists notes      text,
  add column if not exists updated_at timestamptz default now();

-- Pilots manage their own documents (admins already have currencies_admin).
drop policy if exists currencies_own on currencies;
create policy currencies_own on currencies for all to authenticated
  using (pilot_id = auth.uid()) with check (pilot_id = auth.uid());

-- ------------------------------------------------------ 5. alert sweep ----
-- Date-driven alerts (documents, maintenance by date). Called hourly by the
-- stream-gateway (service_role); deduped, so re-running is harmless.
create or replace function run_compliance_alerts()
returns int language plpgsql security definer set search_path = public, extensions as $$
declare c record; n int := 0; k int; v_bucket text; a record;
begin
  for c in
    select cu.*, p.full_name from currencies cu left join profiles p on p.id = cu.pilot_id
     where cu.expires_at is not null and cu.expires_at - current_date <= 30
  loop
    v_bucket := case when c.expires_at < current_date then 'expired'
                     when c.expires_at - current_date <= 7 then '7d' else '30d' end;
    insert into notifications (type, payload, org_id, dedupe_key)
    values ('document_expiry',
            jsonb_build_object('document', coalesce(c.title, c.type), 'kind', c.type, 'pilot', c.full_name,
                               'expires', c.expires_at, 'days_left', c.expires_at - current_date, 'bucket', v_bucket),
            c.org_id, 'doc:' || c.id || ':' || v_bucket || ':' || c.expires_at)
    on conflict (dedupe_key) where dedupe_key is not null do nothing;
    get diagnostics k = row_count; n := n + k;
  end loop;

  for a in select distinct aircraft_id from maintenance
            where aircraft_id is not null and coalesce(status, 'scheduled') not in ('done', 'cancelled') loop
    n := n + maint_alerts(a.aircraft_id);
  end loop;
  return n;
end; $$;
revoke all on function run_compliance_alerts() from public, anon, authenticated;
grant execute on function run_compliance_alerts() to service_role;
