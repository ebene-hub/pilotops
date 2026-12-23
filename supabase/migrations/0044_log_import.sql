-- 0044_log_import.sql
-- Logbook & compliance, Phase 2: import flight-controller logs.
-- The browser parses an attached log (ArduPilot .bin/.log, PX4 .ulg, MAVLink
-- .tlog, DJI CSV, GPX — src/api/flightlog.js) into a track; this stores it
-- against the MANUAL logbook entry (no Pilot Ops flight row), computes the same
-- stats as live flights, and can optionally count the flight on an aircraft so
-- imported flights drive hours + maintenance too.
-- Idempotent.

-- --------------------------------------------- track rows for entries ----
alter table flight_track alter column flight_id drop not null;
alter table flight_track add column if not exists entry_id uuid references logbook_entries(id) on delete cascade;
create index if not exists flight_track_entry_t on flight_track(entry_id, t) where entry_id is not null;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'flight_track_owner_chk') then
    alter table flight_track add constraint flight_track_owner_chk check (flight_id is not null or entry_id is not null);
  end if;
end $$;

alter table logbook_entries
  add column if not exists started_at          timestamptz,
  add column if not exists track_points        int,
  add column if not exists distance_m          numeric,
  add column if not exists max_alt_m           numeric,
  add column if not exists max_home_m          numeric,
  add column if not exists track_source        text,
  add column if not exists log_meta            jsonb,
  add column if not exists aircraft_id         uuid references aircraft(id) on delete set null,
  add column if not exists counted_on_aircraft boolean not null default false;

-- ------------------------------------------------- shared track stats ----
-- One implementation for live flights (rollup trigger) and imported entries.
-- GPS jumps (> 40 m/s + 50 m between consecutive fixes) are dropped from distance.
create or replace function track_stats(p_flight uuid, p_entry uuid)
returns table (n int, distance_m numeric, max_alt_m numeric, max_home_m numeric)
language sql stable set search_path = public, extensions as $$
  with p as (
    select t, lat, lng, alt, home,
           lag(lat) over w as plat, lag(lng) over w as plng, lag(t) over w as pt,
           first_value(lat) over w as flat, first_value(lng) over w as flng
      from flight_track
     where (p_flight is not null and flight_id = p_flight) or (p_entry is not null and entry_id = p_entry)
    window w as (order by t, id)
  ), d as (
    select *, case when plat is not null then geo_dist_m(plat, plng, lat, lng) end as seg from p
  )
  select count(*)::int,
         round(coalesce(sum(seg) filter (where seg <= 50 + 40 * greatest(1, extract(epoch from (t - pt)))), 0)::numeric),
         round(max(alt)::numeric, 1),
         round(max(greatest(coalesce(home, 0), geo_dist_m(flat, flng, lat, lng)))::numeric)
    from d
$$;

-- Live-flight rollup now uses track_stats (behaviour unchanged from 0043).
create or replace function flight_complete_rollup()
returns trigger language plpgsql security definer set search_path = public, extensions as $$
declare s record; v_min numeric := 0;
begin
  if new.status = 'completed' and old.status is distinct from 'completed' then
    select * into s from track_stats(new.id, null);
    if s.n > 0 then
      new.track_points := s.n;
      new.distance_m   := s.distance_m;
      new.max_alt_m    := s.max_alt_m;
      new.max_home_m   := s.max_home_m;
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

-- --------------------------------------------------------- import RPC ----
-- p_points: [{ t: epoch-ms (or ms since log start), lat, lng, alt, speed, heading, battery }, …]
-- Replaces any previous track on the entry. Owner (pilot) or org admin only.
create or replace function import_entry_track(p_entry uuid, p_points jsonb, p_source text default null, p_meta jsonb default null, p_started_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare e logbook_entries; s record; v_base timestamptz;
begin
  select * into e from logbook_entries where id = p_entry;
  if e.id is null or e.org_id is distinct from auth_org() then raise exception 'NOT_FOUND'; end if;
  if e.pilot_id is distinct from auth.uid() and not auth_is_admin() then raise exception 'FORBIDDEN'; end if;
  if jsonb_typeof(p_points) <> 'array' or jsonb_array_length(p_points) = 0 then raise exception 'NO_POINTS'; end if;
  if jsonb_array_length(p_points) > 20000 then raise exception 'TOO_MANY_POINTS'; end if;

  -- Relative times (no clock in the log) are anchored on the entry's start.
  v_base := coalesce(p_started_at, e.started_at, e.date::timestamptz);

  delete from flight_track where entry_id = p_entry;
  insert into flight_track (entry_id, org_id, t, lat, lng, alt, speed, heading, battery)
  select p_entry, e.org_id,
         case when x.t > 100000000000 then to_timestamp(x.t / 1000.0) else v_base + make_interval(secs => x.t / 1000.0) end,
         x.lat, x.lng, x.alt, x.speed, x.heading, x.battery
    from jsonb_to_recordset(p_points) as x(t float8, lat float8, lng float8, alt real, speed real, heading real, battery real)
   where x.lat is not null and x.lng is not null and abs(x.lat) <= 90 and abs(x.lng) <= 180 and not (x.lat = 0 and x.lng = 0);

  select * into s from track_stats(null, p_entry);
  update logbook_entries
     set track_points = s.n, distance_m = s.distance_m, max_alt_m = s.max_alt_m, max_home_m = s.max_home_m,
         track_source = coalesce(p_source, track_source), log_meta = coalesce(p_meta, log_meta),
         started_at = coalesce(p_started_at, started_at)
   where id = p_entry;
  return jsonb_build_object('points', s.n, 'distance_m', s.distance_m, 'max_alt_m', s.max_alt_m, 'max_home_m', s.max_home_m);
end; $$;
revoke all on function import_entry_track(uuid, jsonb, text, jsonb, timestamptz) from public;
grant execute on function import_entry_track(uuid, jsonb, text, jsonb, timestamptz) to authenticated;

-- ------------------------------------------- count entry on an aircraft ---
-- Adds a manual/imported flight's duration to the aircraft's hours + flight
-- count (once per entry), so maintenance rules see it. Owner or admin.
create or replace function count_entry_on_aircraft(p_entry uuid, p_aircraft uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare e logbook_entries; a aircraft;
begin
  select * into e from logbook_entries where id = p_entry;
  if e.id is null or e.org_id is distinct from auth_org() then raise exception 'NOT_FOUND'; end if;
  if e.pilot_id is distinct from auth.uid() and not auth_is_admin() then raise exception 'FORBIDDEN'; end if;
  if e.flight_id is not null then raise exception 'ALREADY_FROM_FLIGHT'; end if; -- live flights roll up on completion
  if e.counted_on_aircraft then raise exception 'ALREADY_COUNTED'; end if;
  select * into a from aircraft where id = p_aircraft;
  if a.id is null or a.org_id is distinct from e.org_id then raise exception 'AIRCRAFT_NOT_FOUND'; end if;

  update aircraft set flight_hours = coalesce(flight_hours, 0) + round(coalesce(e.duration_min, 0) / 60.0, 2),
                      flight_count = coalesce(flight_count, 0) + 1, updated_at = now()
   where id = p_aircraft;
  update logbook_entries set counted_on_aircraft = true, aircraft_id = p_aircraft where id = p_entry;
  perform maint_alerts(p_aircraft);
end; $$;
revoke all on function count_entry_on_aircraft(uuid, uuid) from public;
grant execute on function count_entry_on_aircraft(uuid, uuid) to authenticated;
