import React from "react";
import { refresh } from "../store.jsx";
// Pilot Ops — Maintenance schedules (migration 0043).
// Tasks are one-off (due date) or recurring by flight hours / flights / days.
// Aircraft hours + flight counts roll up automatically when a flight completes,
// so recurring tasks fall due on their own; "Mark done" logs the service and
// resets the baseline. Editing needs `fleet.manage` (admins, Maintenance Tech).
const { useState: mxUseState, useEffect: mxUseEffect, useMemo: mxUseMemo } = React;

const MX_PRESETS = [
  { type: "Propeller inspection",        hours: 25 },
  { type: "Motor & ESC inspection",      hours: 100 },
  { type: "Airframe & arms inspection",  flights: 50 },
  { type: "Gimbal / camera calibration", flights: 25 },
  { type: "IMU & compass calibration",   days: 90 },
  { type: "Firmware & app update check", days: 30 },
  { type: "Annual airworthiness review", days: 365 },
];

const MX_STATE = {
  overdue:  { label: "Overdue",  color: "var(--danger)" },
  due_soon: { label: "Due soon", color: "var(--warning)" },
  ok:       { label: "OK",       color: "var(--success)" },
  done:     { label: "Done",     color: "var(--text-3)" },
};

const canManageFleet = () => !window.hasPerm || window.hasPerm("fleet.manage");
const todayISO = () => new Date().toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00"); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };

function ruleText(m) {
  const parts = [];
  if (m.intervalHours != null) parts.push(`${m.intervalHours} h`);
  if (m.intervalFlights != null) parts.push(`${m.intervalFlights} flights`);
  if (m.intervalDays != null) parts.push(`${m.intervalDays} days`);
  return parts.length ? "Every " + parts.join(" / ") : (m.dueDate ? "One-off" : "—");
}
function remainingText(m) {
  if (m.state === "done") return m.completedAt ? "Completed " + new Date(m.completedAt).toLocaleDateString() : "Completed";
  const parts = [];
  const f = (v, u) => (v <= 0 ? `${Math.abs(v)}${u} over` : `${v}${u} left`);
  if (m.hoursLeft != null) parts.push(f(m.hoursLeft, " h"));
  if (m.flightsLeft != null) parts.push(f(m.flightsLeft, " flt"));
  if (m.daysLeft != null) parts.push(f(m.daysLeft, " d"));
  return parts.join(" · ") || "—";
}

// Re-render when the store refreshes (store.refresh() fires "po:data").
function usePoDataRefresh() {
  const [v, bump] = mxUseState(0);
  mxUseEffect(() => {
    const h = () => bump((x) => x + 1);
    window.addEventListener("po:data", h);
    return () => window.removeEventListener("po:data", h);
  }, []);
  return v;
}

function useFleetData() {
  usePoDataRefresh();
  return {
    tasks: window.MAINTENANCE || [],
    log: window.MAINTENANCE_LOG || [],
    aircraft: window.AIRCRAFT || [],
    people: window.TEAM_ROSTER || [],
  };
}

function MaintenancePanel({ search = "", aircraftDbId = null, compact = false }) {
  const { tasks, log, aircraft, people } = useFleetData();
  const [editing, setEditing] = mxUseState(null);
  const [completing, setCompleting] = mxUseState(null);
  const [showDone, setShowDone] = mxUseState(false);
  const [tab, setTab] = mxUseState("tasks");
  const toast = useToast();
  const canEdit = canManageFleet();

  const order = { overdue: 0, due_soon: 1, ok: 2, done: 3 };
  const rows = mxUseMemo(() => tasks
    .filter((m) => !aircraftDbId || m.aircraftDbId === aircraftDbId)
    .filter((m) => showDone || m.state !== "done")
    .filter((m) => !search || (m.type + " " + m.aircraft + " " + m.assignee).toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => order[a.state] - order[b.state] || String(a.aircraft).localeCompare(String(b.aircraft))),
  [tasks, aircraftDbId, showDone, search]);
  const history = log.filter((l) => !aircraftDbId || l.aircraftDbId === aircraftDbId);
  const counts = mxUseMemo(() => ({
    overdue: tasks.filter((m) => (!aircraftDbId || m.aircraftDbId === aircraftDbId) && m.state === "overdue").length,
    soon: tasks.filter((m) => (!aircraftDbId || m.aircraftDbId === aircraftDbId) && m.state === "due_soon").length,
  }), [tasks, aircraftDbId]);

  async function remove(m) {
    if (!confirm(`Delete the maintenance task “${m.type}” for ${m.aircraft}? Its service history is kept.`)) return;
    const { error } = await window.__supabase.from("maintenance").delete().eq("id", m.id);
    if (error) { toast({ kind: "warn", title: "Delete failed", msg: error.message }); return; }
    toast({ kind: "success", title: "Task deleted", msg: m.type });
    refresh();
  }

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: compact ? "0 0 10px" : "12px 16px", flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 4 }}>
          {[["tasks", `Schedule (${rows.length})`], ["history", `Service history (${history.length})`]].map(([k, l]) => (
            <button key={k} className={"btn btn-sm" + (tab === k ? " btn-primary" : "")} onClick={() => setTab(k)}>{l}</button>
          ))}
        </div>
        {tab === "tasks" && (counts.overdue > 0 || counts.soon > 0) && (
          <span style={{ fontSize: 12, color: counts.overdue ? "var(--danger)" : "var(--warning)", fontWeight: 600 }}>
            <Icon name="warn" size={12} style={{ verticalAlign: "-2px" }}/> {counts.overdue} overdue · {counts.soon} due soon
          </span>
        )}
        <div style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center" }}>
          {tab === "tasks" && (
            <label style={{ fontSize: 12, display: "inline-flex", gap: 6, alignItems: "center", color: "var(--text-2)" }}>
              <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)}/> Show completed
            </label>
          )}
          {canEdit && tab === "tasks" && (
            <button className="btn btn-sm btn-primary" disabled={!aircraft.length}
                    title={aircraft.length ? "" : "Register an aircraft first"}
                    onClick={() => setEditing({ _new: true, aircraftDbId: aircraftDbId || aircraft[0]?.dbId })}>
              <Icon name="plus" size={12}/> Add task
            </button>
          )}
        </div>
      </div>

      {tab === "tasks" ? (
        <div style={{ overflowX: "auto" }}>
          <table className="tbl">
            <thead>
              <tr>
                {!aircraftDbId && <th>Aircraft</th>}
                <th>Task</th><th>Rule</th><th>Remaining</th><th>Status</th><th>Last done</th><th>Assignee</th><th/>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr><td colSpan={8} className="muted" style={{ textAlign: "center", padding: 24, fontSize: 12.5 }}>
                  No maintenance tasks{canEdit ? " — add one, or start from a preset (props every 25 h, calibration every 90 days…)." : "."}
                </td></tr>
              )}
              {rows.map((m) => {
                const st = MX_STATE[m.state] || MX_STATE.ok;
                return (
                  <tr key={m.id}>
                    {!aircraftDbId && <td className="mono" style={{ fontSize: 12 }}>{m.aircraft}<div className="muted" style={{ fontSize: 10.5, fontFamily: "var(--font-sans)" }}>{m.aircraftModel}</div></td>}
                    <td style={{ fontSize: 12.5, fontWeight: 500 }}>{m.type}{m.priority === "high" && <span className="badge" style={{ marginLeft: 6, color: "var(--danger)" }}>High</span>}
                      {m.notes && <div className="muted" style={{ fontSize: 11, fontWeight: 400 }}>{m.notes}</div>}</td>
                    <td style={{ fontSize: 12 }}>{ruleText(m)}</td>
                    <td className="mono" style={{ fontSize: 12, color: m.state === "overdue" ? "var(--danger)" : m.state === "due_soon" ? "var(--warning)" : "var(--text-2)", fontWeight: m.state === "overdue" ? 600 : 400 }}>
                      {remainingText(m)}{m.dueDate && m.state !== "done" && <div className="muted" style={{ fontSize: 10.5 }}>due {m.dueDate}</div>}
                    </td>
                    <td><span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, fontWeight: 600, color: st.color }}>
                      <span style={{ width: 7, height: 7, borderRadius: 4, background: st.color }}/>{st.label}</span></td>
                    <td className="mono" style={{ fontSize: 11.5 }}>{m.lastDoneAt || "—"}{m.lastDoneHours != null && <div className="muted" style={{ fontSize: 10.5 }}>at {m.lastDoneHours.toFixed(1)} h · {m.lastDoneFlights ?? 0} flt</div>}</td>
                    <td style={{ fontSize: 12 }}>{m.assignee}</td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      {canEdit && m.state !== "done" && <button className="btn btn-sm btn-primary" onClick={() => setCompleting(m)}><Icon name="check" size={12}/> Mark done</button>}
                      {canEdit && <button className="btn btn-sm" style={{ marginLeft: 4 }} onClick={() => setEditing(m)} title="Edit"><Icon name="edit" size={12}/></button>}
                      {canEdit && <button className="btn btn-sm" style={{ marginLeft: 4 }} onClick={() => remove(m)} title="Delete"><Icon name="trash" size={12}/></button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="tbl">
            <thead><tr><th>Date</th>{!aircraftDbId && <th>Aircraft</th>}<th>Task</th><th style={{ textAlign: "right" }}>Airframe hours</th><th style={{ textAlign: "right" }}>Flights</th><th>By</th><th>Notes</th></tr></thead>
            <tbody>
              {history.length === 0 && <tr><td colSpan={7} className="muted" style={{ textAlign: "center", padding: 24, fontSize: 12.5 }}>No services logged yet. Completed tasks appear here.</td></tr>}
              {history.map((l) => (
                <tr key={l.id}>
                  <td className="mono" style={{ fontSize: 12 }}>{new Date(l.doneAt).toLocaleDateString()}</td>
                  {!aircraftDbId && <td className="mono" style={{ fontSize: 12 }}>{l.aircraft}</td>}
                  <td style={{ fontSize: 12.5 }}>{l.task}</td>
                  <td className="mono tabular" style={{ textAlign: "right", fontSize: 12 }}>{l.hoursAt != null ? l.hoursAt.toFixed(1) : "—"}</td>
                  <td className="mono tabular" style={{ textAlign: "right", fontSize: 12 }}>{l.flightsAt ?? "—"}</td>
                  <td style={{ fontSize: 12 }}>{l.doneBy}</td>
                  <td style={{ fontSize: 12 }} className="muted">{l.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && <MaintenanceTaskModal task={editing} aircraft={aircraft} people={people} onClose={() => setEditing(null)}/>}
      {completing && <CompleteMaintenanceModal task={completing} onClose={() => setCompleting(null)}/>}
    </div>
  );
}

function MaintenanceTaskModal({ task, aircraft, people, onClose }) {
  const isNew = !!task._new;
  const ac0 = aircraft.find((a) => a.dbId === task.aircraftDbId) || aircraft[0];
  const [f, setF] = mxUseState(() => ({
    aircraftDbId: task.aircraftDbId || ac0?.dbId || "",
    type: task.type || "",
    useHours: task.intervalHours != null, hours: task.intervalHours ?? 25,
    useFlights: task.intervalFlights != null, flights: task.intervalFlights ?? 25,
    useDays: task.intervalDays != null, days: task.intervalDays ?? 90,
    dueDate: task.dueDate || "",
    // Baseline: when this task was last done (new tasks default to "now").
    lastDoneAt: task.lastDoneAt || todayISO(),
    lastDoneHours: task.lastDoneHours ?? (ac0?.hours || 0),
    lastDoneFlights: task.lastDoneFlights ?? (ac0?.flights || 0),
    priority: task.priority || "normal",
    assigneeId: task.assigneeId || "",
    notes: task.notes || "",
  }));
  const [saving, setSaving] = mxUseState(false);
  const toast = useToast();
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));
  const recurring = f.useHours || f.useFlights || f.useDays;
  const ac = aircraft.find((a) => a.dbId === f.aircraftDbId);

  function applyPreset(p) {
    setF((x) => ({ ...x, type: p.type, useHours: !!p.hours, hours: p.hours || x.hours, useFlights: !!p.flights, flights: p.flights || x.flights, useDays: !!p.days, days: p.days || x.days }));
  }

  async function save() {
    if (!f.aircraftDbId || !f.type.trim()) { toast({ kind: "warn", title: "Missing details", msg: "Choose an aircraft and name the task." }); return; }
    if (!recurring && !f.dueDate) { toast({ kind: "warn", title: "When is it due?", msg: "Set a due date, or make it recurring by hours / flights / days." }); return; }
    const row = {
      aircraft_id: f.aircraftDbId, type: f.type.trim(),
      interval_hours: f.useHours ? Number(f.hours) || null : null,
      interval_flights: f.useFlights ? parseInt(f.flights, 10) || null : null,
      interval_days: f.useDays ? parseInt(f.days, 10) || null : null,
      last_done_at: recurring ? (f.lastDoneAt || null) : (task.lastDoneAt || null),
      last_done_hours: recurring ? Number(f.lastDoneHours) || 0 : (task.lastDoneHours ?? null),
      last_done_flights: recurring ? parseInt(f.lastDoneFlights, 10) || 0 : (task.lastDoneFlights ?? null),
      due: f.useDays ? addDays(f.lastDoneAt || todayISO(), parseInt(f.days, 10) || 0) : recurring ? null : f.dueDate,
      priority: f.priority, assignee: f.assigneeId || null, notes: f.notes.trim() || null,
    };
    setSaving(true);
    const sb = window.__supabase;
    const { error } = isNew
      ? await sb.from("maintenance").insert({ ...row, status: "scheduled" })
      : await sb.from("maintenance").update(row).eq("id", task.id);
    setSaving(false);
    if (error) { toast({ kind: "warn", title: "Save failed", msg: error.message }); return; }
    toast({ kind: "success", title: isNew ? "Task added" : "Task updated", msg: `${row.type} · ${ac?.id || ""}` });
    await refresh();
    onClose();
  }

  const num = (k, w = 90) => <input className="input mono" type="number" min="0" value={f[k]} onChange={(e) => set(k, e.target.value)} style={{ width: w }}/>;
  return (
    <Modal open onClose={onClose} title={isNew ? "Add maintenance task" : "Edit maintenance task"} subtitle={ac ? `${ac.id} · ${ac.model} · ${ac.hours.toFixed(1)} h · ${ac.flights} flights` : ""} icon="wrench"
           footer={<>
             <button className="btn" onClick={onClose} disabled={saving}>Cancel</button>
             <button className="btn btn-primary" onClick={save} disabled={saving}>{saving ? <span className="loading-spin"/> : <Icon name="check" size={14}/>} {isNew ? "Add task" : "Save"}</button>
           </>}>
      {isNew && (
        <div style={{ marginBottom: 12 }}>
          <div className="field-label" style={{ marginBottom: 6 }}>Presets</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {MX_PRESETS.map((p) => <button key={p.type} className="btn btn-sm" onClick={() => applyPreset(p)}>{p.type}</button>)}
          </div>
        </div>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <div className="field"><label className="field-label">Aircraft</label>
          <select className="select" value={f.aircraftDbId} onChange={(e) => {
            const a = aircraft.find((x) => x.dbId === e.target.value);
            setF((p) => ({ ...p, aircraftDbId: e.target.value, ...(isNew && a ? { lastDoneHours: a.hours, lastDoneFlights: a.flights } : {}) }));
          }}>
            {aircraft.map((a) => <option key={a.dbId} value={a.dbId}>{a.id} — {a.model}</option>)}
          </select>
        </div>
        <div className="field"><label className="field-label">Task</label>
          <input className="input" value={f.type} onChange={(e) => set("type", e.target.value)} placeholder="e.g. Propeller inspection"/>
        </div>

        <div className="field" style={{ gridColumn: "span 2" }}>
          <label className="field-label">Repeat every <span className="muted" style={{ fontWeight: 400 }}>· whichever comes first</span></label>
          <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "center" }}>
            <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 12.5 }}><input type="checkbox" checked={f.useHours} onChange={(e) => set("useHours", e.target.checked)}/> {num("hours", 80)} flight hours</label>
            <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 12.5 }}><input type="checkbox" checked={f.useFlights} onChange={(e) => set("useFlights", e.target.checked)}/> {num("flights", 80)} flights</label>
            <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 12.5 }}><input type="checkbox" checked={f.useDays} onChange={(e) => set("useDays", e.target.checked)}/> {num("days", 80)} days</label>
          </div>
        </div>

        {recurring ? (
          <div className="field" style={{ gridColumn: "span 2" }}>
            <label className="field-label">Last done <span className="muted" style={{ fontWeight: 400 }}>· the countdown starts from here</span></label>
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: 12.5 }}>
              <input className="input mono" type="date" value={f.lastDoneAt} onChange={(e) => set("lastDoneAt", e.target.value)} style={{ width: 160 }}/>
              at {num("lastDoneHours")} h and {num("lastDoneFlights")} flights
            </div>
          </div>
        ) : (
          <div className="field"><label className="field-label">Due date</label>
            <input className="input mono" type="date" value={f.dueDate} onChange={(e) => set("dueDate", e.target.value)}/>
          </div>
        )}

        <div className="field"><label className="field-label">Priority</label>
          <select className="select" value={f.priority} onChange={(e) => set("priority", e.target.value)}>
            <option value="normal">Normal</option><option value="high">High</option><option value="low">Low</option>
          </select>
        </div>
        <div className="field"><label className="field-label">Assignee</label>
          <select className="select" value={f.assigneeId} onChange={(e) => set("assigneeId", e.target.value)}>
            <option value="">— Unassigned —</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.role ? ` · ${p.role}` : ""}</option>)}
          </select>
        </div>
        <div className="field" style={{ gridColumn: "span 2" }}><label className="field-label">Notes / procedure</label>
          <textarea className="input" rows="2" value={f.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Optional — manufacturer reference, torque values, parts…"/>
        </div>
      </div>
    </Modal>
  );
}

function CompleteMaintenanceModal({ task, onClose }) {
  const [notes, setNotes] = mxUseState("");
  const [saving, setSaving] = mxUseState(false);
  const toast = useToast();
  const recurring = task.intervalHours != null || task.intervalFlights != null || task.intervalDays != null;
  async function done() {
    setSaving(true);
    const { error } = await window.__supabase.rpc("complete_maintenance", { p_id: task.id, p_notes: notes });
    setSaving(false);
    if (error) {
      const msg = /FORBIDDEN/.test(error.message) ? "Your role can't sign off maintenance." : error.message;
      toast({ kind: "warn", title: "Could not complete", msg }); return;
    }
    toast({ kind: "success", title: "Service logged", msg: recurring ? `${task.type} — next one scheduled` : task.type });
    await refresh();
    onClose();
  }
  return (
    <Modal open onClose={onClose} title="Mark maintenance done" subtitle={`${task.type} · ${task.aircraft}`} icon="check"
           footer={<>
             <button className="btn" onClick={onClose} disabled={saving}>Cancel</button>
             <button className="btn btn-primary" onClick={done} disabled={saving}>{saving ? <span className="loading-spin"/> : <Icon name="check" size={14}/>} Log service</button>
           </>}>
      <div style={{ fontSize: 12.5, lineHeight: 1.55, marginBottom: 12 }}>
        This records the service in the aircraft's history at its current hours and flight count.
        {recurring ? " The next due point is recalculated from now." : " The task is then closed."}
      </div>
      <div className="field"><label className="field-label">Work done / parts replaced</label>
        <textarea className="input" rows="3" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Replaced all 4 props (SN …), torque checked"/>
      </div>
    </Modal>
  );
}

Object.assign(window, { MaintenancePanel, usePoDataRefresh });
