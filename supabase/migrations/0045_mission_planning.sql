-- 0045 — Logbook & compliance Phase 3: mission planning.
--
--   1. mission_plans  — planned missions for the ops calendar: when, who, which
--                        aircraft, where (site + radius), and an informational risk
--                        assessment (score + answers + weather snapshot).
--                        Decision 2026-12-23: NO admin approval and NO supervisor
--                        sign-off — any member can plan; the risk score is a record,
--                        not a gate.
--   2. no_fly_zones   — per-org restricted / caution areas (circle or polygon),
--                        optional altitude band and active window. Admins manage;
--                        everyone in the org sees them on maps and in plan checks.
--   3. link_plan_flight() — when a planned mission is started from Start mission,
--                        the live flight is linked and the plan marked flown.
--   4. run_compliance_alerts() — also posts a "mission in the next 24 h" reminder.
-- Idempotent.

-- ------------------------------------------------------------ mission_plans --
create table if not exists mission_plans (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid references organizations(id) on delete cascade,
  code          text,
  title         text not null check (length(trim(title)) > 0),
  purpose       text,
  area          text,
  planned_start timestamptz not null,
  duration_min  int not null default 30 check (duration_min between 1 and 1440),
  pilot_id      uuid references profiles(id) on delete set null,
  aircraft_id   uuid references aircraft(id) on delete set null,
  crew_ids      uuid[] not null default '{}',
  station_id    uuid references stations(id) on delete set null,
  site_lat      double precision check (site_lat between -90 and 90),
  site_lng      double precision check (site_lng between -180 and 180),
  radius_m      numeric check (radius_m is null or radius_m between 10 and 100000),
  altitude_m    numeric check (altitude_m is null or altitude_m between 0 and 10000),
  night         boolean not null default false,
  bvlos         boolean not null default false,
  status        text not null default 'planned' check (status in ('planned', 'flown', 'cancelled')),
  flight_id     uuid references flights(id) on delete set null,
  risk          jsonb not null default '{}'::jsonb,   -- { answers:{id:bool}, factors:[{id,label,points,auto}] }
  risk_score    int,
  risk_level    text check (risk_level is null or risk_level in ('low', 'medium', 'high')),
  weather       jsonb,                                -- forecast snapshot when assessed
  notes         text,
  created_by    uuid references profiles(id) on delete set null default auth.uid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists mission_plans_start on mission_plans(org_id, planned_start);
create index if not exists mission_plans_pilot on mission_plans(pilot_id, planned_start);

drop trigger if exists trg_org_id on mission_plans;
create trigger trg_org_id before insert on mission_plans for each row execute function set_org_id();
drop trigger if exists trg_mission_plans_updated on mission_plans;
create trigger trg_mission_plans_updated before update on mission_plans
  for each row execute function set_updated_at();

-- Readable code, e.g. MP-261224-3F9A.
create or replace function mission_plan_code()
returns trigger language plpgsql as $$
begin
  if new.code is null or new.code = '' then
    new.code := 'MP-' || to_char(new.planned_start at time zone 'UTC', 'YYMMDD') || '-' ||
                upper(left(replace(new.id::text, '-', ''), 4));
  end if;
  return new;
end; $$;
drop trigger if exists trg_mission_plan_code on mission_plans;
create trigger trg_mission_plan_code before insert on mission_plans
  for each row execute function mission_plan_code();

alter table mission_plans enable row level security;
drop policy if exists plans_read on mission_plans;
create policy plans_read on mission_plans for select to authenticated using (true);
-- Any member can plan (no approval step).
drop policy if exists plans_insert on mission_plans;
create policy plans_insert on mission_plans for insert to authenticated
  with check (created_by = auth.uid());
-- The planner, the assigned pilot, or an admin can edit / cancel / delete.
drop policy if exists plans_update on mission_plans;
create policy plans_update on mission_plans for update to authenticated
  using (created_by = auth.uid() or pilot_id = auth.uid() or auth_is_admin())
  with check (created_by = auth.uid() or pilot_id = auth.uid() or auth_is_admin());
drop policy if exists plans_delete on mission_plans;
create policy plans_delete on mission_plans for delete to authenticated
  using (created_by = auth.uid() or pilot_id = auth.uid() or auth_is_admin());
drop policy if exists org_isolate on mission_plans;
create policy org_isolate on mission_plans as restrictive to authenticated
  using (org_id = auth_org()) with check (org_id = auth_org());
grant select, insert, update, delete on mission_plans to authenticated;

-- ------------------------------------------------------------- no_fly_zones --
create table if not exists no_fly_zones (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid references organizations(id) on delete cascade,
  name        text not null check (length(trim(name)) > 0),
  kind        text not null default 'restricted' check (kind in ('prohibited', 'restricted', 'caution')),
  shape       text not null default 'circle' check (shape in ('circle', 'polygon')),
  center_lat  double precision check (center_lat between -90 and 90),
  center_lng  double precision check (center_lng between -180 and 180),
  radius_m    numeric check (radius_m is null or radius_m between 10 and 200000),
  polygon     jsonb,            -- [[lat,lng], …] when shape = 'polygon'
  floor_m     numeric,          -- optional altitude band (m AGL); null = surface / unlimited
  ceiling_m   numeric,
  active_from timestamptz,      -- null = always active
  active_to   timestamptz,
  notes       text,
  created_by  uuid references profiles(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint no_fly_zone_shape_chk check (
    (shape = 'circle'  and center_lat is not null and center_lng is not null and radius_m is not null) or
    (shape = 'polygon' and jsonb_typeof(polygon) = 'array' and jsonb_array_length(polygon) >= 3)),
  constraint no_fly_zone_window_chk check (active_to is null or active_from is null or active_to > active_from)
);
drop trigger if exists trg_org_id on no_fly_zones;
create trigger trg_org_id before insert on no_fly_zones for each row execute function set_org_id();
drop trigger if exists trg_no_fly_zones_updated on no_fly_zones;
create trigger trg_no_fly_zones_updated before update on no_fly_zones
  for each row execute function set_updated_at();

alter table no_fly_zones enable row level security;
drop policy if exists zones_read on no_fly_zones;
create policy zones_read on no_fly_zones for select to authenticated using (true);
drop policy if exists zones_admin on no_fly_zones;
create policy zones_admin on no_fly_zones for all to authenticated
  using (auth_is_admin()) with check (auth_is_admin());
drop policy if exists org_isolate on no_fly_zones;
create policy org_isolate on no_fly_zones as restrictive to authenticated
  using (org_id = auth_org()) with check (org_id = auth_org());
grant select, insert, update, delete on no_fly_zones to authenticated;

-- ---------------------------------------------------------- link plan→flight --
-- Called right after Start mission creates the live flight from a plan. Only the
-- flight's own pilot can link it, and only within the same org.
create or replace function link_plan_flight(p_plan uuid, p_flight uuid)
returns void language plpgsql security definer set search_path = public as $$
declare p mission_plans%rowtype; f flights%rowtype;
begin
  select * into p from mission_plans where id = p_plan for update;
  select * into f from flights where id = p_flight;
  if p.id is null or f.id is null then raise exception 'NOT_FOUND'; end if;
  if p.org_id is distinct from auth_org() or f.org_id is distinct from p.org_id then raise exception 'FORBIDDEN'; end if;
  if f.pilot_id is distinct from auth.uid() and not auth_is_admin() then raise exception 'FORBIDDEN'; end if;
  if p.status = 'cancelled' then raise exception 'PLAN_CANCELLED'; end if;
  if p.flight_id is not null and p.flight_id <> p_flight then raise exception 'ALREADY_FLOWN'; end if;
  update mission_plans set status = 'flown', flight_id = p_flight where id = p_plan;
end; $$;
revoke all on function link_plan_flight(uuid, uuid) from public, anon;
grant execute on function link_plan_flight(uuid, uuid) to authenticated;

-- ------------------------------------------------- hourly sweep + reminders --
-- Same as 0043, plus a one-off "mission in the next 24 h" reminder per plan
-- (re-sent only if the plan is moved to a new time).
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

  insert into notifications (type, payload, org_id, dedupe_key)
  select 'mission_upcoming',
         jsonb_build_object('plan', mp.id, 'code', mp.code, 'title', mp.title, 'pilot', pr.full_name,
                            'aircraft', coalesce(ac.code, ac.model), 'start', mp.planned_start,
                            'risk_level', mp.risk_level),
         mp.org_id,
         'plan:' || mp.id || ':' || extract(epoch from mp.planned_start)::bigint
    from mission_plans mp
    left join profiles pr on pr.id = mp.pilot_id
    left join aircraft ac on ac.id = mp.aircraft_id
   where mp.status = 'planned' and mp.planned_start > now() and mp.planned_start <= now() + interval '24 hours'
  on conflict (dedupe_key) where dedupe_key is not null do nothing;
  get diagnostics k = row_count; n := n + k;
  return n;
end; $$;
revoke all on function run_compliance_alerts() from public, anon, authenticated;
grant execute on function run_compliance_alerts() to service_role;
