import React from "react";
import { fetchForecast, fetchKp, weatherFor, kpFor, zoneConflicts, zoneShape, assessRisk, compass, RISK_QUESTIONS, RISK_LEVELS } from "../api/planning.js";
// Pilot Ops — Mission planner (Phase 3, migration 0045): ops calendar, planned
// missions with forecast / Kp / no-fly-zone checks and an informational risk
// score, and the org's no-fly zones.
// Decision 2026-12-23: no admin approval and no supervisor sign-off — any member
// can plan; the risk score is a record, never a gate.
const { useState: mpUseState, useMemo: mpUseMemo, useEffect: mpUseEffect, useRef: mpUseRef } = React;

const pad2 = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const hm = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const fmtWhen = (iso) => new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const fmtTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const levelOf = (id) => RISK_LEVELS.find((l) => l.id === id) || null;
const me = () => window.__poUser || {};

function usePlannerData() {
  const [, bump] = mpUseState(0);
  mpUseEffect(() => {
    const h = () => bump((n) => n + 1);
    window.addEventListener("po:data", h);
    return () => window.removeEventListener("po:data", h);
  }, []);
  return {
    plans: window.MISSION_PLANS || [], zones: window.NO_FLY_ZONES || [],
    aircraft: window.AIRCRAFT || [], roster: window.TEAM_ROSTER || [], stations: window.STATIONS || [],
  };
}
const refresh = () => window.__poRefresh?.();

function RiskBadge({ level, score, size = "sm" }) {
  const l = levelOf(level);
  if (!l) return <span className="muted" style={{ fontSize: 12 }}>—</span>;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 5, padding: size === "lg" ? "4px 10px" : "2px 8px", borderRadius: 999, fontSize: size === "lg" ? 13 : 11.5, fontWeight: 600,
                   color: l.color, background: `color-mix(in oklab, ${l.color} 14%, transparent)` }}>
      <span style={{ width: 7, height: 7, borderRadius: "50%", background: l.color }}/>{l.label}{score != null ? <span className="mono" style={{ fontWeight: 500 }}> · {score}</span> : null}
    </span>
  );
}
const STATUS_STYLE = {
  planned: { label: "Planned", color: "var(--accent)" },
  flown: { label: "Flown", color: "var(--success)" },
  cancelled: { label: "Cancelled", color: "var(--text-3)" },
};
function StatusPill({ status }) {
  const s = STATUS_STYLE[status] || STATUS_STYLE.planned;
  return <span style={{ fontSize: 11.5, fontWeight: 600, color: s.color }}>{s.label}</span>;
}

// ---- Main view --------------------------------------------------------------
function MissionPlannerView({ basemap = "satellite" }) {
  const { plans, zones } = usePlannerData();
  const [tab, setTab] = mpUseState("calendar");
  const [editing, setEditing] = mpUseState(null);     // {plan?} | {date}
  const [detailId, setDetailId] = mpUseState(null);
  const [zoneEdit, setZoneEdit] = mpUseState(null);
  const detail = plans.find((p) => p.id === detailId) || null;
  const now = Date.now();
  const upcoming = plans.filter((p) => p.status === "planned" && Date.parse(p.end) >= now);
  const next7 = upcoming.filter((p) => Date.parse(p.start) <= now + 7 * 86400e3);
  const highRisk = upcoming.filter((p) => p.riskLevel === "high").length;
  const isAdmin = !!me().isAdmin;

  return (
    <div className="main-content">
      <div className="page-head">
        <div>
          <h1 className="page-title">Mission planner</h1>
          <div className="page-sub">Plan missions ahead — check the forecast, geomagnetic activity and no-fly zones, and record a risk assessment.</div>
        </div>
        <div className="page-actions">
          <button className="btn btn-primary" onClick={() => setEditing({})}><Icon name="plus" size={14}/> Plan a mission</button>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "var(--density-gap)", marginBottom: "var(--density-gap)" }}>
        {[
          ["Upcoming", upcoming.length, "planned missions", "calendar"],
          ["Next 7 days", next7.length, next7[0] ? `next: ${fmtWhen(next7[0].start)}` : "nothing scheduled", "clock"],
          ["High risk", highRisk, "upcoming, by assessment", "warn"],
          ["No-fly zones", zones.length, isAdmin ? "managed by admins (you)" : "set by your admins", "shield"],
        ].map(([k, v, sub, ic]) => (
          <div key={k} className="card"><div className="card-body">
            <div className="muted" style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}><Icon name={ic} size={12}/> {k}</div>
            <div className="mono" style={{ fontSize: 26, fontWeight: 600, marginTop: 4, color: k === "High risk" && v ? "var(--danger)" : "var(--text)" }}>{v}</div>
            <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>{sub}</div>
          </div></div>
        ))}
      </div>

      <div className="card">
        <div className="card-head" style={{ gap: 12, flexWrap: "wrap" }}>
          <div className="row" style={{ gap: 4 }}>
            {[
              { k: "calendar", l: "Calendar", ic: "calendar" },
              { k: "list", l: "Upcoming", ic: "reports", c: upcoming.length },
              { k: "zones", l: "No-fly zones", ic: "shield", c: zones.length },
            ].map((o) => (
              <button key={o.k} onClick={() => setTab(o.k)}
                      style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "7px 12px", borderRadius: 6, border: "none",
                               background: tab === o.k ? "var(--accent-soft)" : "transparent", color: tab === o.k ? "var(--accent)" : "var(--text-2)",
                               fontSize: 12.5, fontWeight: 500, cursor: "pointer" }}>
                <Icon name={o.ic} size={12}/> {o.l}
                {o.c != null && <span className="mono" style={{ fontSize: 10.5, color: "var(--text-3)", marginLeft: 4 }}>{o.c}</span>}
              </button>
            ))}
          </div>
        </div>
        {tab === "calendar" && <PlannerCalendar plans={plans} onOpen={setDetailId} onNew={(date) => setEditing({ date })}/>}
        {tab === "list" && <PlanList plans={plans} onOpen={setDetailId}/>}
        {tab === "zones" && <ZonesPanel zones={zones} basemap={basemap} isAdmin={isAdmin} onEdit={setZoneEdit}/>}
      </div>

      {editing && <PlanModal plan={editing.plan} date={editing.date} basemap={basemap}
                             onClose={() => setEditing(null)} onSaved={(id) => { setEditing(null); setDetailId(id); }}/>}
      {detail && !editing && <PlanDetailModal plan={detail} basemap={basemap} onClose={() => setDetailId(null)}
                                              onEdit={() => setEditing({ plan: detail })}/>}
      {zoneEdit && <ZoneModal zone={zoneEdit.id ? zoneEdit : null} basemap={basemap} onClose={() => setZoneEdit(null)}/>}
    </div>
  );
}

// ---- Calendar -----------------------------------------------------------------
function PlannerCalendar({ plans, onOpen, onNew }) {
  const [cursor, setCursor] = mpUseState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [showCompliance, setShowCompliance] = mpUseState(true);
  const today = ymd(new Date());

  // Monday-first grid covering the month.
  const days = mpUseMemo(() => {
    const first = new Date(cursor), lead = (first.getDay() + 6) % 7;
    const start = new Date(first); start.setDate(1 - lead);
    const cells = [];
    for (let i = 0; i < 42; i++) { const d = new Date(start); d.setDate(start.getDate() + i); cells.push(d); }
    return cells.slice(0, cells[35].getMonth() === cursor.getMonth() ? 42 : 35);
  }, [cursor]);

  // Events by local date: plans + (optional) maintenance due dates + document expiries.
  const byDay = mpUseMemo(() => {
    const m = {};
    const push = (k, ev) => { (m[k] = m[k] || []).push(ev); };
    plans.forEach((p) => push(ymd(new Date(p.start)), { kind: "plan", plan: p, sort: Date.parse(p.start) }));
    if (showCompliance) {
      (window.MAINTENANCE || []).forEach((mx) => {
        if (mx.status === "done" || mx.status === "cancelled") return;
        let due = mx.dueDate ? new Date(mx.dueDate + "T00:00:00") : null;
        if (mx.daysLeft != null) { due = new Date(); due.setHours(0, 0, 0, 0); due.setDate(due.getDate() + mx.daysLeft); }
        if (due) push(ymd(due), { kind: "mx", label: `${mx.type} · ${mx.aircraft}`, state: mx.state, sort: 1e15 });
      });
      (window.CURRENCIES || []).forEach((c) => {
        if (c.expiresOn) push(c.expiresOn, { kind: "doc", label: `${c.label} expires${c.pilotName && c.pilotName !== "—" ? " · " + c.pilotName : ""}`, sort: 1e15 + 1 });
      });
    }
    Object.values(m).forEach((a) => a.sort((x, y) => x.sort - y.sort));
    return m;
  }, [plans, showCompliance]);

  const go = (n) => setCursor((c) => new Date(c.getFullYear(), c.getMonth() + n, 1));
  return (
    <div className="card-body">
      <div className="row" style={{ gap: 8, alignItems: "center", marginBottom: 12, flexWrap: "wrap" }}>
        <button className="btn btn-sm" onClick={() => go(-1)} title="Previous month"><Icon name="arrowLeft" size={12}/></button>
        <button className="btn btn-sm" onClick={() => { const d = new Date(); setCursor(new Date(d.getFullYear(), d.getMonth(), 1)); }}>Today</button>
        <button className="btn btn-sm" onClick={() => go(1)} title="Next month"><Icon name="arrowRight" size={12}/></button>
        <div style={{ fontWeight: 600, fontSize: 15, marginLeft: 6 }}>{cursor.toLocaleDateString([], { month: "long", year: "numeric" })}</div>
        <label className="muted" style={{ marginLeft: "auto", fontSize: 12, display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
          <input type="checkbox" checked={showCompliance} onChange={(e) => setShowCompliance(e.target.checked)}/> Show maintenance & document dates
        </label>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" }}>
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
          <div key={d} className="muted" style={{ fontSize: 11, fontWeight: 600, padding: "6px 8px", background: "var(--bg-subtle)", borderBottom: "1px solid var(--border)" }}>{d}</div>
        ))}
        {days.map((d, i) => {
          const k = ymd(d), evs = byDay[k] || [], inMonth = d.getMonth() === cursor.getMonth(), isToday = k === today;
          const past = k < today;
          return (
            <div key={k} onClick={() => !past && onNew(k)} title={past ? "" : "Plan a mission on this day"}
                 style={{ minHeight: 96, padding: 6, borderRight: (i % 7) < 6 ? "1px solid var(--border)" : "none", borderBottom: "1px solid var(--border)",
                          background: inMonth ? "var(--surface)" : "var(--bg-subtle)", cursor: past ? "default" : "pointer", display: "flex", flexDirection: "column", gap: 3, minWidth: 0 }}>
              <div style={{ fontSize: 11.5, fontWeight: isToday ? 700 : 500, color: isToday ? "var(--accent)" : inMonth ? "var(--text-2)" : "var(--text-3)" }}>
                {isToday ? <span style={{ background: "var(--accent)", color: "white", borderRadius: 999, padding: "1px 6px" }}>{d.getDate()}</span> : d.getDate()}
              </div>
              {evs.slice(0, 4).map((ev, j) => ev.kind === "plan" ? (
                <button key={j} onClick={(e) => { e.stopPropagation(); onOpen(ev.plan.id); }} title={`${ev.plan.code} · ${ev.plan.title}`}
                        style={{ textAlign: "left", border: "none", cursor: "pointer", borderRadius: 5, padding: "2px 5px", fontSize: 11, lineHeight: 1.35,
                                 whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0,
                                 textDecoration: ev.plan.status === "cancelled" ? "line-through" : "none",
                                 color: ev.plan.status === "planned" ? "var(--text)" : "var(--text-3)",
                                 background: ev.plan.status === "planned" ? `color-mix(in oklab, ${levelOf(ev.plan.riskLevel)?.color || "var(--accent)"} 16%, transparent)` : "var(--bg-subtle)",
                                 borderLeft: `3px solid ${ev.plan.status === "planned" ? (levelOf(ev.plan.riskLevel)?.color || "var(--accent)") : "var(--border)"}` }}>
                  {ev.plan.status === "flown" && "✓ "}<span className="mono">{fmtTime(ev.plan.start)}</span> {ev.plan.title}
                </button>
              ) : (
                <div key={j} title={ev.label} onClick={(e) => e.stopPropagation()}
                     style={{ fontSize: 10.5, color: ev.kind === "mx" && ev.state === "overdue" ? "var(--danger)" : "var(--text-3)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", cursor: "default" }}>
                  <Icon name={ev.kind === "mx" ? "wrench" : "doc"} size={9}/> {ev.label}
                </div>
              ))}
              {evs.length > 4 && <div className="muted" style={{ fontSize: 10.5 }}>+{evs.length - 4} more</div>}
            </div>
          );
        })}
      </div>
      <div className="muted" style={{ fontSize: 11.5, marginTop: 8, display: "flex", gap: 14, flexWrap: "wrap" }}>
        {RISK_LEVELS.map((l) => <span key={l.id}><span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: l.color, marginRight: 5 }}/>{l.label} risk</span>)}
        <span>Click a day to plan a mission there.</span>
      </div>
    </div>
  );
}

function PlanList({ plans, onOpen }) {
  const now = Date.now();
  const [showPast, setShowPast] = mpUseState(false);
  const rows = plans.filter((p) => showPast ? true : (p.status === "planned" && Date.parse(p.end) >= now))
                    .sort((a, b) => showPast ? Date.parse(b.start) - Date.parse(a.start) : Date.parse(a.start) - Date.parse(b.start));
  return (
    <div>
      <div className="card-body" style={{ paddingBottom: 0 }}>
        <label className="muted" style={{ fontSize: 12, display: "inline-flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
          <input type="checkbox" checked={showPast} onChange={(e) => setShowPast(e.target.checked)}/> Include flown, cancelled and past plans
        </label>
      </div>
      {rows.length === 0 ? (
        <div className="card-body muted" style={{ textAlign: "center", padding: 40 }}>No {showPast ? "" : "upcoming "}missions planned.</div>
      ) : (
        <table className="tbl">
          <thead><tr><th>When</th><th>Mission</th><th>Pilot</th><th>Aircraft</th><th>Risk</th><th>Status</th></tr></thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id} className="clickable" onClick={() => onOpen(p.id)} style={{ cursor: "pointer" }}>
                <td className="mono" style={{ fontSize: 12, whiteSpace: "nowrap" }}>{fmtWhen(p.start)}<div className="muted">{p.durationMin} min</div></td>
                <td><div style={{ fontWeight: 600 }}>{p.title}</div><div className="muted mono" style={{ fontSize: 11 }}>{p.code}{p.area ? " · " + p.area : ""}</div></td>
                <td>{p.pilotName}</td>
                <td className="mono">{p.aircraft}</td>
                <td><RiskBadge level={p.riskLevel} score={p.riskScore}/></td>
                <td><StatusPill status={p.status}/>{p.flightCode && <div className="muted mono" style={{ fontSize: 11 }}>{p.flightCode}</div>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ---- Conditions (forecast + Kp) for a site & window ---------------------------
function useConditions(lat, lng, startMs, durationMin) {
  const [st, setSt] = mpUseState({ loading: false, wx: null, kp: null, err: "" });
  mpUseEffect(() => {
    if (lat == null || lng == null || !Number.isFinite(startMs)) { setSt({ loading: false, wx: null, kp: null, err: "" }); return; }
    let live = true;
    setSt((s) => ({ ...s, loading: true, err: "" }));
    const t = setTimeout(() => {
      // Forecast and Kp arrive independently — show each as soon as it lands.
      let pending = 2;
      const done = (patch) => { if (!live) return; pending -= 1; setSt((s) => ({ ...s, ...patch, loading: pending > 0 })); };
      fetchForecast(lat, lng).then((fc) => done({ wx: weatherFor(fc, startMs, durationMin) }), () => done({ wx: null, err: "Forecast unavailable — check your connection." }));
      fetchKp().then((k) => done({ kp: kpFor(k, startMs, durationMin) }), () => done({ kp: null }));
    }, 400);
    return () => { live = false; clearTimeout(t); };
  }, [lat != null ? lat.toFixed(3) : null, lng != null ? lng.toFixed(3) : null, startMs, durationMin]);
  return st;
}

function ConditionsCard({ cond, snapshot }) {
  const wx = cond?.wx ?? snapshot?.wx, kp = cond?.kp ?? snapshot?.kp;
  const row = (k, v, warn) => (
    <div key={k} style={{ display: "flex", justifyContent: "space-between", fontSize: 12, padding: "5px 0", borderTop: "1px solid var(--border)" }}>
      <span className="muted">{k}</span><span className="mono" style={{ fontWeight: 500, color: warn ? "var(--warning)" : "var(--text)" }}>{v}</span>
    </div>
  );
  return (
    <div style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
        <Icon name="wind" size={13}/> Conditions for the window
        {cond?.loading && <span className="loading-spin" style={{ marginLeft: "auto" }}/>}
        {!cond && snapshot?.at && <span className="muted" style={{ marginLeft: "auto", fontSize: 11, fontWeight: 400 }}>as assessed {new Date(snapshot.at).toLocaleDateString()}</span>}
      </div>
      {cond?.err && <div className="muted" style={{ fontSize: 12 }}>{cond.err}</div>}
      {!wx && !cond?.loading && !cond?.err && <div className="muted" style={{ fontSize: 12 }}>Pick a site on the map and a time to see the forecast.</div>}
      {wx && !wx.available && (
        <div className="muted" style={{ fontSize: 12, lineHeight: 1.5 }}>
          {wx.reason === "beyond" ? <>The forecast reaches 16 days ahead — check back from <b>{new Date(wx.horizonEnd - 16 * 86400e3 + 86400e3).toLocaleDateString()}</b>.</> : "This window is in the past."}
        </div>
      )}
      {wx?.available && (
        <>
          <div style={{ fontSize: 13, margin: "2px 0 6px" }}><b>{wx.summary}</b>{wx.storm && <span style={{ color: "var(--danger)", fontWeight: 600 }}> · storm risk</span>}</div>
          {row("Wind (10 m)", `${wx.windMs?.toFixed(1)} m/s ${compass(wx.windDir)} · gust ${wx.gustMs?.toFixed(1)}`, wx.windMs >= 8 || wx.gustMs >= 11)}
          {wx.wind80Ms != null && row("Wind at 80 m", `${wx.wind80Ms.toFixed(1)} m/s`, wx.wind80Ms >= 12)}
          {row("Rain", `${wx.precipProb ?? "—"}% · ${wx.precipMm} mm`, wx.precipProb >= 30)}
          {row("Temperature", wx.tempMin === wx.tempMax ? `${Math.round(wx.tempMin)} °C` : `${Math.round(wx.tempMin)}–${Math.round(wx.tempMax)} °C`)}
          {wx.visibilityM != null && row("Visibility", wx.visibilityM >= 10000 ? "10+ km" : `${(wx.visibilityM / 1000).toFixed(1)} km`, wx.visibilityM < 5000)}
          {wx.sunrise && row("Sunrise / sunset", `${fmtTime(wx.sunrise)} / ${fmtTime(wx.sunset)}`, wx.dark)}
        </>
      )}
      {kp && (kp.available
        ? row("Geomagnetic (Kp)", `${kp.kp}${kp.gScale ? " · " + kp.gScale + " storm" : kp.kp >= 4 ? " · active" : " · quiet"}`, kp.kp >= 4)
        : row("Geomagnetic (Kp)", "forecast covers 3 days"))}
      <div className="muted" style={{ fontSize: 10.5, marginTop: 6 }}>Open-Meteo forecast · NOAA SWPC Kp</div>
    </div>
  );
}

// ---- Plan modal (create / edit) -----------------------------------------------
function PlanModal({ plan, date, basemap, onClose, onSaved }) {
  const { aircraft, roster, stations, zones, plans } = usePlannerData();
  const toast = useToast();
  const u = me();
  const init = () => {
    if (plan) {
      const s = new Date(plan.start);
      return { title: plan.title, purpose: plan.purpose, area: plan.area, date: ymd(s), time: hm(s), duration: plan.durationMin,
               pilotId: plan.pilotId || "", aircraftDbId: plan.aircraftDbId || "", crewIds: plan.crewIds || [], stationId: plan.stationId || "",
               lat: plan.lat, lng: plan.lng, radius: plan.radiusM ?? 500, altitude: plan.altitudeM ?? 120,
               night: plan.night, bvlos: plan.bvlos, notes: plan.notes, answers: plan.risk?.answers || {} };
    }
    const d = date ? new Date(date + "T09:00") : (() => { const x = new Date(Date.now() + 86400e3); x.setHours(9, 0, 0, 0); return x; })();
    const st = stations.find((s) => s.lat != null);
    return { title: "", purpose: "", area: "", date: ymd(d), time: "09:00", duration: 45,
             pilotId: u.id || "", aircraftDbId: aircraft[0]?.dbId || "", crewIds: [], stationId: st?.id || "",
             lat: st?.lat ?? null, lng: st?.lng ?? null, radius: 500, altitude: 120, night: false, bvlos: false, notes: "", answers: {} };
  };
  const [f, setF] = mpUseState(init);
  const [saving, setSaving] = mpUseState(false);
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));
  const startMs = f.date && f.time ? new Date(`${f.date}T${f.time}`).getTime() : NaN;
  const dur = Math.max(1, Number(f.duration) || 0);
  const cond = useConditions(f.lat, f.lng, startMs, dur);

  const ac = aircraft.find((a) => a.dbId === f.aircraftDbId);
  const mxState = mpUseMemo(() => {
    const ms = (window.MAINTENANCE || []).filter((m) => m.aircraftDbId === f.aircraftDbId && m.status !== "done" && m.status !== "cancelled").map((m) => m.state);
    return ms.includes("overdue") ? "overdue" : ms.includes("due_soon") ? "due_soon" : null;
  }, [f.aircraftDbId]);
  const conflicts = mpUseMemo(() => zoneConflicts(zones, { lat: f.lat, lng: f.lng, radiusM: Number(f.radius) || 0, startMs, durationMin: dur, altitudeM: Number(f.altitude) }),
                              [zones, f.lat, f.lng, f.radius, startMs, dur, f.altitude]);
  const pilotDocs = (window.CURRENCIES || []).filter((c) => c.pilotId === f.pilotId);
  const risk = assessRisk({ answers: f.answers, wx: cond.wx, kp: cond.kp, conflicts, night: f.night, bvlos: f.bvlos, altitudeM: Number(f.altitude),
                            pilotDocs, aircraft: ac?.id, mxState });

  // Double-booking: same pilot / aircraft / crew in an overlapping planned window.
  const clashes = mpUseMemo(() => {
    if (!Number.isFinite(startMs)) return [];
    const endMs = startMs + dur * 60e3;
    const people = new Set([f.pilotId, ...f.crewIds].filter(Boolean));
    return plans.filter((p) => p.id !== plan?.id && p.status === "planned" && Date.parse(p.start) < endMs && Date.parse(p.end) > startMs)
      .map((p) => {
        const why = [];
        if (f.aircraftDbId && p.aircraftDbId === f.aircraftDbId) why.push(`${p.aircraft} is booked`);
        const shared = [p.pilotId, ...(p.crewIds || [])].filter((id) => people.has(id));
        if (shared.length) why.push(`${shared.map((id) => roster.find((r) => r.id === id)?.name || "crew").join(", ")} already assigned`);
        return why.length ? { plan: p, why: why.join(" · ") } : null;
      }).filter(Boolean);
  }, [plans, startMs, dur, f.pilotId, f.crewIds, f.aircraftDbId]);

  // Night: default from the forecast's sunrise/sunset when the pilot hasn't touched it.
  const nightTouched = mpUseRef(!!plan);
  mpUseEffect(() => { if (!nightTouched.current && cond.wx?.available && cond.wx.dark != null) set("night", cond.wx.dark); }, [cond.wx?.dark]);

  const siteShapes = [
    ...zones.map((z) => zoneShape(z)),
    ...(f.lat != null ? [{ type: "circle", lat: f.lat, lng: f.lng, radius: Number(f.radius) || 0, color: "#2563eb", fillOpacity: 0.08, label: "Operating area", fit: true }] : []),
  ];

  async function save() {
    if (!f.title.trim()) { toast({ kind: "warn", title: "Name the mission", msg: "Give the plan a short title." }); return; }
    if (!Number.isFinite(startMs)) { toast({ kind: "warn", title: "Pick a date and time" }); return; }
    if (f.lat == null) { toast({ kind: "warn", title: "Pick the site", msg: "Click the map (or choose a station) to set where you'll fly." }); return; }
    if (!plan && startMs < Date.now() - 3600e3) { toast({ kind: "warn", title: "That time has passed", msg: "Plan missions for a future time — log past flights in the logbook." }); return; }
    setSaving(true);
    const row = {
      title: f.title.trim(), purpose: f.purpose || null, area: f.area || null,
      planned_start: new Date(startMs).toISOString(), duration_min: dur,
      pilot_id: f.pilotId || null, aircraft_id: f.aircraftDbId || null, crew_ids: f.crewIds, station_id: f.stationId || null,
      site_lat: f.lat, site_lng: f.lng, radius_m: Number(f.radius) || null, altitude_m: f.altitude === "" ? null : Number(f.altitude),
      night: !!f.night, bvlos: !!f.bvlos, notes: f.notes || null,
      risk: { answers: f.answers, factors: risk.factors }, risk_score: risk.score, risk_level: risk.level,
      weather: cond.wx || cond.kp ? { wx: cond.wx, kp: cond.kp, at: new Date().toISOString() } : (plan?.weather || null),
    };
    const sb = window.__supabase;
    const res = plan ? await sb.from("mission_plans").update(row).eq("id", plan.id).select("id, code").single()
                     : await sb.from("mission_plans").insert(row).select("id, code").single();
    setSaving(false);
    if (res.error) { toast({ kind: "warn", title: "Could not save the plan", msg: res.error.message }); return; }
    await refresh();
    toast({ kind: "success", title: plan ? "Plan updated" : "Mission planned", msg: `${res.data.code} · ${fmtWhen(new Date(startMs).toISOString())} · ${risk.levelLabel} risk` });
    onSaved(res.data.id);
  }

  const lbl = (t) => <label className="field-label">{t}</label>;
  return (
    <Modal open onClose={() => !saving && onClose()} size="xl" icon="calendar"
           title={plan ? `Edit ${plan.code}` : "Plan a mission"}
           subtitle="Forecast, geomagnetic activity and no-fly zones are checked for the site and time you pick"
           footer={<>
             <div style={{ marginRight: "auto", display: "flex", alignItems: "center", gap: 8 }}><span className="muted" style={{ fontSize: 12 }}>Risk</span><RiskBadge level={risk.level} score={risk.score} size="lg"/></div>
             <button className="btn" onClick={onClose} disabled={saving}>Cancel</button>
             <button className="btn btn-primary" onClick={save} disabled={saving}>{saving ? <><span className="loading-spin"/> Saving…</> : <><Icon name="check" size={14}/> {plan ? "Save changes" : "Save plan"}</>}</button>
           </>}>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 18 }}>
        {/* Left: details */}
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 12, alignContent: "start" }}>
          <div className="field" style={{ gridColumn: "span 2" }}>{lbl("Mission title")}<input className="input" value={f.title} onChange={(e) => set("title", e.target.value)} placeholder="e.g. Western pipeline sweep" autoFocus/></div>
          <div className="field">{lbl("Purpose")}<input className="input" value={f.purpose} onChange={(e) => set("purpose", e.target.value)} placeholder="e.g. Routine inspection" list="mp-purposes"/>
            <datalist id="mp-purposes">{(window.PURPOSE_LIBRARY || []).map((p) => <option key={p} value={p}/>)}</datalist></div>
          <div className="field">{lbl("Coverage area")}<input className="input" value={f.area} onChange={(e) => set("area", e.target.value)} placeholder="e.g. KP 142 – KP 158"/></div>
          <div className="field">{lbl("Date")}<input className="input" type="date" value={f.date} onChange={(e) => set("date", e.target.value)}/></div>
          <div className="field">{lbl("Take-off time")}<input className="input" type="time" value={f.time} onChange={(e) => set("time", e.target.value)}/></div>
          <div className="field">{lbl("Duration (min)")}<input className="input" type="number" min="1" max="1440" value={f.duration} onChange={(e) => set("duration", e.target.value)}/></div>
          <div className="field">{lbl("Max altitude (m AGL)")}<input className="input" type="number" min="0" value={f.altitude} onChange={(e) => set("altitude", e.target.value)}/></div>
          <div className="field">{lbl("Pilot in command")}
            <select className="select" value={f.pilotId} onChange={(e) => set("pilotId", e.target.value)}>
              <option value="">— Unassigned —</option>
              {roster.map((m) => <option key={m.id} value={m.id}>{m.name}{m.role ? ` · ${m.role}` : ""}</option>)}
            </select></div>
          <div className="field">{lbl("Aircraft")}
            <select className="select" value={f.aircraftDbId} onChange={(e) => set("aircraftDbId", e.target.value)}>
              <option value="">— None —</option>
              {aircraft.map((a) => <option key={a.dbId} value={a.dbId}>{a.id} — {a.model}{a.status && a.status !== "active" ? ` (${a.status})` : ""}</option>)}
            </select></div>
          <div className="field" style={{ gridColumn: "span 2" }}>{lbl("Crew")}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {roster.filter((m) => m.id !== f.pilotId).map((m) => {
                const on = f.crewIds.includes(m.id);
                return <button key={m.id} type="button" onClick={() => set("crewIds", on ? f.crewIds.filter((x) => x !== m.id) : [...f.crewIds, m.id])}
                               className="btn btn-sm" style={on ? { background: "var(--accent-soft)", color: "var(--accent)", borderColor: "var(--accent)" } : {}}>
                  {on && <Icon name="check" size={11}/>} {m.name}<span className="muted" style={{ fontSize: 11 }}>{m.role ? ` · ${m.role}` : ""}</span></button>;
              })}
              {roster.length <= 1 && <span className="muted" style={{ fontSize: 12 }}>No other members yet.</span>}
            </div></div>
          <div style={{ gridColumn: "span 2", display: "flex", gap: 18, fontSize: 13 }}>
            <label style={{ display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }}><input type="checkbox" checked={f.night} onChange={(e) => { nightTouched.current = true; set("night", e.target.checked); }}/> Night operation</label>
            <label style={{ display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }}><input type="checkbox" checked={f.bvlos} onChange={(e) => set("bvlos", e.target.checked)}/> BVLOS</label>
          </div>
          <div className="field" style={{ gridColumn: "span 2" }}>{lbl("Notes")}<textarea className="input" rows="2" value={f.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Briefing notes, access, contacts…"/></div>

          {/* Risk questions */}
          <div style={{ gridColumn: "span 2", border: "1px solid var(--border)", borderRadius: 10, padding: 12 }}>
            <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 2 }}>Site hazards</div>
            <div className="muted" style={{ fontSize: 11.5, marginBottom: 8 }}>Tick what applies — added to the risk score with the automatic checks.</div>
            {RISK_QUESTIONS.map((q) => (
              <label key={q.id} style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12.5, padding: "3px 0", cursor: "pointer" }}>
                <input type="checkbox" checked={!!f.answers[q.id]} onChange={(e) => set("answers", { ...f.answers, [q.id]: e.target.checked })} style={{ marginTop: 2 }}/>
                <span style={{ flex: 1 }}>{q.label}</span><span className="muted mono" style={{ fontSize: 11 }}>+{q.points}</span>
              </label>
            ))}
          </div>
        </div>

        {/* Right: site, conditions, risk */}
        <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 110px", gap: 10 }}>
            <div className="field">{lbl("Station (sets the site)")}
              <select className="select" value={f.stationId} onChange={(e) => { const s = stations.find((x) => x.id === e.target.value); setF((p) => ({ ...p, stationId: e.target.value, ...(s?.lat != null ? { lat: s.lat, lng: s.lng } : {}) })); }}>
                <option value="">— None —</option>
                {stations.map((s) => <option key={s.id} value={s.id}>{s.name}{s.lat == null ? " (no location)" : ""}</option>)}
              </select></div>
            <div className="field">{lbl("Radius (m)")}<input className="input" type="number" min="10" max="100000" value={f.radius} onChange={(e) => set("radius", e.target.value)}/></div>
          </div>
          <div>
            <MapCanvas basemap={basemap} height={250} showLegend={false} fitMaxZoom={15} fitSig={`plan:${plan?.id || "new"}:${f.stationId}:${f.radius}`}
                       shapes={siteShapes} pins={f.lat != null ? [{ id: "site", lat: f.lat, lng: f.lng, color: "#2563eb", label: "Site" }] : []}
                       onPick={({ lat, lng }) => setF((p) => ({ ...p, lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 }))}/>
            <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
              Click the map to set the site{f.lat != null && <> · <span className="mono">{f.lat.toFixed(5)}, {f.lng.toFixed(5)}</span></>}. Red / orange areas are no-fly zones.
            </div>
          </div>
          <ConditionsCard cond={cond}/>
          {(conflicts.length > 0 || clashes.length > 0) && (
            <div style={{ border: "1px solid color-mix(in oklab, var(--warning) 45%, var(--border))", borderRadius: 10, padding: 12, fontSize: 12.5 }}>
              {conflicts.map((c) => (
                <div key={c.zone.id} style={{ display: "flex", gap: 6, padding: "2px 0", color: c.overlaps && c.zone.kind !== "caution" ? "var(--danger)" : "var(--text)" }}>
                  <Icon name="shield" size={12} style={{ marginTop: 2 }}/>
                  <span>{c.overlaps ? <>Operating area is <b>inside</b></> : <>Within <b>{c.gapM} m</b> of</>} {c.zone.kind} zone <b>{c.zone.name}</b>
                    {c.zone.notes ? <span className="muted"> — {c.zone.notes}</span> : null}</span>
                </div>
              ))}
              {clashes.map((c) => (
                <div key={c.plan.id} style={{ display: "flex", gap: 6, padding: "2px 0" }}>
                  <Icon name="calendar" size={12} style={{ marginTop: 2 }}/><span>Overlaps <b>{c.plan.code}</b> ({fmtTime(c.plan.start)}) — {c.why}</span>
                </div>
              ))}
            </div>
          )}
          <RiskCard risk={risk}/>
        </div>
      </div>
    </Modal>
  );
}

function RiskCard({ risk, compact }) {
  return (
    <div style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
        <span style={{ fontWeight: 600, fontSize: 13 }}>Risk assessment</span>
        <span style={{ marginLeft: "auto" }}><RiskBadge level={risk.level} score={risk.score}/></span>
      </div>
      {risk.factors.length === 0
        ? <div className="muted" style={{ fontSize: 12 }}>No risk factors found.</div>
        : risk.factors.map((x) => (
          <div key={x.id} style={{ display: "flex", gap: 8, fontSize: 12, padding: "4px 0", borderTop: "1px solid var(--border)" }}>
            <span style={{ flex: 1 }}>{x.label}{x.auto && !compact && <span className="muted" style={{ fontSize: 10.5 }}> · auto</span>}</span>
            <span className="mono muted">+{x.points}</span>
          </div>
        ))}
      <div className="muted" style={{ fontSize: 10.5, marginTop: 6 }}>Low ≤ 4 · Medium 5–9 · High ≥ 10. For the pilot's judgement — it doesn't block the mission.</div>
    </div>
  );
}

// ---- Plan detail ----------------------------------------------------------------
function PlanDetailModal({ plan, basemap, onClose, onEdit }) {
  const toast = useToast();
  const { zones, roster } = usePlannerData();
  const [busy, setBusy] = mpUseState("");
  const u = me();
  const canEdit = plan.createdBy === u.id || plan.pilotId === u.id || !!u.isAdmin;
  const startMs = Date.parse(plan.start);
  const upcoming = plan.status === "planned" && Date.parse(plan.end) > Date.now();
  // Live forecast while the plan is upcoming; the stored snapshot otherwise.
  const cond = useConditions(upcoming ? plan.lat : null, upcoming ? plan.lng : null, startMs, plan.durationMin);
  const liveRisk = upcoming && (cond.wx || cond.kp) ? assessRisk({
    answers: plan.risk?.answers || {}, wx: cond.wx, kp: cond.kp,
    conflicts: zoneConflicts(zones, { lat: plan.lat, lng: plan.lng, radiusM: plan.radiusM || 0, startMs, durationMin: plan.durationMin, altitudeM: plan.altitudeM }),
    night: plan.night, bvlos: plan.bvlos, altitudeM: plan.altitudeM,
    pilotDocs: (window.CURRENCIES || []).filter((c) => c.pilotId === plan.pilotId), aircraft: plan.aircraft,
    mxState: (() => { const ms = (window.MAINTENANCE || []).filter((m) => m.aircraftDbId === plan.aircraftDbId && m.status !== "done").map((m) => m.state); return ms.includes("overdue") ? "overdue" : ms.includes("due_soon") ? "due_soon" : null; })(),
  }) : null;
  const saved = { score: plan.riskScore, level: plan.riskLevel || "low", factors: plan.risk?.factors || [] };
  const changed = liveRisk && (liveRisk.score !== plan.riskScore);
  const crew = (plan.crewIds || []).map((id) => roster.find((r) => r.id === id)?.name).filter(Boolean);

  async function setStatus(status) {
    setBusy(status);
    const { error } = await window.__supabase.from("mission_plans").update({ status }).eq("id", plan.id);
    setBusy("");
    if (error) { toast({ kind: "warn", title: "Could not update", msg: error.message }); return; }
    await refresh();
    toast({ kind: "success", title: status === "cancelled" ? "Plan cancelled" : "Plan reopened", msg: plan.code });
  }
  async function del() {
    if (!confirm(`Delete ${plan.code} “${plan.title}”? This can't be undone.`)) return;
    setBusy("delete");
    const { error } = await window.__supabase.from("mission_plans").delete().eq("id", plan.id);
    setBusy("");
    if (error) { toast({ kind: "warn", title: "Could not delete", msg: error.message }); return; }
    onClose(); await refresh();
    toast({ kind: "success", title: "Plan deleted", msg: plan.code });
  }
  async function saveReassessment() {
    setBusy("risk");
    const { error } = await window.__supabase.from("mission_plans").update({
      risk: { answers: plan.risk?.answers || {}, factors: liveRisk.factors }, risk_score: liveRisk.score, risk_level: liveRisk.level,
      weather: { wx: cond.wx, kp: cond.kp, at: new Date().toISOString() },
    }).eq("id", plan.id);
    setBusy("");
    if (error) { toast({ kind: "warn", title: "Could not save", msg: error.message }); return; }
    await refresh();
    toast({ kind: "success", title: "Risk assessment updated", msg: `${liveRisk.levelLabel} · ${liveRisk.score}` });
  }
  // Hand the plan to Start mission (prefilled draft + link on launch).
  function startMission() {
    const ac = (window.AIRCRAFT || []).find((a) => a.dbId === plan.aircraftDbId);
    const s = new Date(plan.start);
    const team = [{ role: "Pilot", memberId: u.id, required: true, locked: true },
      ...(plan.crewIds || []).filter((id) => id !== u.id).map((id) => ({ role: roster.find((r) => r.id === id)?.role || "Co-pilot", memberId: id, required: false }))];
    if (!team.some((r) => r.role === "Co-pilot")) team.splice(1, 0, { role: "Co-pilot", memberId: "", required: false });
    const draft = { form: {
      coverageArea: plan.area || plan.title, coverageSize: 18.4, durationMin: plan.durationMin, flightStation: plan.stationId || (window.STATIONS || [])[0]?.id || "",
      uav: ac?.id || (window.UAVS || [])[0]?.id || "", altitude: plan.altitudeM ?? 120, purpose: plan.purpose || "Routine inspection",
      scheduledDate: ymd(s), scheduledTime: hm(s), notes: [plan.code, plan.notes].filter(Boolean).join(" — "),
    }, team };
    try {
      localStorage.setItem(`po:mission-draft:${u.id}`, JSON.stringify(draft));
      localStorage.setItem(`po:mission-plan:${u.id}`, JSON.stringify({ id: plan.id, code: plan.code, title: plan.title }));
    } catch { /* storage unavailable — the composer just starts blank */ }
    onClose();
    window.__poNavigate?.("notify");
  }

  const kv = (k, v) => <div key={k} style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: 12.5, padding: "5px 0", borderTop: "1px solid var(--border)" }}><span className="muted">{k}</span><span style={{ textAlign: "right" }}>{v}</span></div>;
  const canStart = plan.status === "planned" && plan.pilotId === u.id && (!window.hasPerm || window.hasPerm("flight.create"));
  return (
    <Modal open onClose={onClose} size="lg" icon="calendar" title={plan.title} subtitle={`${plan.code} · ${fmtWhen(plan.start)} · ${plan.durationMin} min`}
           footer={<>
             {canEdit && plan.status !== "flown" && <button className="btn" style={{ marginRight: "auto", color: "var(--danger)" }} onClick={del} disabled={!!busy}><Icon name="trash" size={13}/> Delete</button>}
             {canEdit && plan.status === "planned" && <button className="btn" onClick={() => setStatus("cancelled")} disabled={!!busy}>Cancel plan</button>}
             {canEdit && plan.status === "cancelled" && <button className="btn" onClick={() => setStatus("planned")} disabled={!!busy}>Reopen</button>}
             {canEdit && plan.status === "planned" && <button className="btn" onClick={onEdit} disabled={!!busy}><Icon name="edit" size={13}/> Edit</button>}
             {canStart && <button className="btn btn-primary" onClick={startMission}><Icon name="play" size={13}/> Start mission</button>}
             {!canStart && !canEdit && <button className="btn" onClick={onClose}>Close</button>}
           </>}>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 16 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
          <div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}><StatusPill status={plan.status}/>{plan.flightCode && <span className="muted mono" style={{ fontSize: 12 }}>→ {plan.flightCode}</span>}</div>
            {kv("Pilot in command", plan.pilotName)}
            {kv("Aircraft", plan.aircraft)}
            {crew.length > 0 && kv("Crew", crew.join(", "))}
            {plan.purpose && kv("Purpose", plan.purpose)}
            {plan.area && kv("Coverage area", plan.area)}
            {kv("Max altitude", plan.altitudeM != null ? `${plan.altitudeM} m AGL` : "—")}
            {kv("Operation", [plan.night ? "Night" : "Day", plan.bvlos ? "BVLOS" : "VLOS"].join(" · "))}
            {kv("Planned by", plan.createdByName)}
            {plan.notes && <div style={{ fontSize: 12.5, marginTop: 8, whiteSpace: "pre-wrap" }}>{plan.notes}</div>}
          </div>
          {plan.lat != null && (
            <MapCanvas basemap={basemap} height={210} showLegend={false} fitMaxZoom={15} fitSig={`pd:${plan.id}`}
                       shapes={[...zones.map((z) => zoneShape(z)), { type: "circle", lat: plan.lat, lng: plan.lng, radius: plan.radiusM || 0, color: "#2563eb", fillOpacity: 0.08, label: "Operating area", fit: true }]}
                       pins={[{ id: "site", lat: plan.lat, lng: plan.lng, color: "#2563eb", label: "Site" }]}/>
          )}
          {plan.status === "planned" && plan.pilotId !== u.id && (
            <div className="muted" style={{ fontSize: 12 }}><Icon name="info" size={11}/> {plan.pilotId ? `${plan.pilotName} starts this mission from their account.` : "Assign a pilot to start this mission."}</div>
          )}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
          <ConditionsCard cond={upcoming ? cond : null} snapshot={plan.weather}/>
          <RiskCard risk={changed ? liveRisk : saved}/>
          {changed && (
            <div style={{ fontSize: 12, padding: "8px 10px", borderRadius: 8, background: "color-mix(in oklab, var(--info) 10%, transparent)" }}>
              The latest forecast changes the score from <b>{plan.riskScore}</b> to <b>{liveRisk.score}</b> ({liveRisk.levelLabel}).
              {canEdit && <button className="btn btn-sm" style={{ marginLeft: 8 }} onClick={saveReassessment} disabled={!!busy}>Save updated assessment</button>}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

// ---- No-fly zones -----------------------------------------------------------------
function ZonesPanel({ zones, basemap, isAdmin, onEdit }) {
  const now = Date.now();
  const status = (z) => z.activeTo && Date.parse(z.activeTo) < now ? "expired" : z.activeFrom && Date.parse(z.activeFrom) > now ? "scheduled" : "active";
  return (
    <div className="card-body" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.4fr) minmax(0, 1fr)", gap: 16 }}>
      <MapCanvas basemap={basemap} height={460} showLegend={false} fitSig={`zones:${zones.length}`}
                 shapes={zones.map((z) => zoneShape(z, { fit: true }))}
                 pins={(window.STATIONS || []).filter((s) => s.lat != null).map((s) => ({ id: s.id, lat: s.lat, lng: s.lng, color: "#16a34a", label: s.name }))}/>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
        <div className="row" style={{ alignItems: "center" }}>
          <div className="muted" style={{ fontSize: 12, flex: 1 }}>Zones show on every map and are checked when a mission is planned.</div>
          {isAdmin && <button className="btn btn-sm btn-primary" onClick={() => onEdit({})}><Icon name="plus" size={12}/> Add zone</button>}
        </div>
        {zones.length === 0 && <div className="muted" style={{ fontSize: 12.5, padding: "24px 0", textAlign: "center" }}>No zones yet.{isAdmin ? " Add airports, tank farms, flare stacks or other areas to keep clear of." : " Ask an admin to add them."}</div>}
        {zones.map((z) => {
          const sh = zoneShape(z), st = status(z);
          return (
            <div key={z.id} onClick={() => isAdmin && onEdit(z)} style={{ border: "1px solid var(--border)", borderLeft: `4px solid ${sh.color}`, borderRadius: 8, padding: "8px 10px", cursor: isAdmin ? "pointer" : "default", opacity: st === "expired" ? 0.55 : 1 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <b style={{ fontSize: 13 }}>{z.name}</b>
                <span style={{ fontSize: 11, fontWeight: 600, color: sh.color, textTransform: "capitalize" }}>{z.kind}</span>
                <span className="muted" style={{ marginLeft: "auto", fontSize: 11 }}>{st !== "active" ? st : ""}</span>
              </div>
              <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                {z.shape === "circle" ? `${z.radiusM >= 1000 ? (z.radiusM / 1000).toFixed(1) + " km" : z.radiusM + " m"} radius` : `${z.polygon?.length || 0}-point area`}
                {(z.floorM != null || z.ceilingM != null) && ` · ${z.floorM ?? 0}–${z.ceilingM ?? "∞"} m`}
                {(z.activeFrom || z.activeTo) && ` · ${z.activeFrom ? new Date(z.activeFrom).toLocaleDateString() : "…"} → ${z.activeTo ? new Date(z.activeTo).toLocaleDateString() : "…"}`}
              </div>
              {z.notes && <div style={{ fontSize: 12, marginTop: 3 }}>{z.notes}</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ZoneModal({ zone, basemap, onClose }) {
  const toast = useToast();
  const toLocal = (iso) => (iso ? (() => { const d = new Date(iso); return `${ymd(d)}T${hm(d)}`; })() : "");
  const [f, setF] = mpUseState(() => zone ? {
    name: zone.name, kind: zone.kind, shape: zone.shape, lat: zone.centerLat, lng: zone.centerLng, radius: zone.radiusM ?? 1000,
    polygon: zone.polygon || [], floor: zone.floorM ?? "", ceiling: zone.ceilingM ?? "", from: toLocal(zone.activeFrom), to: toLocal(zone.activeTo), notes: zone.notes,
  } : { name: "", kind: "restricted", shape: "circle", lat: null, lng: null, radius: 1000, polygon: [], floor: "", ceiling: "", from: "", to: "", notes: "" });
  const [saving, setSaving] = mpUseState(false);
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));
  const preview = { id: "p", name: f.name || "New zone", kind: f.kind, shape: f.shape, centerLat: f.lat, centerLng: f.lng, radiusM: Number(f.radius) || 0, polygon: f.polygon };
  // Context: the org's other zones (faint) + stations, so a new zone opens over your area.
  const others = (window.NO_FLY_ZONES || []).filter((z) => z.id !== zone?.id).map((z) => zoneShape(z, { fillOpacity: 0.05, weight: 1, fit: !zone }));
  const stationPins = (window.STATIONS || []).filter((s) => s.lat != null).map((s) => ({ id: "st" + s.id, lat: s.lat, lng: s.lng, color: "#16a34a", label: s.name }));
  const mine = f.shape === "circle" ? (f.lat != null ? [zoneShape(preview, { fit: !!zone })] : []) : (f.polygon.length ? [zoneShape(preview, { fit: !!zone })] : []);
  const shapes = [...others, ...mine];
  const pick = ({ lat, lng }) => {
    const p = [Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6];
    if (f.shape === "circle") setF((x) => ({ ...x, lat: p[0], lng: p[1] }));
    else setF((x) => ({ ...x, polygon: [...x.polygon, p] }));
  };

  async function save() {
    if (!f.name.trim()) { toast({ kind: "warn", title: "Name the zone" }); return; }
    if (f.shape === "circle" && f.lat == null) { toast({ kind: "warn", title: "Set the centre", msg: "Click the map to place the zone." }); return; }
    if (f.shape === "polygon" && f.polygon.length < 3) { toast({ kind: "warn", title: "Draw the area", msg: "Click at least 3 points on the map." }); return; }
    if (f.from && f.to && f.to <= f.from) { toast({ kind: "warn", title: "Check the dates", msg: "“Active until” must be after “Active from”." }); return; }
    setSaving(true);
    const row = {
      name: f.name.trim(), kind: f.kind, shape: f.shape,
      center_lat: f.shape === "circle" ? f.lat : null, center_lng: f.shape === "circle" ? f.lng : null,
      radius_m: f.shape === "circle" ? Number(f.radius) : null, polygon: f.shape === "polygon" ? f.polygon : null,
      floor_m: f.floor === "" ? null : Number(f.floor), ceiling_m: f.ceiling === "" ? null : Number(f.ceiling),
      active_from: f.from ? new Date(f.from).toISOString() : null, active_to: f.to ? new Date(f.to).toISOString() : null,
      notes: f.notes || null,
    };
    const sb = window.__supabase;
    const { error } = zone ? await sb.from("no_fly_zones").update(row).eq("id", zone.id) : await sb.from("no_fly_zones").insert(row);
    setSaving(false);
    if (error) { toast({ kind: "warn", title: "Could not save the zone", msg: /row-level security/.test(error.message) ? "Only admins can manage no-fly zones." : error.message }); return; }
    await refresh(); onClose();
    toast({ kind: "success", title: zone ? "Zone updated" : "Zone added", msg: row.name });
  }
  async function del() {
    if (!confirm(`Delete zone “${zone.name}”?`)) return;
    setSaving(true);
    const { error } = await window.__supabase.from("no_fly_zones").delete().eq("id", zone.id);
    setSaving(false);
    if (error) { toast({ kind: "warn", title: "Could not delete", msg: error.message }); return; }
    await refresh(); onClose();
    toast({ kind: "success", title: "Zone deleted", msg: zone.name });
  }

  const lbl = (t) => <label className="field-label">{t}</label>;
  return (
    <Modal open onClose={() => !saving && onClose()} size="xl" icon="shield" title={zone ? `Edit zone · ${zone.name}` : "Add no-fly zone"}
           subtitle={f.shape === "circle" ? "Click the map to place the centre" : "Click the map to add corner points"}
           footer={<>
             {zone && <button className="btn" style={{ marginRight: "auto", color: "var(--danger)" }} onClick={del} disabled={saving}><Icon name="trash" size={13}/> Delete</button>}
             <button className="btn" onClick={onClose} disabled={saving}>Cancel</button>
             <button className="btn btn-primary" onClick={save} disabled={saving}>{saving ? <span className="loading-spin"/> : <Icon name="check" size={14}/>} Save zone</button>
           </>}>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1.3fr)", gap: 16 }}>
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 12, alignContent: "start" }}>
          <div className="field" style={{ gridColumn: "span 2" }}>{lbl("Name")}<input className="input" value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Airport control zone" autoFocus/></div>
          <div className="field">{lbl("Type")}
            <select className="select" value={f.kind} onChange={(e) => set("kind", e.target.value)}>
              <option value="prohibited">Prohibited — never fly</option>
              <option value="restricted">Restricted — permission needed</option>
              <option value="caution">Caution — fly with care</option>
            </select></div>
          <div className="field">{lbl("Shape")}
            <select className="select" value={f.shape} onChange={(e) => set("shape", e.target.value)}>
              <option value="circle">Circle</option><option value="polygon">Polygon</option>
            </select></div>
          {f.shape === "circle" ? (
            <div className="field" style={{ gridColumn: "span 2" }}>{lbl("Radius (m)")}<input className="input" type="number" min="10" max="200000" value={f.radius} onChange={(e) => set("radius", e.target.value)}/></div>
          ) : (
            <div style={{ gridColumn: "span 2", display: "flex", gap: 8, alignItems: "center", fontSize: 12.5 }}>
              <span className="muted" style={{ flex: 1 }}>{f.polygon.length} point{f.polygon.length === 1 ? "" : "s"}{f.polygon.length < 3 ? " — need at least 3" : ""}</span>
              <button className="btn btn-sm" onClick={() => set("polygon", f.polygon.slice(0, -1))} disabled={!f.polygon.length}>Undo point</button>
              <button className="btn btn-sm" onClick={() => set("polygon", [])} disabled={!f.polygon.length}>Clear</button>
            </div>
          )}
          <div className="field">{lbl("Floor (m AGL, optional)")}<input className="input" type="number" min="0" value={f.floor} onChange={(e) => set("floor", e.target.value)} placeholder="surface"/></div>
          <div className="field">{lbl("Ceiling (m AGL, optional)")}<input className="input" type="number" min="0" value={f.ceiling} onChange={(e) => set("ceiling", e.target.value)} placeholder="unlimited"/></div>
          <div className="field">{lbl("Active from (optional)")}<input className="input" type="datetime-local" value={f.from} onChange={(e) => set("from", e.target.value)}/></div>
          <div className="field">{lbl("Active until (optional)")}<input className="input" type="datetime-local" value={f.to} onChange={(e) => set("to", e.target.value)}/></div>
          <div className="field" style={{ gridColumn: "span 2" }}>{lbl("Notes")}<textarea className="input" rows="2" value={f.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Who to contact, why it's restricted…"/></div>
        </div>
        <div>
          <MapCanvas basemap={basemap} height={380} showLegend={false} fitSig={`zone:${zone?.id || "new"}`} fitMaxZoom={15} shapes={shapes} onPick={pick}
                     pins={[...(zone ? [] : stationPins), ...(f.shape === "polygon" ? f.polygon.map((p, i) => ({ id: "v" + i, lat: p[0], lng: p[1], color: zoneShape(preview).color, size: 4 })) : [])]}/>
          <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>{f.shape === "circle" ? "Click to move the centre." : "Click to add points in order around the area."}</div>
        </div>
      </div>
    </Modal>
  );
}

Object.assign(window, { MissionPlannerView });
