// Bootstrap store — loads real data from Supabase and maps it into the exact
// global shapes the views already read (the `data.js` contract). Populating
// `window.*` BEFORE the app mounts keeps the prototype's read pattern intact;
// mutations (Phase 2) write via Supabase and refresh().
import { supabase, PROFILE_COLS } from "./api/supabase.js";

const PALETTE = ["#2563eb", "#0891b2", "#7c3aed", "#16a34a", "#d97706", "#db2777", "#0d9488", "#dc2626", "#94a3b8"];
const colorFor = (id) => PALETTE[Math.abs(hash(id || "")) % PALETTE.length];
function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }
const initialsOf = (name) => (name || "U").split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();

function fmtClock(ms) {
  if (ms < 0) ms = 0;
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return [h, m, sec].map((n) => String(n).padStart(2, "0")).join(":");
}
const hhmm = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");
const dateLabel = (iso) => (iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");

async function safe(promise, fallback) {
  try { const { data, error } = await promise; if (error) throw error; return data ?? fallback; }
  catch (e) { console.warn("[store] load failed:", e?.message || e); return fallback; }
}

// ---- mappers: DB row -> legacy global shape -------------------------------
function mapProfile(p) {
  const roles = (p.member_roles || []).map((mr) => mr.roles?.name).filter(Boolean);
  return {
    id: p.id, shortId: p.short_id || "", name: p.full_name, email: p.email,
    initials: p.initials || initialsOf(p.full_name),
    color: p.color || colorFor(p.id), license: p.license || "",
    role: roles[0] || (p.is_admin ? "Director" : "Member"),
    roles, status: p.status, hours: Number(p.flight_hours || 0), missions: 0,
    isAdmin: p.is_admin, hasCode: !!p.pilot_code_set,
    kycStatus: p.kyc_status || "verified", phone: p.phone || "",
    dob: p.dob || "", govId: p.gov_id || "", licenseClass: p.license_class || "",
    licenseExpiry: p.license_expiry || "", jobTitle: p.job_title || "",
    lastActive: p.last_active ? new Date(p.last_active).getTime() : null,
    joinedAt: p.created_at ? new Date(p.created_at).getTime() : null,
  };
}
function mapStation(s) { return { id: s.id, code: s.code, name: s.name, coords: s.coords, lat: s.lat, lng: s.lng }; }
function mapAircraft(a, batteries) {
  const batt = (batteries || []).filter((b) => b.aircraft_id === a.id);
  const charge = batt.length ? Math.round(batt.reduce((s, b) => s + (b.charge || 0), 0) / batt.length) : 0;
  const serviceIn = a.next_service ? Math.ceil((new Date(a.next_service) - Date.now()) / 86400000) : 0;
  return {
    id: a.code || a.id, dbId: a.id, model: a.model, serial: a.serial, payload: a.payload,
    status: a.status, homeStation: a.home_station, primaryPilot: a.primary_pilot,
    inService: a.in_service, nextService: a.next_service, lastService: a.in_service, serviceIn,
    hours: Number(a.flight_hours || 0), flights: a.flight_count || 0, cycles: a.flight_count || 0, location: "", assignedPilot: "—",
    alert: serviceIn < 0 ? "Service overdue" : null,
    notes: a.notes, battery: charge, batteries: batt.map(mapBattery),
  };
}
function mapBattery(b) {
  return {
    id: b.code || b.id, dbId: b.id, aircraft: b.aircraft_id, capacity: b.capacity_mah,
    cycleRating: b.cycle_rating, maxCycles: b.cycle_rating || 500, cycles: b.cycles || 0,
    health: b.health, charge: b.charge, status: b.status, temp: null,
    lastCharge: b.last_updated_at ? new Date(b.last_updated_at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—",
    lastUpdatedBy: b.last_updated_by, lastUpdated: b.last_updated_at, notes: b.notes,
  };
}
function mapFlight(f, liveSet) {
  const pilot = f.pilot ? mapProfile(f.pilot) : null;
  const uav = f.aircraft ? { id: f.aircraft.code || f.aircraft.id, model: f.aircraft.model, payload: f.aircraft.payload } : null;
  const station = f.station ? mapStation(f.station) : null;
  const started = f.started_at;
  return {
    id: f.code || f.id, dbId: f.id, pilot, uav, station,
    area: f.area, coverageKm: Number(f.coverage_km || 0),
    duration: started ? fmtClock((f.ended_at ? new Date(f.ended_at).getTime() : Date.now()) - new Date(started).getTime()) : "00:00:00",
    started: hhmm(started), status: f.status, altitude: f.altitude || 0,
    speed: null, signal: null, lat: f.cur_lat ?? f.launch_lat, lng: f.cur_lng ?? f.launch_lng,
    // Controller (companion GPS) vs aircraft (DJI FlightHub, via the gateway — 0042).
    controllerLat: f.cur_lat ?? null, controllerLng: f.cur_lng ?? null,
    droneLat: f.drone_lat ?? null, droneLng: f.drone_lng ?? null,
    telemetry: f.telemetry || null, telemetryAt: f.telemetry_at ? new Date(f.telemetry_at).getTime() : null,
    aircraftSerial: f.aircraft?.serial || "",
    emergency: f.emergency, emergencyType: f.emergency_type, justification: f.justification,
    streamStatus: f.stream_status || "offline", streamStartedAt: f.stream_started_at || null,
    shareKey: f.share_key || null, ingestKey: f.ingest_key || null,
    // Track stats (rolled up on completion — 0043) + batteries flown.
    trackPoints: f.track_points || 0, distanceM: f.distance_m != null ? Number(f.distance_m) : null,
    maxAltM: f.max_alt_m != null ? Number(f.max_alt_m) : null, maxHomeM: f.max_home_m != null ? Number(f.max_home_m) : null,
    batteryIds: f.battery_ids || [], startedAt: f.started_at || null, endedAt: f.ended_at || null,
  };
}

// Maintenance due state — mirrors maint_eval() in migration 0043 so the UI and
// the DB alerts agree. Hours/flight rules count from the last completion
// baseline; a day rule is carried in `due`.
export function maintEval(m, acHours, acFlights) {
  const hl = m.intervalHours != null ? (m.lastDoneHours || 0) + m.intervalHours - (acHours || 0) : null;
  const fl = m.intervalFlights != null ? (m.lastDoneFlights || 0) + m.intervalFlights - (acFlights || 0) : null;
  const dl = m.dueDate ? Math.round((new Date(m.dueDate + "T00:00:00") - new Date(new Date().toDateString())) / 86400000) : null;
  let state = "ok";
  if (m.status === "done" || m.status === "cancelled") state = "done";
  else if ((hl != null && hl <= 0) || (fl != null && fl <= 0) || (dl != null && dl < 0)) state = "overdue";
  else if ((hl != null && hl <= Math.min(Math.max(2, m.intervalHours * 0.1), m.intervalHours * 0.25)) ||
           (fl != null && fl <= Math.min(Math.max(1, Math.ceil(m.intervalFlights * 0.1)), Math.floor(m.intervalFlights * 0.25))) ||
           (dl != null && dl <= Math.min(7, Math.max(1, Math.floor((m.intervalDays || 28) / 4))))) state = "due_soon";
  return { state, hoursLeft: hl != null ? Math.round(hl * 10) / 10 : null, flightsLeft: fl, daysLeft: dl };
}
if (typeof window !== "undefined") window.maintEval = maintEval;

// ---- the bootstrap --------------------------------------------------------
export async function bootstrap() {
  const [
    profilesRaw, stations, aircraftRaw, batteriesRaw, maintenanceRaw, stakeholdersRaw,
    flightsRaw, incidentsRaw, reportsRaw, logbookRaw, currenciesRaw, mediaRaw,
    sectorsRaw, coverageRaw, purposesRaw, fieldCfgRaw, rolesRaw, mxLogRaw,
    plansRaw, zonesRaw,
  ] = await Promise.all([
    safe(supabase.from("profiles").select(`${PROFILE_COLS}, member_roles(roles(name))`), []),
    safe(supabase.from("stations").select("*").order("name"), []),
    safe(supabase.from("aircraft").select("*").order("created_at"), []),
    safe(supabase.from("batteries").select("*").order("created_at"), []),
    safe(supabase.from("maintenance").select("*").order("due"), []),
    safe(supabase.from("stakeholders").select("*").order("name"), []),
    safe(supabase.from("flights").select(`*, pilot:pilot_id(${PROFILE_COLS}, member_roles(roles(name))), aircraft:aircraft_id(*), station:station_id(*)`).order("created_at", { ascending: false }), []),
    safe(supabase.from("incidents").select("*, reporter:reporter_id(full_name)").order("created_at", { ascending: false }), []),
    safe(supabase.from("reports").select("*, author:author_id(full_name)").order("created_at", { ascending: false }), []),
    safe(supabase.from("logbook_entries").select("*").order("date", { ascending: false }), []),
    safe(supabase.from("currencies").select("*"), []),
    safe(supabase.from("media").select("*").order("created_at", { ascending: false }), []),
    safe(supabase.from("sectors").select("*"), []),
    safe(supabase.from("coverage_areas").select("*").order("sort"), []),
    safe(supabase.from("purposes").select("*").order("sort"), []),
    safe(supabase.from("form_field_config").select("*"), []),
    safe(supabase.from("roles").select("*").order("name"), []),
    safe(supabase.from("maintenance_log").select("*").order("done_at", { ascending: false }).limit(300), []),
    // Mission planning (0045) — recent past + all future plans.
    safe(supabase.from("mission_plans").select("*").gte("planned_start", new Date(Date.now() - 120 * 86400e3).toISOString()).order("planned_start"), []),
    safe(supabase.from("no_fly_zones").select("*").order("name"), []),
  ]);

  // Crew rosters for currently-live flights (to prevent double-booking crew).
  const crewRaw = await safe(supabase.from("flight_crew").select("flight_id, profile_id, role"), []);

  // Members & invites (invites are admin-RLS — pilots just get []).
  const invitesRaw = await safe(supabase.from("invites").select("*").order("created_at", { ascending: false }), []);

  const profiles = profilesRaw.map(mapProfile);
  const liveSet = new Set(flightsRaw.filter((f) => f.status === "live").map((f) => f.pilot_id));
  const pilots = profiles
    .filter((p) => p.roles.includes("Pilot") || p.roles.includes("Co-pilot") || p.roles.includes("Mission Commander"))
    .map((p) => ({ ...p, status: liveSet.has(p.id) ? "in-flight" : p.status === "active" ? "standby" : p.status }));

  const aircraft = aircraftRaw.map((a) => mapAircraft(a, batteriesRaw));
  const batteries = batteriesRaw.map(mapBattery);

  const flights = flightsRaw.map((f) => mapFlight(f, liveSet));
  const activeFlights = flights.filter((f) => f.status === "live");

  // Real per-flight hours (completed flights) for the live pilot-performance
  // dashboard — duration from started→ended; day/night by launch hour.
  const flightHours = flightsRaw
    .filter((f) => f.started_at && f.ended_at)
    .map((f) => {
      const start = new Date(f.started_at), end = new Date(f.ended_at);
      const h = start.getHours();
      return { date: f.ended_at, minutes: Math.max(0, (end - start) / 60000), night: (h < 6 || h >= 18), pilotId: f.pilot_id };
    });
  // Incident count per flight (real), so completed flights carry their true tally.
  const incidentCountByFlight = {};
  incidentsRaw.forEach((i) => { if (i.flight_id) incidentCountByFlight[i.flight_id] = (incidentCountByFlight[i.flight_id] || 0) + 1; });

  // Completed flights carry the FULL mapped shape (coverageKm, uav, station,
  // altitude, started, duration…) so the post-flight summary has everything it
  // needs. pilot stays a string here for the command palette / reports archive.
  const recentFlights = flightsRaw
    .filter((f) => f.status === "completed" || f.status === "flagged")
    .slice(0, 12)
    .map((f) => ({
      ...mapFlight(f, liveSet),
      pilot: f.pilot?.full_name || "—",
      date: dateLabel(f.ended_at || f.created_at),
      incidents: incidentCountByFlight[f.id] || 0,
      status: f.status,
    }));

  const incidents = incidentsRaw.map((i) => ({
    id: i.code || i.id, dbId: i.id, type: i.type, severity: i.severity, place: i.place,
    reporter: i.reporter?.full_name || "—", date: dateLabel(i.created_at),
    lat: i.lat, lng: i.lng, status: i.status, description: i.description,
    flightId: i.flight_id || null,
  }));

  const reports = reportsRaw.map((r) => ({
    id: r.code || r.id, dbId: r.id, title: r.title, author: r.author?.full_name || "—",
    date: dateLabel(r.created_at), flights: r.flights, incidents: r.incidents, status: r.status, type: r.type,
  }));

  // Readable flight code (FL-####) + pilot name lookups for cross-referencing.
  const flightCodeById = {};
  const flightPilotById = {};
  flightsRaw.forEach((f) => { flightCodeById[f.id] = f.code || (f.id ? f.id.slice(0, 8) : "—"); flightPilotById[f.id] = f.pilot?.full_name || null; });
  const pilotNameById = {};
  profilesRaw.forEach((p) => { pilotNameById[p.id] = p.full_name; });

  // Crew commitments on LIVE flights → used to (a) stop two pilots booking the
  // same crew member and (b) show a co-pilot/crew member they're already on a
  // mission (and block them from starting another).
  const liveFlightsRaw = flightsRaw.filter((f) => f.status === "live");
  const liveFlightById = {};
  liveFlightsRaw.forEach((f) => { liveFlightById[f.id] = f; });
  const crewAssignments = {};   // profileId -> { flightId, code, area, role, picId, picName }
  const liveCrewByFlight = {};  // flightId -> [{ id, role, name }]
  liveFlightsRaw.forEach((f) => {
    const picName = f.pilot?.full_name || pilotNameById[f.pilot_id] || "—";
    liveCrewByFlight[f.id] = [{ id: f.pilot_id, role: "Pilot", name: picName }];
    if (f.pilot_id) crewAssignments[f.pilot_id] = { flightId: f.id, code: f.code || f.id, area: f.area, role: "Pilot", picId: f.pilot_id, picName };
  });
  crewRaw.forEach((c) => {
    const f = liveFlightById[c.flight_id];
    if (!f) return;                                  // crew row for a non-live flight
    const name = pilotNameById[c.profile_id] || "—";
    if (c.role !== "Pilot") (liveCrewByFlight[f.id] = liveCrewByFlight[f.id] || []).push({ id: c.profile_id, role: c.role, name });
    if (!crewAssignments[c.profile_id]) {
      crewAssignments[c.profile_id] = { flightId: f.id, code: f.code || f.id, area: f.area, role: c.role, picId: f.pilot_id, picName: pilotNameById[f.pilot_id] || "—" };
    }
  });

  const media = mediaRaw.map((m) => ({
    id: m.id, shortId: m.id ? m.id.slice(0, 8).toUpperCase() : "", name: m.name, type: m.type, size: m.size, dur: m.duration,
    pilot: pilotNameById[m.pilot_id] || flightPilotById[m.flight_id] || "—",
    flight: m.flight_id ? (flightCodeById[m.flight_id] || "—") : "—", flightId: m.flight_id,
    area: m.area,
    date: dateLabel(m.created_at), createdAt: m.created_at, tags: m.tags || [], starred: m.starred, path: m.storage_path,
  }));

  const sectors = {};
  sectorsRaw.forEach((s) => {
    sectors[s.id] = { label: s.label, units: s.units || {}, incidentTypes: s.incident_types || [], samplePlaces: s.sample_places || [] };
  });
  if (!Object.keys(sectors).length) sectors.generic = { label: "Multi-sector", units: { area: "km²", asset: "asset" }, incidentTypes: [], samplePlaces: [] };

  const fieldConfig = {};
  fieldCfgRaw.forEach((f) => { fieldConfig[f.key] = { type: f.type, options: f.options || [] }; });
  const defaultFieldConfig = {
    coverageArea: fieldConfig.coverageArea || { type: "text", options: [] },
    purpose: fieldConfig.purpose || { type: "dropdown", options: [] },
    flightStation: fieldConfig.flightStation || { type: "dropdown", options: [] },
    uav: fieldConfig.uav || { type: "dropdown", options: [] },
  };

  // Per-flight track stats for the logbook (0043).
  const flightStatsById = {};
  flightsRaw.forEach((f) => {
    flightStatsById[f.id] = {
      distanceM: f.distance_m != null ? Number(f.distance_m) : null, maxAltM: f.max_alt_m != null ? Number(f.max_alt_m) : null,
      maxHomeM: f.max_home_m != null ? Number(f.max_home_m) : null, trackPoints: f.track_points || 0, startedAt: f.started_at,
    };
  });

  // Maintenance with live due state against the aircraft's hours / flights.
  const aircraftByDbId = {};
  aircraft.forEach((a) => { aircraftByDbId[a.dbId] = a; });
  const maintenance = maintenanceRaw.map((m) => {
    const ac = aircraftByDbId[m.aircraft_id];
    const row = {
      id: m.id, aircraftDbId: m.aircraft_id, aircraft: ac?.id || "—", aircraftModel: ac?.model || "",
      type: m.type, dueDate: m.due || null, status: m.status || "scheduled", notes: m.notes || "",
      priority: m.priority || "normal", assigneeId: m.assignee || null, assignee: pilotNameById[m.assignee] || "—",
      intervalHours: m.interval_hours != null ? Number(m.interval_hours) : null,
      intervalFlights: m.interval_flights ?? null, intervalDays: m.interval_days ?? null,
      lastDoneAt: m.last_done_at || null, lastDoneHours: m.last_done_hours != null ? Number(m.last_done_hours) : null,
      lastDoneFlights: m.last_done_flights ?? null, completedAt: m.completed_at || null,
    };
    return { ...row, ...maintEval(row, ac?.hours, ac?.flights) };
  });
  // Surface the worst open maintenance state on each airframe card.
  aircraft.forEach((a) => {
    const open = maintenance.filter((m) => m.aircraftDbId === a.dbId && m.state !== "done");
    const over = open.filter((m) => m.state === "overdue");
    const soon = open.filter((m) => m.state === "due_soon");
    if (over.length) a.alert = `Maintenance overdue: ${over.map((m) => m.type).join(", ")}`;
    else if (!a.alert && soon.length) a.alert = `Maintenance due soon: ${soon.map((m) => m.type).join(", ")}`;
    a.mxOpen = open.length;
  });

  const flightAcById = {};
  flightsRaw.forEach((f) => { if (f.aircraft) flightAcById[f.id] = f.aircraft; });

  const data = {
    SECTORS: sectors,
    PILOTS: pilots,
    FLIGHT_HOURS: flightHours,
    STATIONS: stations.map(mapStation),
    UAVS: aircraft.map((a) => ({ id: a.id, model: a.model, payload: a.payload, battery: a.battery ?? 100 })),
    AIRCRAFT: aircraft,
    BATTERIES: batteries,
    MAINTENANCE: maintenance,
    MAINTENANCE_LOG: mxLogRaw.map((l) => ({
      id: l.id, maintenanceId: l.maintenance_id, aircraftDbId: l.aircraft_id,
      aircraft: aircraftByDbId[l.aircraft_id]?.id || "—", task: l.task, doneAt: l.done_at,
      doneBy: pilotNameById[l.done_by] || "—", hoursAt: l.hours_at != null ? Number(l.hours_at) : null,
      flightsAt: l.flights_at, notes: l.notes || "",
    })),
    MISSION_PLANS: plansRaw.map((m) => ({
      id: m.id, code: m.code, title: m.title, purpose: m.purpose || "", area: m.area || "",
      start: m.planned_start, durationMin: m.duration_min, end: new Date(new Date(m.planned_start).getTime() + m.duration_min * 60000).toISOString(),
      pilotId: m.pilot_id, pilotName: pilotNameById[m.pilot_id] || "—",
      aircraftDbId: m.aircraft_id, aircraft: aircraftByDbId[m.aircraft_id]?.id || "—",
      crewIds: m.crew_ids || [], stationId: m.station_id,
      lat: m.site_lat, lng: m.site_lng, radiusM: m.radius_m != null ? Number(m.radius_m) : null,
      altitudeM: m.altitude_m != null ? Number(m.altitude_m) : null, night: !!m.night, bvlos: !!m.bvlos,
      status: m.status, flightId: m.flight_id, flightCode: m.flight_id ? (flightCodeById[m.flight_id] || null) : null,
      risk: m.risk || {}, riskScore: m.risk_score, riskLevel: m.risk_level, weather: m.weather || null,
      notes: m.notes || "", createdBy: m.created_by, createdByName: pilotNameById[m.created_by] || "—", updatedAt: m.updated_at,
    })),
    NO_FLY_ZONES: zonesRaw.map((z) => ({
      id: z.id, name: z.name, kind: z.kind, shape: z.shape,
      centerLat: z.center_lat, centerLng: z.center_lng, radiusM: z.radius_m != null ? Number(z.radius_m) : null,
      polygon: z.polygon || null, floorM: z.floor_m != null ? Number(z.floor_m) : null, ceilingM: z.ceiling_m != null ? Number(z.ceiling_m) : null,
      activeFrom: z.active_from, activeTo: z.active_to, notes: z.notes || "",
    })),
    STAKEHOLDERS: stakeholdersRaw.map((s) => ({ id: s.id, name: s.name, email: s.email, role: s.role, notify: s.notify || [], avatar: s.avatar || colorFor(s.id) })),
    ACTIVE_FLIGHTS: activeFlights,
    RECENT_FLIGHTS: recentFlights,
    CREW_ASSIGNMENTS: crewAssignments,
    LIVE_CREW_BY_FLIGHT: liveCrewByFlight,
    INCIDENTS: incidents,
    REPORTS_ARCHIVE: reports,
    MEDIA_LIBRARY: media,
    LOGBOOK_ENTRIES: logbookRaw.map((l) => {
      const dur = Number(l.duration_min || 0);
      // Aircraft ID + type for the printed logbook: live flights store only the
      // model on the entry; manual entries store the code (or free text).
      const fAc = l.flight_id ? flightAcById[l.flight_id] : null;
      const ac = (l.aircraft_id && aircraftByDbId[l.aircraft_id]) || (fAc && aircraftByDbId[fAc.id]) || aircraft.find((a) => a.id === l.aircraft_type) || null;
      return {
        aircraftCode: ac?.id || fAc?.code || "", aircraftModel: ac?.model || fAc?.model || l.aircraft_type || "",
        id: l.id,
        flightCode: l.flight_id ? (flightCodeById[l.flight_id] || l.flight_id.slice(0, 8)) : "—",
        flightId: l.flight_id,
        pilotId: l.pilot_id, pilotName: pilotNameById[l.pilot_id] || "—",
        date: l.date, aircraft: l.aircraft_type, model: l.aircraft_type,
        area: l.notes || "", role: "PIC", duration: dur, day: l.night ? 0 : dur, night: l.night ? dur : 0,
        bvlos: l.bvlos ? dur : 0, vlos: l.bvlos ? 0 : dur, ldgs: 1, mode: l.conditions || "Auto", notes: l.notes,
        logPath: l.log_path || null, logName: l.log_name || null, logSize: l.log_size || null,
        // Track stats: an imported log on the entry (0044) wins, else the live flight's (0043).
        distanceM: l.track_points ? Number(l.distance_m) : (flightStatsById[l.flight_id]?.distanceM ?? null),
        maxAltM: l.track_points ? (l.max_alt_m != null ? Number(l.max_alt_m) : null) : (flightStatsById[l.flight_id]?.maxAltM ?? null),
        maxHomeM: l.track_points ? Number(l.max_home_m) : (flightStatsById[l.flight_id]?.maxHomeM ?? null),
        trackPoints: l.track_points || flightStatsById[l.flight_id]?.trackPoints || 0,
        trackOn: l.track_points ? "entry" : flightStatsById[l.flight_id]?.trackPoints ? "flight" : null,
        trackSource: l.track_source || (flightStatsById[l.flight_id]?.trackPoints ? "DJI FlightHub 2 (live)" : null),
        logMeta: l.log_meta || null, aircraftDbId: l.aircraft_id || null, countedOnAircraft: !!l.counted_on_aircraft,
        startedAt: l.started_at || flightStatsById[l.flight_id]?.startedAt || null,
        time: (l.started_at || flightStatsById[l.flight_id]?.startedAt) ? new Date(l.started_at || flightStatsById[l.flight_id].startedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "",
      };
    }),
    CURRENCIES: currenciesRaw.map((c) => {
      // Whole days until expiry (matches the DB alert: expires_at - current_date).
      const days = c.expires_at ? Math.round((new Date(c.expires_at + "T00:00:00") - new Date(new Date().toDateString())) / 86400000) : null;
      return { id: c.id, pilotId: c.pilot_id, pilotName: pilotNameById[c.pilot_id] || "—",
        label: c.title || c.type, kind: c.type, title: c.title || "", docNumber: c.doc_number || "",
        issuedOn: c.issued_on || "", expiresOn: c.expires_at || "", expires: c.expires_at || "—", days,
        filePath: c.file_path || null, fileName: c.file_name || null, notes: c.notes || "",
        status: days == null ? "valid" : days < 0 ? "expired" : days <= 30 ? "warn" : "valid",
        note: [c.doc_number ? "No. " + c.doc_number : "", c.issued_on ? "Issued " + c.issued_on : ""].filter(Boolean).join(" · ") };
    }),
    TEAM_ROSTER: profiles.map((p) => ({ id: p.id, shortId: p.shortId, name: p.name, role: p.role, roles: p.roles, initials: p.initials, color: p.color, license: p.license, email: p.email, hasCode: p.hasCode, status: p.status, hours: p.hours, kycStatus: p.kycStatus, phone: p.phone, dob: p.dob, govId: p.govId, licenseClass: p.licenseClass, licenseExpiry: p.licenseExpiry, jobTitle: p.jobTitle })),
    TEAM_ROLES: rolesRaw.map((r) => r.name),
    ALL_ROLES: rolesRaw.map((r) => ({ id: r.id, name: r.name, description: r.description, permissions: r.permissions || [] })),
    COVERAGE_AREA_LIBRARY: coverageRaw.map((c) => c.name),
    PURPOSE_LIBRARY: purposesRaw.map((p) => p.name),
    DEFAULT_FIELD_CONFIG: defaultFieldConfig,
    CHAT_MESSAGES: [],
    // analytics placeholders (computed views were removed from this app)
    HOTSPOTS: [], TS_INCIDENTS: [], TS_PREDICTION: [], BAR_BY_TYPE: [], PIE_BY_SEVERITY: [],
  };

  Object.assign(window, data);
  window.__poData = data;

  // Members & invites caches for the admin Members view + invites-store helpers.
  window.__poMembers = profiles.map((p) => ({
    id: p.id, shortId: p.shortId, name: p.name, email: p.email, initials: p.initials, color: p.color,
    roles: p.roles.length ? p.roles : (p.isAdmin ? ["Director"] : ["Member"]),
    primaryRole: p.role, status: p.status, license: p.license, hasCode: p.hasCode,
    kycStatus: p.kycStatus, phone: p.phone, dob: p.dob, govId: p.govId,
    licenseClass: p.licenseClass, licenseExpiry: p.licenseExpiry, jobTitle: p.jobTitle,
    joinedAt: p.joinedAt, lastActive: p.lastActive,
  }));
  window.__poInvites = invitesRaw.map((i) => ({
    token: i.token, email: i.email, roles: i.roles || [],
    invitedByName: i.invited_by_name, status: i.status, message: i.message,
    sentAt: i.created_at ? new Date(i.created_at).getTime() : Date.now(),
    expiresAt: i.expires_at ? new Date(i.expires_at).getTime() : Date.now(),
    openedAt: i.opened_at ? new Date(i.opened_at).getTime() : null,
    acceptedAt: i.accepted_at ? new Date(i.accepted_at).getTime() : null,
  }));

  return data;
}

// Re-run the bootstrap and refresh the globals (used after mutations / realtime).
export async function refresh() {
  const data = await bootstrap();
  window.dispatchEvent(new CustomEvent("po:data"));
  return data;
}
if (typeof window !== "undefined") window.__poRefresh = refresh;
