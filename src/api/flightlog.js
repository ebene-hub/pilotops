// Pilot Ops — flight-log parsers (Phase 2, migration 0044).
//
// Turns a raw flight log into a normalized track so a flight flown outside Pilot
// Ops (another controller, an older mission) gets the same trace / replay / stats
// as a live FlightHub flight. Pure JS, no DOM — runs in a Web Worker (see
// flightlog-worker.js) and in Node for tests.
//
//   parseFlightLog(arrayBuffer, fileName) → {
//     format, startTime (ms epoch | null), durationS, points: [{ t, lat, lng, alt, speed, heading, battery }],
//     stats: { distanceM, maxAltM, maxHomeM }, meta: { vehicle, firmware, … }, warnings: []
//   }
//   t = ms since epoch when the log carries real time, else ms since log start.
//   alt = metres above the first fix (take-off), like DJI's relative height.
//
// Supported: ArduPilot DataFlash .bin / .log (text), PX4 .ulg, MAVLink .tlog,
// DJI CSV exports (Airdata, PhantomHelp/FlightReader, Litchi, DJI Fly CSV
// tools), GPX. Native DJI .txt logs (v13+) are encrypted → a clear error.

export const FLIGHTLOG_EXT = [".bin", ".log", ".tlog", ".ulg", ".csv", ".gpx"];
export const MAX_TRACK_POINTS = 5000;

export class FlightLogError extends Error {}

const GPS_EPOCH_MS = Date.UTC(1980, 0, 6);
const GPS_LEAP_S = 18; // GPS − UTC since 2017
const deg = (r) => (r * 180) / Math.PI;
const okFix = (lat, lng) => lat != null && lng != null && isFinite(lat) && isFinite(lng) && !(lat === 0 && lng === 0) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

export function geoDistM(lat1, lng1, lat2, lng2) {
  const R = 6371008.8, r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lng2 - lng1) * r) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// ------------------------------------------------------------- dispatch ----
export function parseFlightLog(buf, fileName = "") {
  const name = fileName.toLowerCase();
  const u8 = new Uint8Array(buf);
  const head = new TextDecoder("latin1").decode(u8.subarray(0, Math.min(u8.length, 4096)));
  let res;
  if (u8[0] === 0x55 && u8[1] === 0x4c && u8[2] === 0x6f && u8[3] === 0x67) res = parseULog(u8);           // "ULog"
  else if (u8[0] === 0xa3 && u8[1] === 0x95) res = parseDataFlashBin(u8);
  else if (name.endsWith(".tlog")) res = parseTlog(u8);
  else if (/<gpx[\s>]/i.test(head)) res = parseGPX(new TextDecoder().decode(u8));
  else if (/^\s*FMT\s*,/m.test(head)) res = parseDataFlashText(new TextDecoder().decode(u8));
  else if (name.endsWith(".csv") || /latitude|OSD\./i.test(head.split("\n")[0] || "")) res = parseCSV(new TextDecoder().decode(u8));
  else if (name.endsWith(".txt") && /dji/i.test(name + head.slice(0, 200))) {
    throw new FlightLogError("This is a native DJI .txt flight record. Since app v13 these are encrypted — export it to CSV first (e.g. airdata.com or phantomhelp.com/logviewer) and import the CSV.");
  } else if (name.endsWith(".txt")) {
    throw new FlightLogError("Unrecognised .txt log. If this is a DJI flight record, export it to CSV (airdata.com or phantomhelp.com/logviewer) and import the CSV.");
  } else throw new FlightLogError("Unrecognised log format. Supported: ArduPilot .bin/.log, PX4 .ulg, MAVLink .tlog, DJI CSV exports and GPX.");
  return finalize(res);
}

// Clean, de-jitter, make alt relative to take-off, thin, and compute stats.
function finalize(r) {
  const warnings = r.warnings || [];
  let pts = (r.points || []).filter((p) => okFix(p.lat, p.lng) && isFinite(p.t)).sort((a, b) => a.t - b.t);
  if (!pts.length) throw new FlightLogError("No GPS positions found in this log (the vehicle may never have had a GPS fix).");

  // Altitude relative to the first fix unless the parser already gave relative.
  if (!r.altIsRelative) {
    const base = pts.find((p) => p.alt != null)?.alt;
    if (base != null) pts = pts.map((p) => ({ ...p, alt: p.alt != null ? p.alt - base : null }));
  }
  // No clock in the log → times are ms since the first fix (the caller anchors
  // them on the entry's date + start time).
  if (!r.timesAbsolute) {
    const t0 = pts[0].t;
    pts = pts.map((p) => ({ ...p, t: p.t - t0 }));
  }
  // ≤ 1 point per second, then cap the count.
  const thin = [];
  for (const p of pts) if (!thin.length || p.t - thin[thin.length - 1].t >= 1000) thin.push(p);
  if (thin[thin.length - 1] !== pts[pts.length - 1]) thin.push(pts[pts.length - 1]);
  let out = thin;
  if (out.length > MAX_TRACK_POINTS) {
    const step = out.length / MAX_TRACK_POINTS;
    out = Array.from({ length: MAX_TRACK_POINTS }, (_, i) => out[Math.floor(i * step)]);
    out[out.length - 1] = thin[thin.length - 1];
  }
  const round = (v, d) => (v == null || !isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
  out = out.map((p) => ({ t: Math.round(p.t), lat: round(p.lat, 7), lng: round(p.lng, 7), alt: round(p.alt, 1), speed: round(p.speed, 2), heading: round(p.heading, 1), battery: round(p.battery, 0) }));

  const stats = trackStats(out);
  const durationS = (out[out.length - 1].t - out[0].t) / 1000;
  return {
    format: r.format, startTime: r.timesAbsolute ? out[0].t : null, durationS,
    points: out, stats, meta: r.meta || {}, warnings, absoluteTime: !!r.timesAbsolute,
  };
}

// Same rules as SQL flight_complete_rollup (0043): drop jumps > 40 m/s + 50 m.
export function trackStats(pts) {
  let dist = 0, maxAlt = null, maxHome = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.alt != null) maxAlt = maxAlt == null ? p.alt : Math.max(maxAlt, p.alt);
    maxHome = Math.max(maxHome, geoDistM(pts[0].lat, pts[0].lng, p.lat, p.lng));
    if (i) {
      const q = pts[i - 1], seg = geoDistM(q.lat, q.lng, p.lat, p.lng);
      if (seg <= 50 + 40 * Math.max(1, (p.t - q.t) / 1000)) dist += seg;
    }
  }
  return { distanceM: Math.round(dist), maxAltM: maxAlt != null ? Math.round(maxAlt * 10) / 10 : null, maxHomeM: Math.round(maxHome) };
}

// -------------------------------------------------- ArduPilot DataFlash ---
const DF_SIZES = { a: 64, b: 1, B: 1, h: 2, H: 2, i: 4, I: 4, f: 4, d: 8, n: 4, N: 16, Z: 64, c: 2, C: 2, e: 4, E: 4, L: 4, M: 1, q: 8, Q: 8 };

function dfReadField(dv, u8, off, ch) {
  switch (ch) {
    case "b": return dv.getInt8(off);
    case "B": case "M": return dv.getUint8(off);
    case "h": return dv.getInt16(off, true);
    case "H": return dv.getUint16(off, true);
    case "i": return dv.getInt32(off, true);
    case "I": return dv.getUint32(off, true);
    case "f": return dv.getFloat32(off, true);
    case "d": return dv.getFloat64(off, true);
    case "c": return dv.getInt16(off, true) / 100;
    case "C": return dv.getUint16(off, true) / 100;
    case "e": return dv.getInt32(off, true) / 100;
    case "E": return dv.getUint32(off, true) / 100;
    case "L": return dv.getInt32(off, true) / 1e7;
    case "q": return Number(dv.getBigInt64(off, true));
    case "Q": return Number(dv.getBigUint64(off, true));
    case "n": case "N": case "Z": {
      const n = DF_SIZES[ch]; let s = "";
      for (let k = 0; k < n && u8[off + k]; k++) s += String.fromCharCode(u8[off + k]);
      return s;
    }
    default: return null; // 'a' arrays — not needed
  }
}

function parseDataFlashBin(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const fmts = { 128: { name: "FMT", len: 89, format: "BBnNZ", cols: ["Type", "Length", "Name", "Format", "Columns"] } };
  const want = new Set(["GPS", "BAT", "VER", "MSG", "POS"]);
  const acc = newDfAcc();
  let off = 0, bad = 0;
  while (off + 3 <= u8.length) {
    if (u8[off] !== 0xa3 || u8[off + 1] !== 0x95) { off++; bad++; continue; }
    const type = u8[off + 2], f = fmts[type];
    if (!f) { off++; bad++; continue; }
    if (off + f.len > u8.length) break;
    if (type === 128) {
      const t = u8[off + 3], len = u8[off + 4];
      const nm = dfReadField(dv, u8, off + 5, "n"), fmt = dfReadField(dv, u8, off + 9, "N"), cols = dfReadField(dv, u8, off + 25, "Z");
      fmts[t] = { name: nm, len, format: fmt, cols: cols.split(",") };
    } else if (want.has(f.name)) {
      const m = {}; let p = off + 3;
      for (let k = 0; k < f.format.length; k++) {
        const ch = f.format[k];
        m[f.cols[k]] = dfReadField(dv, u8, p, ch);
        p += DF_SIZES[ch] || 0;
      }
      dfMessage(acc, f.name, m);
    }
    off += f.len;
  }
  return dfFinish(acc, "ArduPilot DataFlash (.bin)");
}

function parseDataFlashText(text) {
  const acc = newDfAcc();
  const fmts = {};
  for (const line of text.split(/\r?\n/)) {
    const parts = line.split(",").map((s) => s.trim());
    const name = parts[0];
    if (name === "FMT" && parts.length >= 6) { fmts[parts[3]] = { format: parts[4], cols: parts.slice(5) }; continue; }
    const f = fmts[name];
    if (!f || !["GPS", "BAT", "VER", "MSG", "POS"].includes(name)) continue;
    const m = {};
    f.cols.forEach((c, k) => { const v = parts[k + 1]; m[c] = "nNZ".includes(f.format[k]) ? v : Number(v); });
    dfMessage(acc, name, m);
  }
  return dfFinish(acc, "ArduPilot DataFlash (.log)");
}

function newDfAcc() { return { gps: [], bat: [], meta: {}, timeOffsetMs: null }; }
function dfMessage(acc, name, m) {
  if (name === "GPS") {
    if ((m.I ?? m.Instance ?? 0) !== 0) return;
    if ((m.Status ?? 3) < 3) return;
    const tUS = m.TimeUS ?? (m.TimeMS != null ? m.TimeMS * 1000 : null);
    if (tUS == null) return;
    if (acc.timeOffsetMs == null && m.GWk > 0 && m.GMS != null) {
      const utc = GPS_EPOCH_MS + m.GWk * 604800000 + m.GMS - GPS_LEAP_S * 1000;
      acc.timeOffsetMs = utc - tUS / 1000;
    }
    acc.gps.push({ t: tUS / 1000, lat: m.Lat, lng: m.Lng ?? m.Lon, alt: m.Alt, speed: m.Spd, heading: m.GCrs });
  } else if (name === "BAT") {
    if ((m.Inst ?? m.Instance ?? 0) !== 0) return;
    if (m.RemPct != null && m.TimeUS != null) acc.bat.push({ t: m.TimeUS / 1000, v: m.RemPct });
  } else if (name === "MSG" && typeof m.Message === "string" && !acc.meta.firmware && /^(Ardu|Rover|APM)/i.test(m.Message)) {
    acc.meta.firmware = m.Message; acc.meta.vehicle = m.Message.split(" ")[0];
  }
}
function dfFinish(acc, format) {
  attachBattery(acc.gps, acc.bat);
  const pts = acc.gps.map((p) => ({ ...p, t: acc.timeOffsetMs != null ? p.t + acc.timeOffsetMs : p.t }));
  return { format, points: pts, timesAbsolute: acc.timeOffsetMs != null, meta: acc.meta,
           warnings: acc.timeOffsetMs == null ? ["The log has no GPS time — set the date and start time by hand."] : [] };
}

// Nearest-earlier battery % for each point (both arrays time-sorted).
function attachBattery(pts, bat) {
  if (!bat.length) return;
  let j = 0;
  for (const p of pts) {
    while (j + 1 < bat.length && bat[j + 1].t <= p.t) j++;
    if (bat[j].t <= p.t + 2000) p.battery = bat[j].v;
  }
}

// ------------------------------------------------------------- PX4 ULog ---
const ULOG_TYPES = { int8_t: 1, uint8_t: 1, int16_t: 2, uint16_t: 2, int32_t: 4, uint32_t: 4, int64_t: 8, uint64_t: 8, float: 4, double: 8, bool: 1, char: 1 };

function parseULog(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const td = new TextDecoder();
  const formats = {};   // name → [{ type, name, count }]
  const subs = {};      // msg_id → { name, multi }
  const wanted = { vehicle_gps_position: [], sensor_gps: [], vehicle_global_position: [], battery_status: [] };
  const meta = {};
  let off = 16; // after the 16-byte file header; appended data is read linearly too
  while (off + 3 <= u8.length) {
    const size = dv.getUint16(off, true), type = u8[off + 2];
    const body = off + 3;
    if (body + size > u8.length) break;
    if (type === 0x46) { // 'F' format
      const s = td.decode(u8.subarray(body, body + size));
      const [name, fields] = s.split(":");
      formats[name] = fields.split(";").filter(Boolean).map((f) => {
        const [t, n] = f.trim().split(/\s+/);
        const m = t.match(/^(.+?)(?:\[(\d+)\])?$/);
        return { type: m[1], count: m[2] ? +m[2] : 0, name: n };
      });
    } else if (type === 0x41) { // 'A' add logged message
      const multi = u8[body], id = dv.getUint16(body + 1, true);
      subs[id] = { name: td.decode(u8.subarray(body + 3, body + size)), multi };
    } else if (type === 0x44) { // 'D' data
      const id = dv.getUint16(body, true), sub = subs[id];
      if (sub && wanted[sub.name] && sub.multi === 0) {
        const rec = {};
        ulogDecode(dv, u8, body + 2, sub.name, formats, rec, "");
        wanted[sub.name].push(rec);
      }
    } else if (type === 0x49) { // 'I' info
      const klen = u8[body];
      const key = td.decode(u8.subarray(body + 1, body + 1 + klen));
      const [keyType, keyName] = key.split(" ");
      if (keyName === "sys_name" || keyName === "ver_hw") {
        meta[keyName] = td.decode(u8.subarray(body + 1 + klen, body + size)).replace(/\0+$/, "");
      } else if (keyName === "ver_sw_release" && keyType === "uint32_t") {
        // 0xMMmmppTT → major.minor.patch (TT = release type)
        const v = dv.getUint32(body + 1 + klen, true);
        meta.ver_sw_release = `${(v >>> 24) & 0xff}.${(v >>> 16) & 0xff}.${(v >>> 8) & 0xff}`;
      }
    }
    off = body + size;
  }
  // Prefer raw GPS; fall back to the estimator's global position (lat/lon in degrees).
  const gps = wanted.vehicle_gps_position.length ? wanted.vehicle_gps_position
    : wanted.sensor_gps.length ? wanted.sensor_gps
    : wanted.vehicle_global_position.map((g) => ({ timestamp: g.timestamp, latitude_deg: g.lat, longitude_deg: g.lon, altitude_msl_m: g.alt, fix_type: 3 }));
  if (!gps.length) throw new FlightLogError("This PX4 log has no GPS position (vehicle_gps_position / sensor_gps / vehicle_global_position) — e.g. an indoor or bench log.");
  let offsetMs = null;
  const pts = [];
  for (const g of gps) {
    if ((g.fix_type ?? 3) < 3) continue;
    // Older logs: int32 lat/lon (1e-7) + alt (mm). Newer: double degrees + alt (m).
    const lat = g.latitude_deg ?? (Number.isInteger(g.lat) && Math.abs(g.lat) > 1000 ? g.lat / 1e7 : g.lat);
    const lng = g.longitude_deg ?? (Number.isInteger(g.lon) && Math.abs(g.lon) > 1000 ? g.lon / 1e7 : g.lon);
    const alt = g.altitude_msl_m ?? (g.alt != null ? (Number.isInteger(g.alt) ? g.alt / 1000 : g.alt) : null);
    const t = g.timestamp / 1000;
    if (offsetMs == null && g.time_utc_usec > 1e15) offsetMs = g.time_utc_usec / 1000 - t;
    pts.push({ t, lat, lng, alt, speed: g.vel_m_s, heading: g.cog_rad != null ? (deg(g.cog_rad) + 360) % 360 : null });
  }
  const bat = wanted.battery_status.filter((b) => b.remaining != null && b.remaining >= 0).map((b) => ({ t: b.timestamp / 1000, v: b.remaining * 100 }));
  attachBattery(pts, bat);
  if (meta.sys_name) meta.vehicle = meta.sys_name;
  if (meta.ver_sw_release) meta.firmware = `PX4 v${meta.ver_sw_release}`;
  delete meta.sys_name; delete meta.ver_sw_release;
  return { format: "PX4 ULog (.ulg)", points: offsetMs != null ? pts.map((p) => ({ ...p, t: p.t + offsetMs })) : pts,
           timesAbsolute: offsetMs != null, meta,
           warnings: offsetMs == null ? ["The log has no GPS time — set the date and start time by hand."] : [] };
}

// Decode one ULog struct (recursively for nested types); returns bytes consumed.
function ulogDecode(dv, u8, off, typeName, formats, out, prefix) {
  const fields = formats[typeName];
  if (!fields) return 0;
  const start = off;
  for (const f of fields) {
    if (f.name.startsWith("_padding")) { off += (ULOG_TYPES[f.type] || 1) * Math.max(1, f.count); continue; }
    const n = Math.max(1, f.count);
    for (let k = 0; k < n; k++) {
      const key = prefix + f.name + (f.count ? `[${k}]` : "");
      if (ULOG_TYPES[f.type]) {
        if (off + ULOG_TYPES[f.type] > u8.length) return off - start;
        if (!f.count) out[key] = ulogScalar(dv, off, f.type);
        off += ULOG_TYPES[f.type];
      } else {
        off += ulogDecode(dv, u8, off, f.type, formats, {}, key + ".");
      }
    }
  }
  return off - start;
}
function ulogScalar(dv, off, t) {
  switch (t) {
    case "int8_t": return dv.getInt8(off);
    case "uint8_t": case "char": return dv.getUint8(off);
    case "bool": return dv.getUint8(off) !== 0;
    case "int16_t": return dv.getInt16(off, true);
    case "uint16_t": return dv.getUint16(off, true);
    case "int32_t": return dv.getInt32(off, true);
    case "uint32_t": return dv.getUint32(off, true);
    case "int64_t": return Number(dv.getBigInt64(off, true));
    case "uint64_t": return Number(dv.getBigUint64(off, true));
    case "float": return dv.getFloat32(off, true);
    case "double": return dv.getFloat64(off, true);
  }
  return null;
}

// -------------------------------------------------------- MAVLink .tlog ---
// Each record: uint64 BE unix-time µs, then one MAVLink v1 (0xFE) or v2 (0xFD) frame.
function parseTlog(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const pts = [], bat = [];
  let off = 0, vehicle = null, gpsRaw = [];
  const sysCount = {};
  while (off + 8 + 8 <= u8.length) {
    const ts = Number(dv.getBigUint64(off, false)) / 1000; // ms
    const stx = u8[off + 8];
    if ((stx !== 0xfe && stx !== 0xfd) || ts < 1e12 || ts > 4e12) { off++; continue; }
    const p = off + 8;
    let len, msgid, sysid, hdr, crcLen = 2, sigLen = 0;
    if (stx === 0xfe) { len = u8[p + 1]; sysid = u8[p + 3]; msgid = u8[p + 5]; hdr = 6; }
    else { len = u8[p + 1]; const incompat = u8[p + 2]; sysid = u8[p + 5]; msgid = u8[p + 7] | (u8[p + 8] << 8) | (u8[p + 9] << 16); hdr = 10; if (incompat & 1) sigLen = 13; }
    const end = p + hdr + len + crcLen + sigLen;
    if (end > u8.length) break;
    // v2 truncates trailing zero bytes — pad the payload back out.
    const payload = new Uint8Array(64); payload.set(u8.subarray(p + hdr, p + hdr + Math.min(len, 64)));
    const pv = new DataView(payload.buffer);
    if (msgid === 33) { // GLOBAL_POSITION_INT
      sysCount[sysid] = (sysCount[sysid] || 0) + 1;
      // relative_alt (mm above home) @16 — already take-off relative
      pts.push({ sysid, t: ts, lat: pv.getInt32(4, true) / 1e7, lng: pv.getInt32(8, true) / 1e7, alt: pv.getInt32(16, true) / 1000,
        speed: Math.hypot(pv.getInt16(20, true), pv.getInt16(22, true)) / 100, heading: pv.getUint16(26, true) === 65535 ? null : pv.getUint16(26, true) / 100 });
    } else if (msgid === 24) { // GPS_RAW_INT (fallback when no GLOBAL_POSITION_INT)
      if (u8[p + hdr + 28] >= 3) gpsRaw.push({ sysid, t: ts, lat: pv.getInt32(8, true) / 1e7, lng: pv.getInt32(12, true) / 1e7, alt: pv.getInt32(16, true) / 1000,
        speed: pv.getUint16(24, true) === 65535 ? null : pv.getUint16(24, true) / 100, heading: pv.getUint16(26, true) === 65535 ? null : pv.getUint16(26, true) / 100 });
    } else if (msgid === 1) { // SYS_STATUS battery_remaining (int8 @30)
      const rem = pv.getInt8(30); if (rem >= 0) bat.push({ sysid, t: ts, v: rem });
    } else if (msgid === 0 && !vehicle) { // HEARTBEAT: autopilot @5, type @4
      const ap = payload[5], ty = payload[4];
      if (ap !== 8) vehicle = { 3: "ArduPilot", 12: "PX4" }[ap] ? `${{ 3: "ArduPilot", 12: "PX4" }[ap]} · MAV_TYPE ${ty}` : null;
    }
    off = end;
  }
  // Keep the vehicle that reported the most positions (GCS/other systems ignored).
  let src = pts.length ? pts : gpsRaw;
  const main = Object.entries(sysCount).sort((a, b) => b[1] - a[1])[0]?.[0];
  if (main != null) src = src.filter((x) => String(x.sysid) === main);
  attachBattery(src, bat.filter((b) => main == null || String(b.sysid) === main));
  if (!src.length) throw new FlightLogError("No GPS positions found in this telemetry log.");
  return { format: "MAVLink telemetry (.tlog)", points: src, timesAbsolute: true, altIsRelative: pts.length > 0, meta: vehicle ? { vehicle } : {}, warnings: [] };
}

// ------------------------------------------------------------- DJI CSV ----
// Header names vary by exporter; match case-insensitively on known aliases and
// convert units from the header text (feet / mph / km/h).
function parseCSV(text) {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  // Some exporters (PhantomHelp) put a "sep=," line first.
  if (/^sep=/i.test(lines[0])) lines.shift();
  const header = splitCSV(lines[0]);
  const H = header.map((h) => h.trim().toLowerCase());
  const find = (...pats) => { for (const p of pats) { const i = H.findIndex((h) => p.test(h)); if (i >= 0) return i; } return -1; };
  const iLat = find(/^osd\.latitude$/, /^latitude$/, /^lat$/, /latitude/);
  const iLng = find(/^osd\.longitude$/, /^longitude$/, /^(lon|lng)$/, /longitude/);
  if (iLat < 0 || iLng < 0) throw new FlightLogError("This CSV has no latitude/longitude columns. Export the DJI log as CSV from airdata.com or phantomhelp.com/logviewer.");
  const iRel = find(/^osd\.height\b/, /height_above_takeoff/, /^altitude\(?.*above.*takeoff/, /^height/, /relative.*alt/);
  const iAlt = iRel >= 0 ? iRel : find(/^osd\.altitude\b/, /^altitude/, /^alt\b/);
  const iSpd = find(/^osd\.hspeed\b/, /^speed/, /^osd\.speed/, /ground.?speed/);
  const iHdg = find(/^osd\.yaw\b/, /compass_heading/, /^heading/, /^osd\.directionofhome/);
  const iBat = find(/^battery\.chargelevel/, /^battery_percent/, /battery.*(percent|level|%)/, /^battery$/);
  const iUtc = find(/^datetime\(utc\)$/, /^custom\.datetime/, /datetime/, /^time\(utc\)/, /^date.?time/, /timestamp/);
  // PhantomHelp / FlightReader: separate local date + time columns.
  const iLDate = find(/^custom\.date\b/, /^date(\s*\[local\])?$/);
  const iLTime = find(/^custom\.updatetime\b/, /^time(\s*\[local\])?$/);
  const iMs = find(/^time\(millisecond\)$/, /^osd\.flytime \[s\]$/, /^osd\.flytime/, /^flytime/, /^time\(s\)/, /^time/);
  const ft = (i) => i >= 0 && /\[ft\]|\(feet\)|\bft\b|feet/.test(H[i]);
  const mph = (i) => i >= 0 && /mph/.test(H[i]);
  const kmh = (i) => i >= 0 && /km\/h|kmh|kph/.test(H[i]);
  const secCol = iMs >= 0 && /\[s\]|\(s\)|flytime|seconds/.test(H[iMs]) && !/milli/.test(H[iMs]);
  const num = (row, i) => { if (i < 0) return null; const v = parseFloat(String(row[i]).replace(/[^\d.\-eE]/g, "")); return isFinite(v) ? v : null; };

  const pts = [];
  let absolute = iUtc >= 0 || (iLDate >= 0 && iLTime >= 0);
  for (let k = 1; k < lines.length; k++) {
    const row = splitCSV(lines[k]);
    const lat = num(row, iLat), lng = num(row, iLng);
    if (!okFix(lat, lng)) continue;
    let t = null;
    if (iUtc >= 0) { const d = parseDjiDate(row[iUtc]); if (d != null) t = d; }
    if (t == null && iLDate >= 0 && iLTime >= 0) {
      // Local wall-clock time → epoch via the browser's timezone.
      const d = parseDjiDate(`${row[iLDate]} ${row[iLTime]}`);
      if (d != null) { const u = new Date(d); t = new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate(), u.getUTCHours(), u.getUTCMinutes(), u.getUTCSeconds(), u.getUTCMilliseconds()).getTime(); }
    }
    if (t == null && iMs >= 0) { const v = num(row, iMs); if (v != null) { t = secCol ? v * 1000 : v; absolute = absolute && false; } }
    if (t == null) t = (pts.length ? pts[pts.length - 1].t : 0) + 100;
    let alt = num(row, iAlt); if (alt != null && ft(iAlt)) alt *= 0.3048;
    let spd = num(row, iSpd); if (spd != null) spd = mph(iSpd) ? spd * 0.44704 : kmh(iSpd) ? spd / 3.6 : spd;
    let hdg = num(row, iHdg); if (hdg != null) hdg = (hdg + 360) % 360;
    pts.push({ t, lat, lng, alt, speed: spd, heading: hdg, battery: num(row, iBat) });
  }
  const timesAbsolute = absolute && pts.length > 0 && pts[0].t > 1e12;
  return { format: "DJI flight log (CSV)", points: pts, timesAbsolute, altIsRelative: iRel >= 0, meta: {},
           warnings: timesAbsolute ? [] : ["This CSV has no date/time column — set the date and start time by hand."] };
}
function splitCSV(line) {
  const out = []; let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur); return out;
}
// "2024-05-01 10:23:45", "2024/05/01 10:23:45.123", "5/1/2024 10:23:45 AM" — all UTC.
function parseDjiDate(s) {
  if (!s) return null;
  s = String(s).trim();
  if (/^\d{10,13}$/.test(s)) return s.length === 13 ? +s : +s * 1000;
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2}):(\d{2})(?:[.,](\d+))?/);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], m[7] ? Math.round(+("0." + m[7]) * 1000) : 0);
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})(?:[.,](\d+))?\s*(AM|PM)?/i);
  if (m) {
    let h = +m[4]; if (m[8]) { const pm = /pm/i.test(m[8]); if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
    return Date.UTC(+m[3], +m[1] - 1, +m[2], h, +m[5], +m[6], m[7] ? Math.round(+("0." + m[7]) * 1000) : 0);
  }
  const d = Date.parse(s); return isFinite(d) ? d : null;
}

// ----------------------------------------------------------------- GPX ----
function parseGPX(xml) {
  const pts = [];
  const re = /<trkpt\b([^>]*)>([\s\S]*?)<\/trkpt>|<trkpt\b([^>]*)\/>/g;
  let m, absolute = true, k = 0;
  while ((m = re.exec(xml))) {
    const attrs = m[1] || m[3] || "", inner = m[2] || "";
    const lat = parseFloat((attrs.match(/lat="([^"]+)"/) || [])[1]);
    const lng = parseFloat((attrs.match(/lon="([^"]+)"/) || [])[1]);
    const ele = parseFloat((inner.match(/<ele>([^<]+)<\/ele>/) || [])[1]);
    const time = (inner.match(/<time>([^<]+)<\/time>/) || [])[1];
    let t = time ? Date.parse(time) : NaN;
    if (!isFinite(t)) { absolute = false; t = k * 1000; }
    pts.push({ t, lat, lng, alt: isFinite(ele) ? ele : null });
    k++;
  }
  return { format: "GPX track", points: pts, timesAbsolute: absolute, meta: {}, warnings: absolute ? [] : ["The GPX has no timestamps — set the date and start time by hand."] };
}
