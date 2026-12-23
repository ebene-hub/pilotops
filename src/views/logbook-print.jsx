import React from "react";
import { buildPilotLogbookHtml, buildAircraftLogbookHtml, printHtml } from "../api/logbook-pdf.js";
// Pilot Ops — printable logbooks (Phase 4): choose who/what and the period,
// then print to PDF. Data comes from the store; the aircraft log also reads its
// full flight history from the DB so airframe running totals are exact.
const { useState: lpUseState, useMemo: lpUseMemo } = React;

const today = () => new Date().toISOString().slice(0, 10);
function periodRange(kind, from, to) {
  const d = new Date();
  if (kind === "year") return [`${d.getFullYear()}-01-01`, null];
  if (kind === "12m") { const x = new Date(d); x.setFullYear(d.getFullYear() - 1); x.setDate(x.getDate() + 1); return [x.toISOString().slice(0, 10), null]; }
  if (kind === "custom") return [from || null, to || null];
  return [null, null];
}
const inRange = (dateStr, from, to) => (!from || dateStr >= from) && (!to || dateStr <= to);

function PeriodPicker({ value, onChange }) {
  const set = (k, v) => onChange({ ...value, [k]: v });
  return (
    <div className="field">
      <label className="field-label">Period</label>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {[["all", "All records"], ["year", "This year"], ["12m", "Last 12 months"], ["custom", "Custom"]].map(([k, l]) => (
          <button key={k} type="button" className="btn btn-sm" onClick={() => set("kind", k)}
                  style={value.kind === k ? { background: "var(--accent-soft)", color: "var(--accent)", borderColor: "var(--accent)" } : {}}>{l}</button>
        ))}
      </div>
      {value.kind === "custom" && (
        <div style={{ display: "flex", gap: 8, marginTop: 8, alignItems: "center" }}>
          <input className="input" type="date" value={value.from} max={value.to || today()} onChange={(e) => set("from", e.target.value)}/>
          <span className="muted">to</span>
          <input className="input" type="date" value={value.to} min={value.from} onChange={(e) => set("to", e.target.value)}/>
        </div>
      )}
    </div>
  );
}

// ---- Pilot logbook ------------------------------------------------------------
function PrintPilotLogbookModal({ defaultPilotId, onClose }) {
  const toast = useToast();
  const roster = window.TEAM_ROSTER || [];
  const entriesAll = window.LOGBOOK_ENTRIES || [];
  const withEntries = new Set(entriesAll.map((e) => e.pilotId));
  const options = roster.filter((m) => withEntries.has(m.id) || m.id === defaultPilotId);
  const [pilotId, setPilotId] = lpUseState(defaultPilotId || options[0]?.id || "");
  const [period, setPeriod] = lpUseState({ kind: "all", from: "", to: today() });
  const [from, to] = periodRange(period.kind, period.from, period.to);
  const entries = lpUseMemo(() => entriesAll.filter((e) => e.pilotId === pilotId && inRange(e.date, from, to)), [pilotId, from, to]);
  const mins = entries.reduce((s, e) => s + (e.duration || 0), 0);

  function print() {
    if (period.kind === "custom" && (!from || !to)) { toast({ kind: "warn", title: "Pick both dates" }); return; }
    const pilot = roster.find((m) => m.id === pilotId) || { name: entries[0]?.pilotName || "—" };
    const docs = (window.CURRENCIES || []).filter((c) => c.pilotId === pilotId);
    printHtml(buildPilotLogbookHtml({ pilot, org: window.__poUser?.orgName || "", entries, docs, from, to }));
  }
  return (
    <Modal open onClose={onClose} icon="reports" title="Print pilot logbook" subtitle="A4 landscape — choose “Save as PDF” in the print dialog to keep a copy"
           footer={<><button className="btn" onClick={onClose}>Cancel</button>
             <button className="btn btn-primary" onClick={print} disabled={!pilotId}><Icon name="download" size={14}/> Print / save PDF</button></>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div className="field"><label className="field-label">Pilot</label>
          <select className="select" value={pilotId} onChange={(e) => setPilotId(e.target.value)}>
            {options.map((m) => <option key={m.id} value={m.id}>{m.name}{m.license ? ` · ${m.license}` : ""}</option>)}
          </select></div>
        <PeriodPicker value={period} onChange={setPeriod}/>
        <div style={{ fontSize: 12.5, padding: "10px 12px", borderRadius: 8, background: "var(--bg-subtle)", lineHeight: 1.6 }}>
          <b>{entries.length}</b> flight{entries.length === 1 ? "" : "s"} · <b className="mono">{Math.floor(mins / 60)}:{String(Math.round(mins % 60)).padStart(2, "0")}</b> total time
          <div className="muted" style={{ fontSize: 11.5 }}>Includes pilot particulars, totals by aircraft type, licences &amp; documents, and the flight record with page totals carried forward.</div>
        </div>
      </div>
    </Modal>
  );
}

// ---- Aircraft logbook -----------------------------------------------------------
function PrintAircraftLogbookModal({ aircraft, onClose }) {
  const toast = useToast();
  const [period, setPeriod] = lpUseState({ kind: "all", from: "", to: today() });
  const [busy, setBusy] = lpUseState(false);

  async function print() {
    const [from, to] = periodRange(period.kind, period.from, period.to);
    if (period.kind === "custom" && (!from || !to)) { toast({ kind: "warn", title: "Pick both dates" }); return; }
    setBusy(true);
    const sb = window.__supabase;
    // Live flights on this airframe + manual/imported entries counted on it (0044).
    const [fl, le] = await Promise.all([
      sb.from("flights").select("id, code, started_at, ended_at, area, distance_m, max_alt_m, battery_ids, pilot:pilot_id(full_name)")
        .eq("aircraft_id", aircraft.dbId).not("ended_at", "is", null).order("started_at").limit(5000),
      sb.from("logbook_entries").select("id, date, started_at, duration_min, notes, distance_m, max_alt_m, track_source, pilot_id")
        .eq("aircraft_id", aircraft.dbId).eq("counted_on_aircraft", true).limit(5000),
    ]);
    setBusy(false);
    if (fl.error || le.error) { toast({ kind: "warn", title: "Could not load the flight history", msg: (fl.error || le.error).message }); return; }
    const batCode = Object.fromEntries((window.BATTERIES || []).map((b) => [b.dbId, b.id]));
    const pilotName = Object.fromEntries((window.TEAM_ROSTER || []).map((m) => [m.id, m.name]));
    const all = [
      ...(fl.data || []).map((f) => ({ ...f, pilot: f.pilot?.full_name || "", batteries: (f.battery_ids || []).map((id) => batCode[id] || "?"), source: "Pilot Ops mission" })),
      ...(le.data || []).map((e) => {
        const start = e.started_at || `${e.date}T12:00:00`;
        return { code: "", started_at: start, timeKnown: !!e.started_at, ended_at: null, duration_min: e.duration_min, date: e.date, area: e.notes || "", distance_m: e.distance_m, max_alt_m: e.max_alt_m,
                 pilot: pilotName[e.pilot_id] || "", batteries: [], source: e.track_source ? `Log import (${e.track_source})` : "Logbook entry" };
      }),
    ];
    const day = (f) => String(f.started_at || f.date || "").slice(0, 10);
    const dur = (f) => (f.duration_min != null ? Number(f.duration_min) : f.started_at && f.ended_at ? Math.max(0, (Date.parse(f.ended_at) - Date.parse(f.started_at)) / 60000) : 0);
    const flights = all.filter((f) => inRange(day(f), from, to));
    const laterMinutes = to ? all.filter((f) => day(f) > to).reduce((s, f) => s + dur(f), 0) : 0;
    printHtml(buildAircraftLogbookHtml({
      ac: aircraft, org: window.__poUser?.orgName || "", flights, laterMinutes, from, to,
      mxLog: (window.MAINTENANCE_LOG || []).filter((l) => l.aircraftDbId === aircraft.dbId && inRange(String(l.doneAt).slice(0, 10), from, to)),
      tasks: (window.MAINTENANCE || []).filter((m) => m.aircraftDbId === aircraft.dbId),
      batteries: (window.BATTERIES || []).filter((b) => b.aircraft === aircraft.dbId),
    }));
  }
  return (
    <Modal open onClose={() => !busy && onClose()} icon="reports" title={`Print aircraft logbook — ${aircraft.id}`} subtitle="A4 landscape — choose “Save as PDF” in the print dialog to keep a copy"
           footer={<><button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
             <button className="btn btn-primary" onClick={print} disabled={busy}>{busy ? <span className="loading-spin"/> : <Icon name="download" size={14}/>} Print / save PDF</button></>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <PeriodPicker value={period} onChange={setPeriod}/>
        <div className="muted" style={{ fontSize: 12, lineHeight: 1.6 }}>
          Includes aircraft particulars and totals, open maintenance, batteries, maintenance history, and every flight on this airframe with running airframe hours — Pilot Ops missions plus imported or logged flights added to its hours.
        </div>
      </div>
    </Modal>
  );
}

Object.assign(window, { PrintPilotLogbookModal, PrintAircraftLogbookModal });
