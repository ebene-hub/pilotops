import React from "react";
// Pilot Ops — Pilot logbook & currency tracking
const { useState: lbUseState, useMemo: lbUseMemo, useEffect: lbUseEffect } = React;

// Logbook entries & currencies are loaded from the DB by the store (bare
// LOGBOOK_ENTRIES / CURRENCIES resolve to those real globals at render). They
// start empty until a pilot logs flights — no dummy data.
const ACHIEVEMENTS = [];

// Raw flight-controller logs a pilot can attach to a manual entry — for flights
// flown from another controller Pilot Ops never auto-logged. Stored in the
// private `media` bucket; the entry row references it (migration 0034). Since
// 0044 the browser also parses it (src/api/flightlog.js) to auto-fill the entry
// and import its GPS track. (.txt is accepted only to explain DJI encryption.)
const LOG_EXT = [".bin", ".log", ".tlog", ".ulg", ".csv", ".gpx", ".txt"];
const LOG_HINT = "ArduPilot .bin/.log · PX4 .ulg · MAVLink .tlog · DJI CSV · GPX";
const LOG_MAX_MB = 60;
const fmtDistLb = (m) => (m == null ? "—" : m >= 1000 ? (m / 1000).toFixed(1) + " km" : Math.round(m) + " m");
const fmtSize = (b) => (!b ? "" : b < 1e6 ? (b / 1e3).toFixed(0) + " KB" : (b / 1e6).toFixed(1) + " MB");

async function downloadEntryLog(entry, toast) {
  if (!entry?.logPath) return;
  const { data, error } = await window.__supabase.storage.from("media").createSignedUrl(entry.logPath, 3600, { download: entry.logName || "flight.bin" });
  if (error || !data?.signedUrl) { toast({ kind: "warn", title: "Download failed", msg: error?.message || "Could not fetch the log." }); return; }
  const a = document.createElement("a"); a.href = data.signedUrl; a.download = entry.logName || "flight.bin";
  document.body.appendChild(a); a.click(); a.remove();
}

function LogbookView({ accent }) {
  const me = PILOTS.find(p => p.id === window.__poUser?.id) || PILOTS[0] || { name: window.__poUser?.name || "—", initials: window.__poUser?.initials || "—", color: "#2563eb", hours: 0, license: "" };
  const [range, setRange] = lbUseState("30");
  const [search, setSearch] = lbUseState("");
  const [entries, setEntries] = lbUseState(LOGBOOK_ENTRIES);
  const [addOpen, setAddOpen] = lbUseState(false);
  const [printOpen, setPrintOpen] = lbUseState(false);
  // Log flight has two paths so pilots aren't shown both at once:
  // null = choose · "upload" = import a flight log · "manual" = type it in.
  const [addMode, setAddMode] = lbUseState(null);
  const [entryDetail, setEntryDetail] = lbUseState(null);
  const [trackEntry, setTrackEntry] = lbUseState(null);
  const [form, setForm] = lbUseState(() => ({
    date: new Date().toISOString().slice(0, 10), time: "12:00",
    aircraft: (typeof UAVS !== "undefined" && UAVS[0]?.id) || "", role: "PIC",
    duration: 30, night: 0, bvlos: 0, ldgs: 1, area: "", notes: "",
  }));
  const [logFile, setLogFile] = lbUseState(null);
  const [uploading, setUploading] = lbUseState(false);
  // Parsed log (0044): { format, points, stats, startTime, durationS, meta, warnings, absoluteTime }
  const [parsed, setParsed] = lbUseState(null);
  const [parsing, setParsing] = lbUseState(false);
  const [parseErr, setParseErr] = lbUseState("");
  const [countOnAc, setCountOnAc] = lbUseState(true);
  const toast = useToast();
  const setF = (k, v) => setForm((p) => ({ ...p, [k]: v }));
  const clearLog = () => { setLogFile(null); setParsed(null); setParseErr(""); setParsing(false); };
  const closeAdd = () => { if (!uploading) { setAddOpen(false); setAddMode(null); clearLog(); } };

  // Keep the table in sync after store refreshes (imports, counts, edits).
  lbUseEffect(() => {
    const h = () => setEntries(window.LOGBOOK_ENTRIES || []);
    window.addEventListener("po:data", h);
    return () => window.removeEventListener("po:data", h);
  }, []);

  // Read the chosen log in a worker and auto-fill date / time / duration / night.
  async function pickLog(file) {
    setLogFile(file); setParsed(null); setParseErr("");
    if (file.size > LOG_MAX_MB * 1e6) { setParseErr(`Logs must be under ${LOG_MAX_MB} MB.`); return; }
    setParsing(true);
    try {
      const r = await window.parseLogFile(file);
      setParsed(r);
      const dur = Math.max(1, Math.round(r.durationS / 60));
      setForm((p) => {
        const next = { ...p, duration: dur, ldgs: p.ldgs || 1 };
        if (r.absoluteTime && r.startTime) {
          const d = new Date(r.startTime), pad = (n) => String(n).padStart(2, "0");
          next.date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
          next.time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
          next.night = d.getHours() < 6 || d.getHours() >= 18 ? dur : 0;   // same rule as auto-logged flights
        }
        if (!p.notes && r.meta?.firmware) next.notes = r.meta.firmware;
        return next;
      });
    } catch (e) { setParseErr(e.message); }
    setParsing(false);
  }

  // Per-pilot filter — defaults to the signed-in pilot if they have entries.
  const pilots = lbUseMemo(() => [...new Set(entries.map(e => e.pilotName).filter(Boolean))].sort(), [entries]);
  const [pilotSel, setPilotSel] = lbUseState(
    (window.__poUser?.name && entries.some(e => e.pilotName === window.__poUser.name)) ? window.__poUser.name : "all"
  );

  // Pilot-scoped set drives the table, KPIs and charts.
  const scoped = lbUseMemo(
    () => (pilotSel === "all" ? entries : entries.filter(e => e.pilotName === pilotSel)),
    [entries, pilotSel]
  );

  const filtered = lbUseMemo(() => scoped.filter(e => {
    if (search) {
      const hay = (e.flightCode + " " + e.aircraft + " " + e.model + " " + e.area + " " + e.role).toLowerCase();
      if (!hay.includes(search.toLowerCase())) return false;
    }
    return true;
  }), [scoped, search]);

  const totals = lbUseMemo(() => {
    const monthCut = new Date(); monthCut.setDate(1); monthCut.setHours(0, 0, 0, 0);
    const cut90 = Date.now() - 90 * 86400000;
    const inMonth = scoped.filter(e => e.date && new Date(e.date) >= monthCut);
    const in90 = scoped.filter(e => e.date && new Date(e.date).getTime() >= cut90);
    return {
      hours: scoped.reduce((s, e) => s + e.duration, 0) / 60,
      flights: scoped.length,
      night: scoped.reduce((s, e) => s + e.night, 0) / 60,
      bvlos: scoped.reduce((s, e) => s + e.bvlos, 0) / 60,
      ldgs: scoped.reduce((s, e) => s + e.ldgs, 0),
      monthHours: inMonth.reduce((s, e) => s + e.duration, 0) / 60,
      monthFlights: inMonth.length,
      night90: in90.reduce((s, e) => s + e.night, 0) / 60,
      night90Flights: in90.filter(e => e.night > 0).length,
    };
  }, [scoped]);

  // Last 12 months — real hours by month.
  const monthly = lbUseMemo(() => {
    const N = 12, now = new Date();
    const buckets = Array.from({ length: N }, (_, k) => {
      const d = new Date(now.getFullYear(), now.getMonth() - (N - 1 - k), 1);
      return { y: d.getFullYear(), m: d.getMonth(), label: d.toLocaleDateString(undefined, { month: "short" }), day: 0, night: 0 };
    });
    scoped.forEach(e => {
      if (!e.date) return;
      const d = new Date(e.date);
      const b = buckets.find(x => x.y === d.getFullYear() && x.m === d.getMonth());
      if (b) { b.day += (e.day || 0) / 60; b.night += (e.night || 0) / 60; }
    });
    return buckets.map(b => ({ label: b.label, day: Math.round(b.day * 10) / 10, night: Math.round(b.night * 10) / 10 }));
  }, [scoped]);

  const maxMonth = Math.max(1, ...monthly.map(m => m.day + m.night));

  // Mini calendar heatmap — last 91 days, real.
  const calendar = lbUseMemo(() => {
    const days = [];
    const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - 90);
    for (let i = 0; i < 91; i++) {
      const date = new Date(start); date.setDate(start.getDate() + i);
      const key = date.toISOString().slice(0, 10);
      const minutes = scoped.filter(e => e.date && String(e.date).slice(0, 10) === key).reduce((s, e) => s + e.duration, 0);
      days.push({ date, minutes });
    }
    return days;
  }, [scoped]);

  function exportCSV() {
    const rows = [["Date", "Pilot", "Flight", "Aircraft", "Model", "Area", "Role", "Duration (min)", "Night", "BVLOS", "Distance (m)", "Max alt (m)", "Max range (m)"]];
    for (const e of filtered) rows.push([e.date, e.pilotName, e.flightCode, e.aircraft, e.model, e.area, e.role, e.duration, e.night > 0 ? "yes" : "no", e.bvlos > 0 ? "yes" : "no", e.distanceM ?? "", e.maxAltM ?? "", e.maxHomeM ?? ""]);
    const csv = rows.map(r => r.map(c => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a"); a.href = url; a.download = `logbook-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    toast({ kind: "success", title: "Exported", msg: `${filtered.length} entries → CSV` });
  }

  async function addEntry() {
    const sb = window.__supabase;
    const uid = window.__poUser?.id || null;
    if (!uid) { toast({ kind: "warn", title: "Not signed in", msg: "Sign in again and retry." }); return; }
    const dur = Number(form.duration);
    if (!form.date || !(dur > 0)) { toast({ kind: "warn", title: "Missing details", msg: "Enter a date and a duration (min)." }); return; }

    // Optionally attach a raw flight-controller log (.bin etc.) to this entry.
    let logPath = null, logName = null, logSize = null;
    if (parsing) { toast({ kind: "info", title: "Still reading the log", msg: "Give it a moment and save again." }); return; }
    if (logFile) {
      if (!LOG_EXT.some((x) => logFile.name.toLowerCase().endsWith(x))) {
        toast({ kind: "warn", title: "Unsupported file", msg: `Upload a flight log (${LOG_EXT.join(", ")}).` }); return;
      }
      if (logFile.size > LOG_MAX_MB * 1e6) {
        toast({ kind: "warn", title: "File too large", msg: `Logs must be under ${LOG_MAX_MB} MB.` }); return;
      }
      setUploading(true);
      const safe = logFile.name.replace(/[^\w.\-]/g, "_");
      const path = `${uid}/logs/${Date.now()}_${safe}`;
      const up = await sb.storage.from("media").upload(path, logFile, { upsert: false, contentType: "application/octet-stream" });
      if (up.error) { setUploading(false); toast({ kind: "warn", title: "Upload failed", msg: up.error.message }); return; }
      logPath = path; logName = logFile.name; logSize = logFile.size;
    }

    const night = Number(form.night) > 0, bvlos = Number(form.bvlos) > 0;
    const ac = (window.AIRCRAFT || []).find((a) => a.id === form.aircraft);
    const startedISO = form.date && form.time ? new Date(`${form.date}T${form.time}`).toISOString() : null;
    if (!logPath) setUploading(true);
    const { data, error } = await sb.from("logbook_entries").insert({
      pilot_id: uid, date: form.date, aircraft_type: form.aircraft, conditions: parsed ? "Log import" : "Manual",
      duration_min: dur, night, bvlos, notes: form.area || form.notes || null,
      log_path: logPath, log_name: logName, log_size: logSize, started_at: startedISO,
    }).select().single();
    if (error) {
      setUploading(false);
      if (logPath) sb.storage.from("media").remove([logPath]).catch(() => {}); // don't orphan the file
      toast({ kind: "warn", title: "Save failed", msg: error.message }); return;
    }

    // Import the parsed GPS track, then (opt-in) count the flight on the airframe.
    const notes = [];
    if (parsed) {
      try { const st = await window.importTrackToEntry(sb, data.id, parsed, startedISO); notes.push(`track ${fmtDistLb(st?.distance_m != null ? Number(st.distance_m) : null)}`); }
      catch (e) { toast({ kind: "warn", title: "Entry saved, track not imported", msg: e.message }); }
    }
    if (ac?.dbId && countOnAc) {
      const { error: ce } = await sb.rpc("count_entry_on_aircraft", { p_entry: data.id, p_aircraft: ac.dbId });
      if (ce) toast({ kind: "warn", title: "Not added to aircraft hours", msg: ce.message });
      else notes.push(`+${(dur / 60).toFixed(1)} h on ${ac.id}`);
    }
    await window.__poRefresh?.();
    setUploading(false);
    setAddOpen(false); setAddMode(null); clearLog();
    toast({ kind: "success", title: "Entry logged", msg: [`${dur} min`, ...notes, logName ? `log “${logName}” attached` : ""].filter(Boolean).join(" · ") });
  }

  // The form shows for manual entry, or once an uploaded log has been read.
  const showForm = addMode === "manual" || (addMode === "upload" && !!parsed);

  return (
    <div className="main-content">
      <div className="page-head">
        <div>
          <h1 className="page-title">Pilot logbook</h1>
          <div className="page-sub">
            <span className="user-avatar" style={{ width: 22, height: 22, fontSize: 10, background: `linear-gradient(135deg, ${me.color}, color-mix(in oklab, ${me.color} 70%, #000))`, verticalAlign: "-6px", marginRight: 6 }}>{me.initials}</span>
            {me.name} · {me.license} · {me.missions} lifetime flights
          </div>
        </div>
        <div className="page-actions">
          <button className="btn" onClick={exportCSV}><Icon name="download" size={14}/> Export CSV</button>
          <button className="btn" onClick={() => setPrintOpen(true)}><Icon name="reports" size={14}/> Print logbook</button>
          <button className="btn btn-primary" onClick={() => { setAddMode(null); setAddOpen(true); }}><Icon name="plus" size={14}/> Log flight</button>
        </div>
      </div>

      {/* KPI strip */}
      <div className="grid-4" style={{ marginBottom: "var(--density-gap)" }}>
        <KpiTile label="Total flight hours" value={totals.hours.toFixed(1)} unit="hr" delta={`${totals.flights} flights`} trend="up" spark={Array(8).fill(totals.hours)}/>
        <KpiTile label="This month"        value={totals.monthHours.toFixed(1)} unit="hr" delta={`${totals.monthFlights} flights`} trend="up" spark={Array(8).fill(totals.monthHours)} color="var(--success)"/>
        <KpiTile label="Night ops (90d)"   value={totals.night90.toFixed(1)} unit="hr" delta={`${totals.night90Flights} flights`} trend="up" spark={Array(8).fill(totals.night90)} color="#1e3a8a"/>
        <KpiTile label="BVLOS hours"        value={totals.bvlos.toFixed(1)} unit="hr" trend="up" spark={Array(8).fill(totals.bvlos)} color="#7c3aed"/>
      </div>

      {/* Pilot documents & currency (0043) */}
      <PilotDocumentsCard pilotName={pilotSel}/>

      <div style={{ display: "grid", gridTemplateColumns: "1.55fr 1fr", gap: "var(--density-gap)", marginBottom: "var(--density-gap)" }}>
        {/* Monthly hours chart */}
        <div className="card">
          <div className="card-head">
            <div className="card-title">Hours flown — last 12 months</div>
            <div style={{ marginLeft: "auto", display: "flex", gap: 12, fontSize: 11.5 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}><span style={{ width: 10, height: 10, background: "var(--accent)", borderRadius: 2 }}/> Day</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}><span style={{ width: 10, height: 10, background: "#1e3a8a", borderRadius: 2 }}/> Night</span>
            </div>
          </div>
          <div className="card-body">
            <div style={{ display: "grid", gridTemplateColumns: `repeat(${monthly.length}, 1fr)`, alignItems: "end", gap: 8, height: 200 }}>
              {monthly.map(m => (
                <div key={m.label} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
                  <div style={{ width: "100%", display: "flex", flexDirection: "column", justifyContent: "flex-end", height: 168 }}>
                    <div title={`${m.night} hr night`} style={{ background: "#1e3a8a", height: `${(m.night / maxMonth) * 100}%`, borderRadius: "3px 3px 0 0" }}/>
                    <div title={`${m.day} hr day`} style={{ background: "var(--accent)", height: `${(m.day / maxMonth) * 100}%`, borderRadius: m.night > 0 ? 0 : "3px 3px 0 0" }}/>
                  </div>
                  <div style={{ fontSize: 10.5, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.04em" }}>{m.label}</div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Achievements + heatmap */}
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--density-gap)" }}>
          <div className="card">
            <div className="card-head">
              <div className="card-title">Activity — last 90 days</div>
            </div>
            <div className="card-body">
              <div style={{ display: "grid", gridTemplateColumns: "repeat(13, 1fr)", gap: 3 }}>
                {calendar.map((d, i) => {
                  const intensity = d.minutes === 0 ? 0 : d.minutes < 30 ? 1 : d.minutes < 60 ? 2 : 3;
                  const colors = ["var(--bg-muted)", "color-mix(in oklab, var(--accent) 25%, var(--bg-muted))", "color-mix(in oklab, var(--accent) 55%, var(--bg-muted))", "var(--accent)"];
                  return <div key={i} title={`${d.date.toISOString().slice(0,10)}: ${d.minutes} min`} style={{ width: "100%", aspectRatio: "1", borderRadius: 3, background: colors[intensity] }}/>;
                })}
              </div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 10, fontSize: 11, color: "var(--text-3)" }}>
                <span>Less</span>
                <div style={{ display: "flex", gap: 3 }}>
                  {[0,1,2,3].map(i => <div key={i} style={{ width: 11, height: 11, borderRadius: 2, background: ["var(--bg-muted)", "color-mix(in oklab, var(--accent) 25%, var(--bg-muted))", "color-mix(in oklab, var(--accent) 55%, var(--bg-muted))", "var(--accent)"][i] }}/>)}
                </div>
                <span>More</span>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-head"><div className="card-title">Milestones</div></div>
            <div style={{ padding: 8 }}>
              {ACHIEVEMENTS.map(a => (
                <div key={a.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px" }}>
                  <div style={{ width: 30, height: 30, borderRadius: 8, background: `color-mix(in oklab, ${a.color} 15%, transparent)`, color: a.color, display: "grid", placeItems: "center" }}>
                    <Icon name={a.icon} size={15}/>
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 500 }}>{a.label}</div>
                    <div className="muted" style={{ fontSize: 11 }}>{a.date}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Logbook entries table */}
      <div className="card">
        <div className="card-head" style={{ gap: 12, flexWrap: "wrap" }}>
          <div className="card-title">Logbook entries <span className="muted" style={{ fontWeight: 400 }}>({filtered.length})</span></div>
          <div style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center" }}>
            <div className="search-input" style={{ width: 220, height: 32 }}>
              <Icon name="search" size={13}/>
              <input value={search} onChange={e => setSearch(e.target.value)}
                     placeholder="Search aircraft, area, ID…"
                     style={{ flex: 1, border: "none", background: "transparent", outline: "none", color: "var(--text)", fontSize: 12.5 }}/>
            </div>
            <select className="select" value={pilotSel} onChange={e => setPilotSel(e.target.value)} style={{ width: 150, height: 32, fontSize: 12.5 }}>
              <option value="all">All pilots</option>
              {pilots.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
            <select className="select" value={range} onChange={e => setRange(e.target.value)} style={{ width: 130, height: 32, fontSize: 12.5 }}>
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
              <option value="365">Last year</option>
              <option value="all">All time</option>
            </select>
          </div>
        </div>
        <div style={{ overflowX: "auto" }}>
          <table className="tbl">
            <thead>
              <tr>
                <th>Date</th>
                <th>Flight ID</th>
                <th>Aircraft</th>
                <th>Area</th>
                <th>Role</th>
                <th style={{ textAlign: "right" }}>Total</th>
                <th style={{ textAlign: "right" }}>Day</th>
                <th style={{ textAlign: "right" }}>Night</th>
                <th style={{ textAlign: "right" }}>BVLOS</th>
                <th style={{ textAlign: "right" }}>Ldgs</th>
                <th style={{ textAlign: "right" }}>Distance</th>
                <th>Mode</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(e => (
                <tr key={e.id} className="clickable" onClick={() => setEntryDetail(e)}>
                  <td className="mono" style={{ fontSize: 12 }}>{e.date} <span className="muted">· {e.time}</span></td>
                  <td className="mono" style={{ fontSize: 12, fontWeight: 600, color: "var(--accent)" }}>{e.flightCode}</td>
                  <td className="mono" style={{ fontSize: 12 }}>{e.aircraft}<div className="muted" style={{ fontSize: 10.5, fontFamily: "var(--font-sans)" }}>{e.model}</div></td>
                  <td style={{ fontSize: 12.5 }}>{e.area}</td>
                  <td>
                    <span className="badge" style={{ background: e.role === "PIC" ? "var(--accent-soft)" : "var(--bg-muted)", color: e.role === "PIC" ? "var(--accent)" : "var(--text-2)" }}>{e.role}</span>
                  </td>
                  <td className="mono tabular" style={{ textAlign: "right", fontWeight: 600 }}>{e.duration.toFixed(1)}m</td>
                  <td className="mono tabular muted" style={{ textAlign: "right" }}>{e.day > 0 ? e.day.toFixed(1) : "—"}</td>
                  <td className="mono tabular muted" style={{ textAlign: "right" }}>{e.night > 0 ? e.night.toFixed(1) : "—"}</td>
                  <td className="mono tabular muted" style={{ textAlign: "right" }}>{e.bvlos > 0 ? e.bvlos.toFixed(1) : "—"}</td>
                  <td className="mono tabular muted" style={{ textAlign: "right" }}>{e.ldgs}</td>
                  <td className="mono tabular" style={{ textAlign: "right", fontSize: 12 }}>
                    {e.trackPoints > 0
                      ? <button className="btn btn-sm" title="View recorded track" onClick={(ev) => { ev.stopPropagation(); setTrackEntry(e); }}><Icon name="pin" size={11}/> {fmtDistLb(e.distanceM)}</button>
                      : <span className="muted">—</span>}
                  </td>
                  <td style={{ fontSize: 12, color: "var(--text-2)" }}>{e.mode}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr style={{ background: "var(--bg-subtle)", fontWeight: 600 }}>
                <td colSpan="5" style={{ fontSize: 12, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.05em" }}>Totals ({filtered.length} flights)</td>
                <td className="mono tabular" style={{ textAlign: "right" }}>{filtered.reduce((s, e) => s + e.duration, 0).toFixed(0)}m</td>
                <td className="mono tabular" style={{ textAlign: "right" }}>{filtered.reduce((s, e) => s + e.day, 0).toFixed(0)}m</td>
                <td className="mono tabular" style={{ textAlign: "right" }}>{filtered.reduce((s, e) => s + e.night, 0).toFixed(0)}m</td>
                <td className="mono tabular" style={{ textAlign: "right" }}>{filtered.reduce((s, e) => s + e.bvlos, 0).toFixed(0)}m</td>
                <td className="mono tabular" style={{ textAlign: "right" }}>{filtered.reduce((s, e) => s + e.ldgs, 0)}</td>
                <td className="mono tabular" style={{ textAlign: "right" }}>{fmtDistLb(filtered.reduce((s, e) => s + (e.distanceM || 0), 0))}</td>
                <td/>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      {printOpen && <PrintPilotLogbookModal onClose={() => setPrintOpen(false)}
                       defaultPilotId={(pilotSel !== "all" && entries.find((e) => e.pilotName === pilotSel)?.pilotId) || window.__poUser?.id}/>}

      {/* Add entry modal */}
      {addOpen && (
        <Modal open onClose={closeAdd} size="lg" icon={addMode === "upload" ? "upload" : addMode === "manual" ? "edit" : "plus"}
               title={addMode === "upload" ? "Upload a flight log" : addMode === "manual" ? "Log a flight manually" : "Log a flight"}
               subtitle={addMode === "upload" ? "The log fills in the details and adds the GPS track" : addMode === "manual" ? "Type in the flight details" : "How do you want to add this flight?"}
               footer={
                 <>
                   {addMode && <button className="btn" style={{ marginRight: "auto" }} onClick={() => { clearLog(); setAddMode(null); }} disabled={uploading}><Icon name="arrowLeft" size={14}/> Back</button>}
                   <button className="btn" onClick={closeAdd} disabled={uploading}>Cancel</button>
                   {showForm && (
                     <button className="btn btn-primary" onClick={addEntry} disabled={uploading || parsing}>
                       {uploading ? <><span className="loading-spin"/> Saving…</> : <><Icon name="check" size={14}/> Log entry</>}
                     </button>
                   )}
                 </>
               }>
          {!addMode && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
              {[
                { k: "upload", ic: "upload", t: "Upload a flight log", d: "Recommended. Pick the log from the drone or controller. Date, time, duration and the GPS track are filled in for you.", f: LOG_HINT },
                { k: "manual", ic: "edit", t: "Enter manually", d: "No log file? Type in the date, aircraft and duration yourself.", f: "You can attach a log to the entry later." },
              ].map((o) => (
                <button key={o.k} onClick={() => setAddMode(o.k)}
                        style={{ textAlign: "left", cursor: "pointer", padding: 18, borderRadius: 12, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", display: "flex", flexDirection: "column", gap: 8 }}
                        onMouseEnter={(e) => { e.currentTarget.style.borderColor = "var(--accent)"; e.currentTarget.style.background = "var(--accent-soft)"; }}
                        onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--border)"; e.currentTarget.style.background = "var(--surface)"; }}>
                  <span style={{ width: 36, height: 36, borderRadius: 9, display: "grid", placeItems: "center", background: "var(--accent-soft)", color: "var(--accent)" }}><Icon name={o.ic} size={18}/></span>
                  <span style={{ fontSize: 14, fontWeight: 600 }}>{o.t}</span>
                  <span style={{ fontSize: 12.5, lineHeight: 1.5, color: "var(--text-2)" }}>{o.d}</span>
                  <span className="muted" style={{ fontSize: 11.5, lineHeight: 1.5 }}>{o.f}</span>
                </button>
              ))}
            </div>
          )}
          {addMode === "upload" && (
            <>
              <LogImportCard logFile={logFile} parsed={parsed} parsing={parsing} parseErr={parseErr} busy={uploading}
                             onPick={pickLog} onClear={clearLog}/>
              {parseErr && (
                <div style={{ marginTop: -4, marginBottom: 12, fontSize: 12.5 }}>
                  <button className="btn btn-sm" onClick={() => { setParseErr(""); setAddMode("manual"); }}><Icon name="edit" size={12}/> Enter the details manually instead</button>
                  <span className="muted" style={{ marginLeft: 8 }}>The file stays attached to the entry.</span>
                </div>
              )}
            </>
          )}
          {addMode === "manual" && logFile && (
            <div className="muted" style={{ fontSize: 12, marginBottom: 12 }}><Icon name="paperclip" size={11}/> {logFile.name} will be attached to this entry.</div>
          )}
          {showForm && (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <div className="field"><label className="field-label">Date</label><input className="input" type="date" value={form.date} onChange={e => setF("date", e.target.value)}/></div>
            <div className="field"><label className="field-label">Start time</label><input className="input" type="time" value={form.time} onChange={e => setF("time", e.target.value)}/></div>
            <div className="field"><label className="field-label">Aircraft</label>
              {typeof UAVS !== "undefined" && UAVS.length ? (
                <select className="select" value={form.aircraft} onChange={e => setF("aircraft", e.target.value)}>
                  {UAVS.map(u => <option key={u.id} value={u.id}>{u.id} — {u.model}</option>)}
                </select>
              ) : (
                <input className="input" value={form.aircraft} onChange={e => setF("aircraft", e.target.value)} placeholder="Type / registration"/>
              )}
            </div>
            <div className="field"><label className="field-label">Role</label>
              <select className="select" value={form.role} onChange={e => setF("role", e.target.value)}><option>PIC</option><option>Co-pilot</option><option>Observer</option><option>Trainee</option></select>
            </div>
            <div className="field" style={{ gridColumn: "span 2" }}><label className="field-label">Coverage area</label><input className="input" value={form.area} onChange={e => setF("area", e.target.value)} placeholder="e.g. North Perimeter"/></div>
            <div className="field"><label className="field-label">Total duration (min)</label><input className="input" type="number" min="0" value={form.duration} onChange={e => setF("duration", e.target.value)}/></div>
            <div className="field"><label className="field-label">Of which: night (min)</label><input className="input" type="number" min="0" value={form.night} onChange={e => setF("night", e.target.value)}/></div>
            <div className="field"><label className="field-label">BVLOS (min)</label><input className="input" type="number" min="0" value={form.bvlos} onChange={e => setF("bvlos", e.target.value)}/></div>
            <div className="field"><label className="field-label">Landings</label><input className="input" type="number" min="0" value={form.ldgs} onChange={e => setF("ldgs", e.target.value)}/></div>
            <div className="field" style={{ gridColumn: "span 2" }}><label className="field-label">Notes</label><textarea className="input" rows="2" value={form.notes} onChange={e => setF("notes", e.target.value)} placeholder="Optional — conditions, anomalies, training focus…"/></div>
            {(window.AIRCRAFT || []).some((a) => a.id === form.aircraft) && (
              <label style={{ gridColumn: "span 2", display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12.5, lineHeight: 1.45 }}>
                <input type="checkbox" checked={countOnAc} onChange={(e) => setCountOnAc(e.target.checked)} style={{ marginTop: 2 }}/>
                <span>Add this flight to <b>{form.aircraft}</b>'s hours and flight count <span className="muted">— so maintenance schedules include it. Leave off if the aircraft's totals already cover it.</span></span>
              </label>
            )}

          </div>
          )}
        </Modal>
      )}

      {trackEntry && <FlightTrackModal flightId={trackEntry.trackOn === "flight" ? trackEntry.flightId : undefined} entryId={trackEntry.trackOn === "entry" ? trackEntry.id : undefined}
                                       title={trackEntry.flightCode !== "—" ? trackEntry.flightCode : `${trackEntry.aircraft} · ${trackEntry.date}`}
                                       subtitle={`${trackEntry.area || ""} · ${trackEntry.pilotName} · ${trackEntry.date}`} onClose={() => setTrackEntry(null)}/>}

      {/* Entry detail */}
      {entryDetail && (
        <Modal open onClose={() => setEntryDetail(null)} title={entryDetail.flightCode} subtitle={`${entryDetail.area || entryDetail.pilotName} · ${entryDetail.date}`} icon="reports"
               footer={<>
                 <button className="btn" onClick={() => setEntryDetail(null)}>Close</button>
                 {entryDetail.logPath && <button className="btn" onClick={() => downloadEntryLog(entryDetail, toast)}><Icon name="download" size={14}/> Download log</button>}
                 {entryDetail.trackPoints > 0 && <button className="btn btn-primary" onClick={() => setTrackEntry(entryDetail)}><Icon name="pin" size={14}/> View track & replay</button>}
               </>}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, fontSize: 13 }}>
            {[
              ["Aircraft", `${entryDetail.aircraft} (${entryDetail.model})`],
              ["Role", entryDetail.role],
              ["Total", `${entryDetail.duration} min`],
              ["Day / Night", `${entryDetail.day} / ${entryDetail.night} min`],
              ["VLOS / BVLOS", `${entryDetail.vlos} / ${entryDetail.bvlos} min`],
              ["Landings", entryDetail.ldgs],
              ["Flight mode", entryDetail.mode],
              ["Time", entryDetail.time || "—"],
              ["Distance flown", fmtDistLb(entryDetail.distanceM)],
              ["Max altitude", entryDetail.maxAltM != null ? `${Math.round(entryDetail.maxAltM)} m` : "—"],
              ["Max range from home", fmtDistLb(entryDetail.maxHomeM)],
              ["Track points", entryDetail.trackPoints || "—"],
              ["Track source", entryDetail.trackSource || "—"],
              ...(entryDetail.logMeta?.firmware || entryDetail.logMeta?.vehicle ? [["Autopilot", [entryDetail.logMeta.vehicle, entryDetail.logMeta.firmware].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(" · ")]] : []),
            ].map(([k, v]) => (
              <div key={k}>
                <div style={{ fontSize: 11, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.05em" }}>{k}</div>
                <div className="mono" style={{ marginTop: 3, fontWeight: 500 }}>{v}</div>
              </div>
            ))}
          </div>
          <EntryLogActions entry={entryDetail} onChanged={async () => {
            await window.__poRefresh?.();
            const fresh = (window.LOGBOOK_ENTRIES || []).find((x) => x.id === entryDetail.id);
            if (fresh) setEntryDetail(fresh);
          }}/>
          {entryDetail.logPath && (
            <div style={{ marginTop: 16, paddingTop: 14, borderTop: "1px solid var(--border)" }}>
              <div style={{ fontSize: 11, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: 6 }}>Attached flight log</div>
              <div className="row" style={{ gap: 8, alignItems: "center" }}>
                <Icon name="reports" size={14}/>
                <span className="mono" style={{ fontSize: 12.5, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{entryDetail.logName || "flight log"}</span>
                {entryDetail.logSize ? <span className="muted" style={{ fontSize: 11.5 }}>{fmtSize(entryDetail.logSize)}</span> : null}
                <button className="btn btn-sm" onClick={() => downloadEntryLog(entryDetail, toast)}><Icon name="download" size={12}/> Download</button>
              </div>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}

// ---- Flight-log import (migration 0044) ------------------------------------
// Pick / drop a log → parsed in a worker → preview track + stats. The raw file
// is still attached to the entry for the record.
function LogImportCard({ logFile, parsed, parsing, parseErr, busy, onPick, onClear }) {
  const [drag, setDrag] = lbUseState(false);
  const pick = (f) => { if (f && !busy) onPick(f); };
  const latlngs = lbUseMemo(() => (parsed?.points || []).map((p) => [p.lat, p.lng]), [parsed]);
  const box = (style, color) => ({ border: `1px ${style} ${color}`, borderRadius: 10, padding: 14, marginBottom: 14 });

  if (!logFile) {
    return (
      <div style={{ ...box("dashed", drag ? "var(--accent)" : "var(--border)"), textAlign: "center", padding: "28px 14px", background: drag ? "var(--accent-soft)" : "var(--bg-subtle)" }}
           onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
           onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files?.[0]); }}>
        <Icon name="upload" size={20} style={{ color: "var(--text-3)" }}/>
        <div style={{ fontWeight: 600, fontSize: 13, marginTop: 6 }}>Drop your flight log here</div>
        <div className="muted" style={{ fontSize: 12, margin: "4px 0 10px", lineHeight: 1.5 }}>
          or choose the file — {LOG_HINT} · max {LOG_MAX_MB} MB.<br/>DJI app logs: export them to CSV first (airdata.com or phantomhelp.com/logviewer).
        </div>
        <label className="btn btn-sm" style={{ cursor: "pointer", display: "inline-flex" }}>
          <Icon name="upload" size={12}/> Choose log file
          <input type="file" accept={LOG_EXT.join(",")} style={{ display: "none" }} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }}/>
        </label>
      </div>
    );
  }
  return (
    <div style={box("solid", "var(--border)")}>
      <div className="row" style={{ gap: 8, alignItems: "center" }}>
        <Icon name="reports" size={14}/>
        <span className="mono" style={{ fontSize: 12, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{logFile.name}</span>
        <span className="muted" style={{ fontSize: 11.5 }}>{fmtSize(logFile.size)}</span>
        <button className="btn btn-sm" onClick={onClear} disabled={busy} title="Remove"><Icon name="close" size={12}/></button>
      </div>
      {parsing && <div className="muted" style={{ fontSize: 12.5, marginTop: 10 }}><span className="loading-spin"/> Reading log…</div>}
      {parseErr && (
        <div style={{ marginTop: 10, padding: "8px 10px", borderRadius: 8, fontSize: 12, lineHeight: 1.5, background: "color-mix(in oklab, var(--warning) 12%, transparent)", color: "var(--text)" }}>
          <Icon name="warn" size={12} style={{ verticalAlign: "-2px", color: "var(--warning)" }}/> {parseErr}
          <div className="muted" style={{ marginTop: 2 }}>You can still save the entry by hand — the file will be attached for the record.</div>
        </div>
      )}
      {parsed && (
        <div style={{ marginTop: 10 }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 14px", fontSize: 12, marginBottom: 8 }}>
            <span className="badge" style={{ background: "var(--accent-soft)", color: "var(--accent)" }}>{parsed.format}</span>
            {parsed.meta?.firmware && <span className="muted">{parsed.meta.firmware}</span>}
            <span className="mono">{fmtDistLb(parsed.stats.distanceM)}</span>
            <span className="mono">max {parsed.stats.maxAltM != null ? Math.round(parsed.stats.maxAltM) + " m" : "—"}</span>
            <span className="mono">range {fmtDistLb(parsed.stats.maxHomeM)}</span>
            <span className="mono">{Math.round(parsed.durationS / 60)} min</span>
            <span className="muted mono">{parsed.points.length} pts</span>
          </div>
          {latlngs.length > 1 && (
            <MapCanvas basemap="satellite" height={190} showLegend={false} fitMaxZoom={18} fitSig={"import:" + logFile.name + latlngs.length}
                       flightPaths={[{ latlngs, color: "#f59e0b", dashed: false, weight: 3, fit: true }]}
                       pins={[{ id: "home", lat: latlngs[0][0], lng: latlngs[0][1], color: "#16a34a", label: "Take-off" }]}/>
          )}
          {(parsed.warnings || []).map((w) => (
            <div key={w} style={{ fontSize: 11.5, marginTop: 6, color: "var(--warning)" }}><Icon name="info" size={11} style={{ verticalAlign: "-1px" }}/> {w}</div>
          ))}
          <div className="muted" style={{ fontSize: 11.5, marginTop: 6 }}>Date, start time, duration and night time were filled from the log — check them below.</div>
        </div>
      )}
    </div>
  );
}

// Detail-view actions for manual entries: import a track from the attached log,
// attach + import a new log, or add the flight to the aircraft's hours.
function EntryLogActions({ entry, onChanged }) {
  const toast = useToast();
  const [busy, setBusy] = lbUseState("");
  const me = window.__poUser || {};
  const canEdit = entry.pilotId === me.id || !!me.isAdmin;
  if (entry.flightId || !canEdit) return null;   // live flights: track + hours come from the mission itself
  const ac = (window.AIRCRAFT || []).find((a) => a.id === entry.aircraft);
  const sb = window.__supabase;
  const startedISO = entry.startedAt || (entry.date ? new Date(`${entry.date}T12:00`).toISOString() : null);

  async function importFrom(file) {
    const parsed = await window.parseLogFile(file);
    const st = await window.importTrackToEntry(sb, entry.id, parsed, startedISO);
    toast({ kind: "success", title: "Track imported", msg: `${parsed.format} · ${fmtDistLb(st?.distance_m != null ? Number(st.distance_m) : null)} · ${st?.points} points` });
  }
  async function extract() {
    setBusy("extract");
    try {
      const { data, error } = await sb.storage.from("media").createSignedUrl(entry.logPath, 600);
      if (error || !data?.signedUrl) throw new Error(error?.message || "Could not fetch the attached log.");
      const blob = await (await fetch(data.signedUrl)).blob();
      await importFrom(new File([blob], entry.logName || "flight.log"));
      await onChanged();
    } catch (e) { toast({ kind: "warn", title: "Could not import the track", msg: e.message }); }
    setBusy("");
  }
  async function attach(file) {
    if (!file) return;
    if (file.size > LOG_MAX_MB * 1e6) { toast({ kind: "warn", title: "File too large", msg: `Logs must be under ${LOG_MAX_MB} MB.` }); return; }
    setBusy("attach");
    try {
      const path = `${entry.pilotId || me.id}/logs/${Date.now()}_${file.name.replace(/[^\w.\-]/g, "_")}`;
      const up = await sb.storage.from("media").upload(path, file, { upsert: false, contentType: "application/octet-stream" });
      if (up.error) throw new Error(up.error.message);
      const { error } = await sb.from("logbook_entries").update({ log_path: path, log_name: file.name, log_size: file.size }).eq("id", entry.id);
      if (error) { sb.storage.from("media").remove([path]).catch(() => {}); throw new Error(error.message); }
      try { await importFrom(file); }
      catch (e) { toast({ kind: "warn", title: "Log attached, track not imported", msg: e.message }); }
      await onChanged();
    } catch (e) { toast({ kind: "warn", title: "Could not attach the log", msg: e.message }); }
    setBusy("");
  }
  async function countOnAircraft() {
    if (!confirm(`Add ${entry.duration} min and 1 flight to ${ac.id}'s totals? Do this only if the aircraft's hours don't already include this flight.`)) return;
    setBusy("count");
    const { error } = await sb.rpc("count_entry_on_aircraft", { p_entry: entry.id, p_aircraft: ac.dbId });
    if (error) toast({ kind: "warn", title: "Not added", msg: /ALREADY_COUNTED/.test(error.message) ? "Already counted on an aircraft." : error.message });
    else { toast({ kind: "success", title: "Added to aircraft hours", msg: `+${(entry.duration / 60).toFixed(1)} h on ${ac.id}` }); await onChanged(); }
    setBusy("");
  }

  const showExtract = entry.logPath && !entry.trackPoints;
  const showAttach = !entry.logPath;
  const showCount = ac && !entry.countedOnAircraft;
  if (!showExtract && !showAttach && !showCount && !entry.countedOnAircraft) return null;
  return (
    <div style={{ marginTop: 16, paddingTop: 14, borderTop: "1px solid var(--border)", display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
      {showExtract && <button className="btn btn-sm btn-primary" onClick={extract} disabled={!!busy}>{busy === "extract" ? <span className="loading-spin"/> : <Icon name="pin" size={12}/>} Import track from attached log</button>}
      {showAttach && (
        <label className="btn btn-sm" style={{ cursor: busy ? "default" : "pointer", display: "inline-flex", opacity: busy ? 0.6 : 1 }}>
          {busy === "attach" ? <span className="loading-spin"/> : <Icon name="upload" size={12}/>} Attach & import a flight log
          <input type="file" accept={LOG_EXT.join(",")} style={{ display: "none" }} disabled={!!busy} onChange={(e) => { attach(e.target.files?.[0]); e.target.value = ""; }}/>
        </label>
      )}
      {showCount && <button className="btn btn-sm" onClick={countOnAircraft} disabled={!!busy}>{busy === "count" ? <span className="loading-spin"/> : <Icon name="wrench" size={12}/>} Add to {ac.id} hours</button>}
      {entry.countedOnAircraft && <span className="muted" style={{ fontSize: 12 }}><Icon name="check" size={11}/> Counted in {(window.AIRCRAFT || []).find((a) => a.dbId === entry.aircraftDbId)?.id || "aircraft"} hours</span>}
    </div>
  );
}

// ---- Pilot documents & currency (migration 0043) ---------------------------
// Licences, medicals, insurance… with expiry dates and an optional scan. Pilots
// manage their own; admins manage anyone's. The gateway raises in-app alerts at
// 30 days, 7 days and on expiry.
const DOC_KINDS = [
  "RPAS pilot licence (NCAA)", "Medical certificate", "Insurance", "Operator certificate (ROC)",
  "Type rating / training", "Radio licence", "ID / security clearance", "Other",
];
const DOC_EXT = ".pdf,.jpg,.jpeg,.png,.webp";
const DOC_MAX_MB = 15;

function docTone(c) { return c.status === "valid" ? "var(--success)" : c.status === "warn" ? "var(--warning)" : "var(--danger)"; }

async function openDocFile(c, toast) {
  const { data, error } = await window.__supabase.storage.from("media").createSignedUrl(c.filePath, 600);
  if (error || !data?.signedUrl) { toast({ kind: "warn", title: "Could not open file", msg: error?.message || "" }); return; }
  window.open(data.signedUrl, "_blank", "noopener");
}

function PilotDocumentsCard({ pilotName }) {
  window.usePoDataRefresh?.();
  const toast = useToast();
  const me = window.__poUser || {};
  const isAdmin = !!me.isAdmin;
  const roster = window.TEAM_ROSTER || [];
  const all = window.CURRENCIES || [];
  // Whose documents: the logbook's selected pilot, else me (admins see all on "All pilots").
  const sel = pilotName && pilotName !== "all" ? roster.find((p) => p.name === pilotName) : null;
  const showAll = !sel && pilotName === "all" && isAdmin;
  const pilotId = sel?.id || me.id;
  const docs = all.filter((c) => showAll || c.pilotId === pilotId)
    .sort((a, b) => (a.days ?? 1e9) - (b.days ?? 1e9));
  const attention = docs.filter((c) => c.status !== "valid").length;
  const canEditFor = (pid) => isAdmin || pid === me.id;
  const [editing, setEditing] = lbUseState(null);

  return (
    <div className="card" style={{ marginBottom: "var(--density-gap)" }}>
      <div className="card-head">
        <div className="card-title">Documents & currency {sel && sel.id !== me.id ? <span className="muted" style={{ fontWeight: 400 }}>· {sel.name}</span> : null}</div>
        <div className="muted" style={{ fontSize: 12, marginLeft: 12, color: attention ? "var(--warning)" : undefined, fontWeight: attention ? 600 : 400 }}>
          {docs.length === 0 ? "No documents on file" : attention ? `${attention} item${attention > 1 ? "s" : ""} need attention` : "All current"}
        </div>
        {canEditFor(pilotId) && (
          <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={() => setEditing({ _new: true, pilotId })}>
            <Icon name="plus" size={12}/> Add document
          </button>
        )}
      </div>
      <div className="card-body" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 12 }}>
        {docs.length === 0 && (
          <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.55 }}>
            Add the pilot's RPAS licence, medical and insurance with their expiry dates. Pilot Ops will warn 30 days and 7 days before they lapse.
          </div>
        )}
        {docs.map((c) => {
          const tone = docTone(c);
          return (
            <div key={c.id} onClick={() => canEditFor(c.pilotId) && setEditing(c)}
                 style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 14, background: "var(--surface)", display: "flex", flexDirection: "column", gap: 8, cursor: canEditFor(c.pilotId) ? "pointer" : "default" }}>
              <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                <div style={{ width: 8, height: 8, borderRadius: 4, background: tone, marginTop: 5, flexShrink: 0 }}/>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 11, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.05em" }}>{c.kind}{showAll ? ` · ${c.pilotName}` : ""}</div>
                  <div style={{ fontSize: 13, fontWeight: 600, marginTop: 2 }}>{c.label}</div>
                </div>
                {c.filePath && (
                  <button className="btn btn-sm" title={c.fileName || "Open file"} onClick={(e) => { e.stopPropagation(); openDocFile(c, toast); }}><Icon name="paperclip" size={12}/></button>
                )}
              </div>
              {c.note && <div style={{ fontSize: 11.5, color: "var(--text-3)", lineHeight: 1.5 }}>{c.note}</div>}
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 4, paddingTop: 8, borderTop: "1px solid var(--border)" }}>
                <span className="mono" style={{ fontSize: 11.5, color: "var(--text-2)" }}>{c.expiresOn ? "Expires " + c.expiresOn : "No expiry"}</span>
                {c.days != null && (
                  <span style={{ fontSize: 11.5, fontWeight: 600, color: tone }}>
                    {c.days < 0 ? "Expired" : c.days === 0 ? "Expires today" : c.days <= 60 ? `${c.days} day${c.days === 1 ? "" : "s"}` : `${Math.round(c.days / 30)} mo`}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {editing && <DocumentModal doc={editing} onClose={() => setEditing(null)}/>}
    </div>
  );
}

function DocumentModal({ doc, onClose }) {
  const isNew = !!doc._new;
  const toast = useToast();
  const isAdmin = !!window.__poUser?.isAdmin;
  const roster = window.TEAM_ROSTER || [];
  const [f, setF] = lbUseState(() => ({
    pilotId: doc.pilotId || window.__poUser?.id || "",
    kind: doc.kind || DOC_KINDS[0], title: doc.title || "", docNumber: doc.docNumber || "",
    issuedOn: doc.issuedOn || "", expiresOn: doc.expiresOn || "", notes: doc.notes || "",
  }));
  const [file, setFile] = lbUseState(null);
  const [busy, setBusy] = lbUseState(false);
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));

  async function save() {
    const sb = window.__supabase;
    if (!f.pilotId || !f.kind) { toast({ kind: "warn", title: "Missing details", msg: "Choose the pilot and document type." }); return; }
    if (f.issuedOn && f.expiresOn && f.expiresOn < f.issuedOn) { toast({ kind: "warn", title: "Check the dates", msg: "Expiry is before the issue date." }); return; }
    setBusy(true);
    let filePath = doc.filePath || null, fileName = doc.fileName || null, uploaded = null;
    if (file) {
      if (file.size > DOC_MAX_MB * 1e6) { setBusy(false); toast({ kind: "warn", title: "File too large", msg: `Max ${DOC_MAX_MB} MB.` }); return; }
      const safe = file.name.replace(/[^\w.\-]/g, "_");
      const path = `${f.pilotId}/docs/${Date.now()}_${safe}`;
      const up = await sb.storage.from("media").upload(path, file, { upsert: false, contentType: file.type || "application/octet-stream" });
      if (up.error) { setBusy(false); toast({ kind: "warn", title: "Upload failed", msg: up.error.message }); return; }
      uploaded = path; filePath = path; fileName = file.name;
    }
    const row = {
      pilot_id: f.pilotId, type: f.kind, title: f.title.trim() || null, doc_number: f.docNumber.trim() || null,
      issued_on: f.issuedOn || null, expires_at: f.expiresOn || null, notes: f.notes.trim() || null,
      file_path: filePath, file_name: fileName, updated_at: new Date().toISOString(),
    };
    const { error } = isNew ? await sb.from("currencies").insert(row) : await sb.from("currencies").update(row).eq("id", doc.id);
    setBusy(false);
    if (error) {
      if (uploaded) sb.storage.from("media").remove([uploaded]).catch(() => {});
      toast({ kind: "warn", title: "Save failed", msg: error.message }); return;
    }
    // Replaced the scan → drop the old file.
    if (uploaded && doc.filePath && doc.filePath !== uploaded) sb.storage.from("media").remove([doc.filePath]).catch(() => {});
    toast({ kind: "success", title: isNew ? "Document added" : "Document updated", msg: f.title || f.kind });
    await window.__poRefresh?.();
    onClose();
  }

  async function remove() {
    if (!confirm(`Delete “${doc.label}”? This can't be undone.`)) return;
    const sb = window.__supabase;
    setBusy(true);
    const { error } = await sb.from("currencies").delete().eq("id", doc.id);
    setBusy(false);
    if (error) { toast({ kind: "warn", title: "Delete failed", msg: error.message }); return; }
    if (doc.filePath) sb.storage.from("media").remove([doc.filePath]).catch(() => {});
    toast({ kind: "success", title: "Document deleted", msg: doc.label });
    await window.__poRefresh?.();
    onClose();
  }

  return (
    <Modal open onClose={() => !busy && onClose()} title={isNew ? "Add document" : "Edit document"} subtitle="Licence, medical, insurance or other credential" icon="doc"
           footer={<>
             {!isNew && <button className="btn" style={{ marginRight: "auto", color: "var(--danger)" }} onClick={remove} disabled={busy}><Icon name="trash" size={14}/> Delete</button>}
             <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
             <button className="btn btn-primary" onClick={save} disabled={busy}>{busy ? <span className="loading-spin"/> : <Icon name="check" size={14}/>} Save</button>
           </>}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        {isAdmin && (
          <div className="field" style={{ gridColumn: "span 2" }}><label className="field-label">Pilot</label>
            <select className="select" value={f.pilotId} onChange={(e) => set("pilotId", e.target.value)} disabled={!isNew}>
              {roster.map((p) => <option key={p.id} value={p.id}>{p.name}{p.role ? ` · ${p.role}` : ""}</option>)}
            </select>
          </div>
        )}
        <div className="field"><label className="field-label">Type</label>
          <select className="select" value={f.kind} onChange={(e) => set("kind", e.target.value)}>
            {[...new Set([...DOC_KINDS, f.kind])].map((k) => <option key={k}>{k}</option>)}
          </select>
        </div>
        <div className="field"><label className="field-label">Title <span className="muted" style={{ fontWeight: 400 }}>· optional</span></label>
          <input className="input" value={f.title} onChange={(e) => set("title", e.target.value)} placeholder="e.g. NCAA RPA licence — Multirotor"/>
        </div>
        <div className="field"><label className="field-label">Document number</label>
          <input className="input mono" value={f.docNumber} onChange={(e) => set("docNumber", e.target.value)}/>
        </div>
        <div className="field"><label className="field-label">Issued</label>
          <input className="input mono" type="date" value={f.issuedOn} onChange={(e) => set("issuedOn", e.target.value)}/>
        </div>
        <div className="field"><label className="field-label">Expires <span className="muted" style={{ fontWeight: 400 }}>· leave empty if it doesn't</span></label>
          <input className="input mono" type="date" value={f.expiresOn} onChange={(e) => set("expiresOn", e.target.value)}/>
        </div>
        <div className="field"><label className="field-label">Scan / copy <span className="muted" style={{ fontWeight: 400 }}>· PDF or image, max {DOC_MAX_MB} MB</span></label>
          {file || doc.fileName ? (
            <div className="row" style={{ gap: 8, alignItems: "center", border: "1px solid var(--border)", borderRadius: 8, padding: "6px 10px" }}>
              <Icon name="paperclip" size={13}/>
              <span className="mono" style={{ fontSize: 12, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{file ? file.name : doc.fileName}</span>
              <label className="btn btn-sm" style={{ cursor: "pointer" }}>Replace
                <input type="file" accept={DOC_EXT} style={{ display: "none" }} onChange={(e) => { const x = e.target.files?.[0]; if (x) setFile(x); e.target.value = ""; }}/>
              </label>
            </div>
          ) : (
            <label className="btn" style={{ cursor: "pointer", display: "inline-flex" }}><Icon name="upload" size={14}/> Choose file
              <input type="file" accept={DOC_EXT} style={{ display: "none" }} onChange={(e) => { const x = e.target.files?.[0]; if (x) setFile(x); e.target.value = ""; }}/>
            </label>
          )}
        </div>
        <div className="field" style={{ gridColumn: "span 2" }}><label className="field-label">Notes</label>
          <textarea className="input" rows="2" value={f.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Optional — ratings, restrictions, issuing office…"/>
        </div>
      </div>
    </Modal>
  );
}

Object.assign(window, { LogbookView });
