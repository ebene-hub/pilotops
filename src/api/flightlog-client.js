// Parse a flight-log File in a Web Worker (falls back to the main thread).
import { parseFlightLog, FlightLogError, FLIGHTLOG_EXT } from "./flightlog.js";

export { FLIGHTLOG_EXT };
let worker = null, seq = 0;
const pending = new Map();

function getWorker() {
  if (worker !== null) return worker;
  try {
    worker = new Worker(new URL("./flightlog-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = (e) => {
      const p = pending.get(e.data.id); if (!p) return;
      pending.delete(e.data.id);
      e.data.ok ? p.resolve(e.data.result) : p.reject(new Error(e.data.error));
    };
    worker.onerror = () => { for (const p of pending.values()) p.reject(new Error("The log reader crashed — the file may be corrupt.")); pending.clear(); worker = false; };
  } catch { worker = false; }
  return worker;
}

export async function parseLogFile(file) {
  const buf = await file.arrayBuffer();
  const w = getWorker();
  if (!w) {
    try { return parseFlightLog(buf, file.name); }
    catch (err) { throw new Error(err instanceof FlightLogError ? err.message : `Could not read this log: ${err.message}`); }
  }
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, buf, name: file.name }, [buf]);
  });
}

// Import a parsed track onto a logbook entry. Relative (clock-less) logs are
// anchored on startedAt (the entry's date + start time).
export async function importTrackToEntry(sb, entryId, parsed, startedAtISO) {
  const { data, error } = await sb.rpc("import_entry_track", {
    p_entry: entryId, p_points: parsed.points, p_source: parsed.format,
    p_meta: { ...parsed.meta, warnings: parsed.warnings?.length ? parsed.warnings : undefined },
    p_started_at: parsed.absoluteTime ? new Date(parsed.startTime).toISOString() : (startedAtISO || null),
  });
  if (error) throw new Error(/FORBIDDEN/.test(error.message) ? "Only the entry's pilot or an admin can import its track." : error.message);
  return data;
}

if (typeof window !== "undefined") Object.assign(window, { parseLogFile, importTrackToEntry, FLIGHTLOG_EXT });
