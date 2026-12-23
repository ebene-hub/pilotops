// Mission planning helpers (Phase 3, migration 0045): forecast + Kp for a
// planned window, no-fly-zone geometry, and the informational risk score.
// Pure functions except the two fetchers; no API keys needed:
//   • Open-Meteo forecast (hourly, 16 days) — https://open-meteo.com
//   • NOAA SWPC planetary Kp (observed + 3-day forecast)
// Decision 2026-12-23: the risk score is a record for the pilot, never a gate
// (no admin approval, no supervisor sign-off).

const R_EARTH = 6371008.8;
export function geoDistM(lat1, lng1, lat2, lng2) {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lng2 - lng1) * r) / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(a)));
}

// ------------------------------------------------------------- weather ----
const wxCache = new Map();   // "lat,lng" (2 dp) → { at, data }
const WX_TTL = 30 * 60e3;

export async function fetchForecast(lat, lng) {
  const key = `${lat.toFixed(2)},${lng.toFixed(2)}`;
  const hit = wxCache.get(key);
  if (hit && Date.now() - hit.at < WX_TTL) return hit.data;
  const url = "https://api.open-meteo.com/v1/forecast?" + new URLSearchParams({
    latitude: lat.toFixed(4), longitude: lng.toFixed(4),
    hourly: "temperature_2m,precipitation_probability,precipitation,weather_code,cloud_cover,visibility,wind_speed_10m,wind_direction_10m,wind_gusts_10m,wind_speed_80m",
    daily: "sunrise,sunset", wind_speed_unit: "ms", timezone: "UTC", timeformat: "unixtime", forecast_days: "16",
  });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Weather service error (${res.status})`);
  const data = await res.json();
  wxCache.set(key, { at: Date.now(), data });
  return data;
}

let kpCache = null;
export async function fetchKp() {
  if (kpCache && Date.now() - kpCache.at < WX_TTL) return kpCache.data;
  const res = await fetch("https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json");
  if (!res.ok) throw new Error(`Kp service error (${res.status})`);
  const raw = await res.json();
  // [{time_tag:"2026-12-16T00:00:00", kp, observed}] — or legacy [[header…], [row…]]
  const rows = Array.isArray(raw?.[0]) ? raw.slice(1).map((r) => ({ time_tag: r[0], kp: Number(r[1]), observed: r[2] })) : raw;
  const data = rows
    .map((r) => ({ t: Date.parse(String(r.time_tag).replace(" ", "T") + (/Z$/.test(r.time_tag) ? "" : "Z")), kp: Number(r.kp), kind: r.observed }))
    .filter((r) => Number.isFinite(r.t) && Number.isFinite(r.kp));
  kpCache = { at: Date.now(), data };
  return data;
}

const WX_CODES = {
  0: "Clear", 1: "Mainly clear", 2: "Partly cloudy", 3: "Overcast", 45: "Fog", 48: "Rime fog",
  51: "Light drizzle", 53: "Drizzle", 55: "Heavy drizzle", 61: "Light rain", 63: "Rain", 65: "Heavy rain",
  66: "Freezing rain", 67: "Freezing rain", 71: "Light snow", 73: "Snow", 75: "Heavy snow", 77: "Snow grains",
  80: "Rain showers", 81: "Rain showers", 82: "Violent showers", 85: "Snow showers", 86: "Snow showers",
  95: "Thunderstorm", 96: "Thunderstorm + hail", 99: "Thunderstorm + hail",
};
export const wxLabel = (c) => WX_CODES[c] ?? "—";
export const isStormCode = (c) => c >= 95;
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
export const compass = (deg) => (deg == null ? "" : COMPASS[Math.round(((deg % 360) + 360) % 360 / 45) % 8]);

// Summarise the forecast over [start, start+duration] (hourly samples that
// overlap the window; at least the hour containing the start).
export function weatherFor(forecast, startMs, durationMin) {
  const h = forecast?.hourly;
  if (!h?.time?.length) return null;
  const endMs = startMs + Math.max(1, durationMin) * 60e3;
  const first = h.time[0] * 1000, last = h.time[h.time.length - 1] * 1000 + 3600e3;
  if (startMs >= last) return { available: false, reason: "beyond", horizonEnd: last };
  if (endMs <= first) return { available: false, reason: "past" };
  const idx = [];
  h.time.forEach((t, i) => { const a = t * 1000, b = a + 3600e3; if (b > startMs && a < endMs) idx.push(i); });
  if (!idx.length) return { available: false, reason: "beyond", horizonEnd: last };
  const pick = (k) => idx.map((i) => h[k]?.[i]).filter((v) => v != null);
  const max = (k) => { const v = pick(k); return v.length ? Math.max(...v) : null; };
  const min = (k) => { const v = pick(k); return v.length ? Math.min(...v) : null; };
  const sum = (k) => pick(k).reduce((s, v) => s + v, 0);
  const codes = pick("weather_code");
  const worst = codes.length ? codes.reduce((w, c) => (c > w ? c : w), codes[0]) : null;
  const iStart = idx[0];

  // Sun: the daylight period nearest the start; the window is "dark" unless it
  // fits entirely inside one sunrise→sunset span (works in any timezone).
  let sunrise = null, sunset = null, dark = null;
  const d = forecast.daily;
  if (d?.sunrise?.length) {
    const spans = d.sunrise.map((sr, j) => [sr * 1000, d.sunset[j] * 1000]).filter(([a, b]) => a && b);
    if (spans.length) {
      const near = spans.reduce((best, sp) => (Math.abs(sp[0] - startMs) < Math.abs(best[0] - startMs) ? sp : best));
      [sunrise, sunset] = near;
      dark = !spans.some(([a, b]) => a <= startMs && endMs <= b);
    }
  }

  return {
    available: true, hours: idx.length,
    windMs: max("wind_speed_10m"), gustMs: max("wind_gusts_10m"), wind80Ms: max("wind_speed_80m"),
    windDir: h.wind_direction_10m?.[iStart] ?? null,
    precipProb: max("precipitation_probability"), precipMm: Math.round(sum("precipitation") * 10) / 10,
    tempMin: min("temperature_2m"), tempMax: max("temperature_2m"),
    visibilityM: min("visibility"), cloud: max("cloud_cover"),
    code: worst, summary: wxLabel(worst), storm: worst != null && isStormCode(worst),
    sunrise, sunset, dark,
  };
}

export function kpFor(series, startMs, durationMin) {
  if (!series?.length) return null;
  const endMs = startMs + Math.max(1, durationMin) * 60e3;
  // Kp is a 3-hour index: a sample at t covers [t, t+3h).
  const hits = series.filter((r) => r.t + 3 * 3600e3 > startMs && r.t < endMs);
  if (!hits.length) {
    const lastT = series[series.length - 1].t + 3 * 3600e3;
    return { available: false, reason: startMs >= lastT ? "beyond" : "none", horizonEnd: lastT };
  }
  const top = hits.reduce((a, b) => (b.kp > a.kp ? b : a));
  return { available: true, kp: Math.round(top.kp * 100) / 100, kind: top.kind, gScale: kpToG(top.kp) };
}
export const kpToG = (kp) => (kp >= 9 ? "G5" : kp >= 8 ? "G4" : kp >= 7 ? "G3" : kp >= 6 ? "G2" : kp >= 5 ? "G1" : null);

// ---------------------------------------------------------------- zones ----
function pointInPolygon(lat, lng, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i], [yj, xj] = poly[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// Metres from a point to segment a–b (local equirectangular; fine for < ~100 km).
function distToSegM(lat, lng, a, b) {
  const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110540;
  const ax = (a[1] - lng) * kx, ay = (a[0] - lat) * ky, bx = (b[1] - lng) * kx, by = (b[0] - lat) * ky;
  const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}
// Edge-to-edge gap between a zone and a site circle; ≤ 0 means they overlap.
export function zoneGapM(zone, lat, lng, radiusM = 0) {
  if (zone.shape === "polygon") {
    const poly = zone.polygon || [];
    if (poly.length < 3) return Infinity;
    if (pointInPolygon(lat, lng, poly)) return -radiusM;
    let d = Infinity;
    for (let i = 0; i < poly.length; i++) d = Math.min(d, distToSegM(lat, lng, poly[i], poly[(i + 1) % poly.length]));
    return d - radiusM;
  }
  return geoDistM(lat, lng, zone.centerLat, zone.centerLng) - Number(zone.radiusM || 0) - radiusM;
}
export function zoneActive(zone, startMs, endMs) {
  const a = zone.activeFrom ? Date.parse(zone.activeFrom) : -Infinity;
  const b = zone.activeTo ? Date.parse(zone.activeTo) : Infinity;
  return a < endMs && b > startMs;
}
// Zones that touch the operating area (or lie within `nearM` of it) during the window.
export function zoneConflicts(zones, { lat, lng, radiusM = 0, startMs, durationMin = 30, altitudeM = null, nearM = 1000 }) {
  if (lat == null || lng == null) return [];
  const endMs = (startMs ?? Date.now()) + durationMin * 60e3;
  return (zones || [])
    .filter((z) => zoneActive(z, startMs ?? Date.now(), endMs))
    .map((z) => {
      const gap = zoneGapM(z, lat, lng, radiusM);
      // Altitude band: operating ceiling below the zone floor clears it.
      const belowFloor = z.floorM != null && altitudeM != null && Number(altitudeM) < Number(z.floorM);
      return { zone: z, gapM: Math.round(gap), overlaps: gap <= 0 && !belowFloor, near: gap > 0 && gap <= nearM, belowFloor };
    })
    .filter((c) => !c.belowFloor && (c.overlaps || c.near))
    .sort((a, b) => a.gapM - b.gapM);
}
export function zoneShape(z, extra = {}) {
  const color = z.kind === "prohibited" ? "#dc2626" : z.kind === "restricted" ? "#ea580c" : "#ca8a04";
  const band = z.floorM != null || z.ceilingM != null ? ` · ${z.floorM ?? 0}–${z.ceilingM ?? "∞"} m` : "";
  const label = `${z.name} (${z.kind})${band}`;
  return z.shape === "polygon"
    ? { type: "polygon", latlngs: z.polygon || [], color, label, dashed: z.kind === "caution", ...extra }
    : { type: "circle", lat: z.centerLat, lng: z.centerLng, radius: Number(z.radiusM || 0), color, label, dashed: z.kind === "caution", ...extra };
}

// ----------------------------------------------------------------- risk ----
// Manual questions the planner answers (true = the hazard applies).
export const RISK_QUESTIONS = [
  { id: "people",    label: "Flying over or near people / a populated area", points: 3 },
  { id: "roads",     label: "Near roads, railways or a busy site entrance", points: 2 },
  { id: "obstacles", label: "Tall structures, wires or towers in the area", points: 2 },
  { id: "rf",        label: "Radio / magnetic interference likely (flare stacks, pylons, metal plant)", points: 2 },
  { id: "water",     label: "Over water or terrain where recovery is hard", points: 1 },
  { id: "newsite",   label: "First time flying this site", points: 1 },
  { id: "landing",   label: "No good alternate landing spot", points: 2 },
];
export const RISK_LEVELS = [
  { id: "low", max: 4, label: "Low", color: "var(--success)" },
  { id: "medium", max: 9, label: "Medium", color: "var(--warning)" },
  { id: "high", max: Infinity, label: "High", color: "var(--danger)" },
];
export const WIND_CAUTION_MS = 8, WIND_LIMIT_MS = 12;   // sustained, at 10 m; gusts use +3 m/s

// Auto factors from the plan, forecast, Kp, zones, pilot documents and aircraft.
export function assessRisk({ answers = {}, wx, kp, conflicts = [], night, bvlos, altitudeM, pilotDocs = [], aircraft, mxState }) {
  const f = [];
  const add = (id, label, points, auto = true) => f.push({ id, label, points, auto });
  if (wx?.available) {
    if (wx.windMs >= WIND_LIMIT_MS || wx.gustMs >= WIND_LIMIT_MS + 3) add("wind", `Wind ${wx.windMs?.toFixed(1)} m/s, gusts ${wx.gustMs?.toFixed(1)} m/s — at or over typical limits`, 4);
    else if (wx.windMs >= WIND_CAUTION_MS || wx.gustMs >= WIND_CAUTION_MS + 3) add("wind", `Wind ${wx.windMs?.toFixed(1)} m/s, gusts ${wx.gustMs?.toFixed(1)} m/s`, 2);
    if (wx.storm) add("storm", `Thunderstorm forecast (${wx.summary})`, 4);
    else if (wx.precipProb >= 60) add("rain", `Rain likely (${wx.precipProb}%)`, 2);
    else if (wx.precipProb >= 30) add("rain", `Chance of rain (${wx.precipProb}%)`, 1);
    if (wx.visibilityM != null && wx.visibilityM < 1500) add("vis", `Low visibility (${Math.round(wx.visibilityM)} m)`, 3);
    else if (wx.visibilityM != null && wx.visibilityM < 5000) add("vis", `Reduced visibility (${(wx.visibilityM / 1000).toFixed(1)} km)`, 1);
    if (wx.tempMax != null && wx.tempMax >= 40) add("heat", `High temperature (${Math.round(wx.tempMax)} °C) — battery limits`, 1);
    if (wx.dark && !night) add("dark", "Window runs outside daylight but isn't marked as a night flight", 2);
  }
  if (kp?.available && kp.kp >= 5) add("kp", `Geomagnetic storm Kp ${kp.kp} (${kp.gScale}) — GNSS may degrade`, kp.kp >= 7 ? 4 : 2);
  else if (kp?.available && kp.kp >= 4) add("kp", `Elevated Kp ${kp.kp} — watch GNSS`, 1);
  if (night) add("night", "Night operation", 2);
  if (bvlos) add("bvlos", "Beyond visual line of sight", 3);
  if (altitudeM != null && Number(altitudeM) > 120) add("alt", `Above 120 m (${altitudeM} m planned)`, 2);
  for (const c of conflicts) {
    const z = c.zone;
    if (c.overlaps) add("zone:" + z.id, `Inside ${z.kind} zone “${z.name}”`, z.kind === "prohibited" ? 6 : z.kind === "restricted" ? 4 : 2);
    else add("zone:" + z.id, `Within ${c.gapM} m of ${z.kind} zone “${z.name}”`, z.kind === "caution" ? 0 : 1);
  }
  const expired = pilotDocs.filter((d) => d.days != null && d.days < 0);
  if (expired.length) add("docs", `Pilot document expired: ${expired.map((d) => d.label).join(", ")}`, 3);
  if (mxState === "overdue") add("mx", `${aircraft || "Aircraft"} has overdue maintenance`, 3);
  else if (mxState === "due_soon") add("mx", `${aircraft || "Aircraft"} maintenance due soon`, 1);
  for (const q of RISK_QUESTIONS) if (answers[q.id]) add(q.id, q.label, q.points, false);

  const factors = f.filter((x) => x.points > 0 || !x.auto);
  const score = factors.reduce((s, x) => s + x.points, 0);
  const level = RISK_LEVELS.find((l) => score <= l.max);
  return { score, level: level.id, levelLabel: level.label, color: level.color, factors };
}

if (typeof window !== "undefined") {
  Object.assign(window, { PoPlanning: { fetchForecast, fetchKp, weatherFor, kpFor, zoneConflicts, zoneShape, assessRisk, geoDistM, wxLabel, compass, RISK_QUESTIONS, RISK_LEVELS } });
}
