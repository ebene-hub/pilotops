-- 0042_drone_telemetry.sql
-- Live drone position + telemetry from DJI FlightHub 2, written by the
-- stream-gateway (service_role) while a flight is live. The flight's aircraft is
-- matched to a FlightHub drone by aircraft.serial = drone SN.
--   cur_lat/cur_lng   — the CONTROLLER (GGIS UAV Companion GPS), unchanged
--   drone_lat/lng     — the AIRCRAFT (FlightHub device state)
--   telemetry         — normalized snapshot (alt, speed, battery, heading, …)
--   telemetry_at      — when the gateway last received a device state

alter table flights
  add column if not exists drone_lat    double precision,
  add column if not exists drone_lng    double precision,
  add column if not exists telemetry    jsonb,
  add column if not exists telemetry_at timestamptz;

grant select, update on flights to service_role;
