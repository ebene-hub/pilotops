// Printable logbooks (Phase 4): a pilot logbook and an aircraft logbook,
// built as standalone A4 HTML and printed from a hidden iframe ("Save as PDF").
// Same approach as the post-flight summary — no PDF library, real text (so the
// PDF is searchable), and the browser's print engine does the pagination.
//
// Layout follows the classic paper logbook: chronological rows, and on every
// page "this page / brought forward / total to date" totals.

export function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
// Minutes → "H:MM" (logbook convention); blank for 0 in per-row cells.
export const hmm = (min, blankZero = false) => {
  const m = Math.round(Number(min) || 0);
  if (blankZero && m === 0) return "";
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
};
const km = (m) => (m == null || !Number(m) ? "" : Number(m) >= 1000 ? (Number(m) / 1000).toFixed(1) + " km" : Math.round(Number(m)) + " m");
const dmy = (d) => {
  if (!d) return "";
  const x = typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(d + "T00:00:00") : new Date(d);
  return isNaN(x) ? "" : x.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
};
// Take-off time, 24 h (logbook convention).
const t24 = (e) => (e.startedAt ? new Date(e.startedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : e.time || "");
const chunk = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out.length ? out : [[]]; };

const BASE_CSS = `
  * { box-sizing: border-box; }
  html, body { margin: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #0b1220;
         font-size: 9pt; line-height: 1.4; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .page { page-break-after: always; break-after: page; }
  .page:last-child { page-break-after: auto; break-after: auto; }
  .rh { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2.5px solid #1d4ed8; padding-bottom: 8px; margin-bottom: 12px; }
  .brand { display: flex; align-items: center; gap: 9px; }
  .logo { width: 30px; height: 30px; border-radius: 7px; background: linear-gradient(135deg,#2563eb,#1d4ed8); color: #fff;
          display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 11px; }
  .bt { font-weight: 700; font-size: 13px; } .bs { font-size: 8px; color: #5b6479; text-transform: uppercase; letter-spacing: .09em; }
  .hm { text-align: right; font-size: 8.5px; color: #5b6479; line-height: 1.55; } .hm b { color: #0b1220; }
  h1 { font-size: 19px; margin: 6px 0 2px; } .sub { color: #5b6479; font-size: 9.5px; margin-bottom: 10px; }
  h2 { font-size: 9.5px; text-transform: uppercase; letter-spacing: .07em; color: #1d4ed8; border-bottom: 1px solid #e6e8ee;
       padding-bottom: 4px; margin: 16px 0 8px; break-after: avoid; }
  .kv { display: grid; grid-template-columns: repeat(2, 1fr); gap: 0 26px; }
  .kv div { display: flex; justify-content: space-between; gap: 10px; padding: 4px 0; border-bottom: 1px solid #eef0f4; }
  .kv span:first-child { color: #5b6479; } .kv span:last-child { font-weight: 600; text-align: right; }
  .tiles { display: grid; grid-template-columns: repeat(6, 1fr); gap: 6px; }
  .tile { border: 1px solid #e6e8ee; border-radius: 6px; padding: 6px 8px; background: #f8fafc; }
  .tile .k { font-size: 7.5px; color: #6b7280; text-transform: uppercase; letter-spacing: .05em; } .tile .v { font-size: 13px; font-weight: 700; margin-top: 1px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #cfd5df; padding: 3px 4px; vertical-align: top; }
  th { background: #eef2f8; font-size: 7.5px; text-transform: uppercase; letter-spacing: .04em; color: #374151; font-weight: 700; text-align: left; }
  td { font-size: 8.3px; }
  td.n, th.n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  td.c, th.c { text-align: center; }
  td.mono { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 7.8px; }
  tr { break-inside: avoid; }
  tfoot td { background: #f4f6fa; font-weight: 700; }
  tfoot tr.cum td { background: #e8eefb; }
  .muted { color: #8a92a3; }
  .ok { color: #15803d; font-weight: 600; } .warn { color: #b45309; font-weight: 600; } .bad { color: #b91c1c; font-weight: 600; }
  .cert { margin-top: 18px; padding: 10px 12px; border: 1px solid #cfd5df; border-radius: 6px; break-inside: avoid; }
  .sign { display: flex; gap: 40px; margin-top: 30px; }
  .sign div { flex: 1; border-top: 1px solid #9aa3b2; padding-top: 3px; font-size: 7.5px; color: #5b6479; text-transform: uppercase; letter-spacing: .05em; }
  .foot { margin-top: 8px; font-size: 7.5px; color: #9aa3b2; display: flex; justify-content: space-between; }
  .empty { padding: 18px; text-align: center; color: #8a92a3; font-style: italic; border: 1px dashed #cfd5df; border-radius: 6px; }
`;

function header({ kind, org, title, sub, right }) {
  return `<div class="rh"><div class="brand"><div class="logo">PO</div><div><div class="bt">${esc(org || "Pilot Ops")}</div><div class="bs">${esc(kind)}</div></div></div>
    <div class="hm">${right}</div></div>${title ? `<h1>${esc(title)}</h1>` : ""}${sub ? `<div class="sub">${esc(sub)}</div>` : ""}`;
}
const periodLabel = (from, to) => (from || to ? `${from ? dmy(from) : "First entry"} – ${to ? dmy(to) : "today"}` : "All records");

// ---------------------------------------------------------------- pilot ----
// entries: store LOGBOOK_ENTRIES rows for one pilot (any order).
// docs: store CURRENCIES rows for the pilot. pilot: TEAM_ROSTER row.
export function buildPilotLogbookHtml({ pilot = {}, org = "", entries = [], docs = [], from = null, to = null, rowsPerPage = 22 }) {
  const rows = entries.slice().sort((a, b) => (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")));
  const sum = (list) => list.reduce((t, e) => ({
    total: t.total + (e.duration || 0), day: t.day + (e.day || 0), night: t.night + (e.night || 0),
    vlos: t.vlos + (e.vlos || 0), bvlos: t.bvlos + (e.bvlos || 0), pic: t.pic + (e.role === "PIC" ? e.duration || 0 : 0),
    ldgs: t.ldgs + (Number(e.ldgs) || 0), dist: t.dist + (Number(e.distanceM) || 0), n: t.n + 1,
  }), { total: 0, day: 0, night: 0, vlos: 0, bvlos: 0, pic: 0, ldgs: 0, dist: 0, n: 0 });
  const all = sum(rows);
  const cut90 = Date.now() - 90 * 86400e3;
  const recent = sum(rows.filter((e) => new Date(e.date + "T12:00").getTime() >= cut90));
  const byType = {};
  rows.forEach((e) => { const k = e.aircraftModel || e.aircraft || "—"; byType[k] = byType[k] || { n: 0, min: 0 }; byType[k].n++; byType[k].min += e.duration || 0; });
  const licence = docs.find((d) => /licen[cs]e/i.test(d.kind + " " + d.label));
  const generated = new Date().toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short" });
  const right = `Pilot <b>${esc(pilot.name || "—")}</b>${pilot.shortId ? ` · ID <b>${esc(pilot.shortId)}</b>` : ""}<br>Period <b>${esc(periodLabel(from, to))}</b><br>Generated <b>${esc(generated)}</b>`;

  const docStatus = (d) => d.days == null ? `<span class="muted">No expiry</span>` : d.days < 0 ? `<span class="bad">Expired</span>` : d.days <= 30 ? `<span class="warn">${d.days} days left</span>` : `<span class="ok">Valid</span>`;
  const docsTable = docs.length
    ? `<table><thead><tr><th>Document</th><th>Type</th><th>Number</th><th>Issued</th><th>Expires</th><th>Status</th></tr></thead><tbody>${
        docs.map((d) => `<tr><td>${esc(d.title || d.label)}</td><td>${esc(d.kind)}</td><td class="mono">${esc(d.docNumber || "")}</td><td>${dmy(d.issuedOn)}</td><td>${dmy(d.expiresOn)}</td><td>${docStatus(d)}</td></tr>`).join("")}</tbody></table>`
    : `<div class="empty">No documents on file.</div>`;

  const tile = (k, v) => `<div class="tile"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`;
  const summary = `<div class="page">
    ${header({ kind: "Remote pilot logbook", org, title: "Remote Pilot Logbook", sub: `${pilot.name || "—"} · ${periodLabel(from, to)}`, right })}
    <h2>Pilot particulars</h2>
    <div class="kv">
      <div><span>Name</span><span>${esc(pilot.name || "—")}</span></div>
      <div><span>Pilot ID</span><span>${esc(pilot.shortId || "—")}</span></div>
      <div><span>Licence / certificate no.</span><span>${esc(licence?.docNumber || pilot.license || "—")}</span></div>
      <div><span>Licence class</span><span>${esc(pilot.licenseClass || licence?.title || "—")}</span></div>
      <div><span>Licence expiry</span><span>${esc(dmy(licence?.expiresOn || pilot.licenseExpiry) || "—")}</span></div>
      <div><span>Organisation</span><span>${esc(org || "—")}</span></div>
    </div>
    <h2>Totals for the period</h2>
    <div class="tiles">
      ${tile("Flights", all.n)}${tile("Total time", hmm(all.total))}${tile("As PIC", hmm(all.pic))}
      ${tile("Day", hmm(all.day))}${tile("Night", hmm(all.night))}${tile("Landings", all.ldgs)}
      ${tile("VLOS", hmm(all.vlos))}${tile("BVLOS", hmm(all.bvlos))}${tile("Distance flown", km(all.dist) || "—")}
      ${tile("Last 90 days", `${recent.n} · ${hmm(recent.total)}`)}${tile("First entry", rows[0] ? dmy(rows[0].date) : "—")}${tile("Last entry", rows.length ? dmy(rows[rows.length - 1].date) : "—")}
    </div>
    <h2>Time by aircraft type</h2>
    ${Object.keys(byType).length ? `<table style="width:60%"><thead><tr><th>Aircraft type</th><th class="n">Flights</th><th class="n">Time</th></tr></thead><tbody>${
      Object.entries(byType).sort((a, b) => b[1].min - a[1].min).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n">${v.n}</td><td class="n">${hmm(v.min)}</td></tr>`).join("")}</tbody></table>` : `<div class="empty">No flights in this period.</div>`}
    <h2>Licences, medical &amp; documents</h2>
    ${docsTable}
  </div>`;

  // Flight record pages with carried-forward totals.
  const pages = chunk(rows, rowsPerPage);
  let carried = sum([]);
  const cols = `<tr><th class="c">#</th><th>Date</th><th>Take-off</th><th>Aircraft type</th><th>ID</th><th>Role</th><th>Mission / area</th>
    <th class="n">Total</th><th class="n">Day</th><th class="n">Night</th><th class="n">VLOS</th><th class="n">BVLOS</th><th class="n">Ldg</th><th class="n">Distance</th><th class="n">Max alt</th><th>Remarks</th></tr>`;
  const totRow = (label, t, cls = "") => `<tr class="${cls}"><td colspan="7" style="text-align:right">${label}</td><td class="n">${hmm(t.total)}</td><td class="n">${hmm(t.day)}</td><td class="n">${hmm(t.night)}</td><td class="n">${hmm(t.vlos)}</td><td class="n">${hmm(t.bvlos)}</td><td class="n">${t.ldgs}</td><td class="n">${km(t.dist)}</td><td></td><td></td></tr>`;
  let idx = 0;
  const recordPages = pages.map((list, p) => {
    const page = sum(list);
    const bf = carried;
    carried = { total: bf.total + page.total, day: bf.day + page.day, night: bf.night + page.night, vlos: bf.vlos + page.vlos, bvlos: bf.bvlos + page.bvlos, pic: bf.pic + page.pic, ldgs: bf.ldgs + page.ldgs, dist: bf.dist + page.dist, n: bf.n + page.n };
    const body = list.length ? list.map((e) => {
      idx += 1;
      const remarks = [e.mode && e.mode !== "Auto" ? e.mode : "", e.flightCode && e.flightCode !== "—" ? e.flightCode : "", e.notes && e.notes !== e.area ? e.notes : ""].filter(Boolean).join(" · ");
      return `<tr><td class="c">${idx}</td><td style="white-space:nowrap">${dmy(e.date)}</td><td class="mono">${esc(t24(e))}</td><td>${esc(e.aircraftModel || e.model || "")}</td><td class="mono">${esc(e.aircraftCode || "")}</td><td>${esc(e.role || "PIC")}</td><td>${esc(e.area || "")}</td>
        <td class="n">${hmm(e.duration)}</td><td class="n">${hmm(e.day, true)}</td><td class="n">${hmm(e.night, true)}</td><td class="n">${hmm(e.vlos, true)}</td><td class="n">${hmm(e.bvlos, true)}</td><td class="n">${e.ldgs || ""}</td>
        <td class="n">${km(e.distanceM)}</td><td class="n">${e.maxAltM != null ? Math.round(e.maxAltM) + " m" : ""}</td><td>${esc(remarks)}</td></tr>`;
    }).join("") : `<tr><td colspan="16" class="muted" style="text-align:center;padding:14px">No flights in this period.</td></tr>`;
    const last = p === pages.length - 1;
    return `<div class="page">
      ${header({ kind: "Remote pilot logbook — flight record", org, right: `Pilot <b>${esc(pilot.name || "—")}</b><br>Page <b>${p + 1}</b> of <b>${pages.length}</b>` })}
      <table><thead>${cols}</thead><tbody>${body}</tbody>
        <tfoot>${totRow("Totals this page", page)}${totRow("Brought forward", bf)}${totRow("Total to date", carried, "cum")}</tfoot></table>
      ${last ? `<div class="cert">I certify that the entries in this logbook are a true record of my flights.
          <div class="sign"><div>Pilot signature</div><div>Date</div></div></div>` : ""}
      <div class="foot"><span>Generated by Pilot Ops from recorded flights · times in H:MM</span><span>${esc(pilot.name || "")} · page ${p + 1}/${pages.length}</span></div>
    </div>`;
  });

  return docShell(`${pilot.name || "Pilot"} — Pilot logbook`, "A4 landscape", summary + recordPages.join(""));
}

// ------------------------------------------------------------- aircraft ----
// ac: store AIRCRAFT row. flights: [{code, started_at, ended_at, area, distance_m, max_alt_m, pilot, batteries, source}]
// mxLog: store MAINTENANCE_LOG rows; tasks: store MAINTENANCE rows; batteries: store BATTERIES rows.
export function buildAircraftLogbookHtml({ ac = {}, org = "", flights = [], mxLog = [], tasks = [], batteries = [], from = null, to = null, rowsPerPage = 22, laterMinutes = 0 }) {
  const rows = flights.slice().sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)));
  const durMin = (f) => (f.duration_min != null ? Number(f.duration_min) : f.started_at && f.ended_at ? Math.max(0, (Date.parse(f.ended_at) - Date.parse(f.started_at)) / 60000) : 0);
  const totalMin = rows.reduce((s, f) => s + durMin(f), 0);
  // Airframe hours before the first row = current total − everything flown since
  // (this period + anything after it). Only shown when it's consistent.
  const bfMin = Math.round(Number(ac.hours || 0) * 60 - totalMin - laterMinutes);
  const showRunning = bfMin >= 0;
  const generated = new Date().toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short" });
  const right = `Aircraft <b>${esc(ac.id || "—")}</b>${ac.serial ? ` · S/N <b>${esc(ac.serial)}</b>` : ""}<br>Period <b>${esc(periodLabel(from, to))}</b><br>Generated <b>${esc(generated)}</b>`;

  const st = (s) => s === "overdue" ? `<span class="bad">Overdue</span>` : s === "due_soon" ? `<span class="warn">Due soon</span>` : `<span class="ok">OK</span>`;
  const rule = (m) => [m.intervalHours ? `every ${m.intervalHours} h` : "", m.intervalFlights ? `every ${m.intervalFlights} flights` : "", m.intervalDays ? `every ${m.intervalDays} days` : ""].filter(Boolean).join(" / ") || (m.dueDate ? `due ${dmy(m.dueDate)}` : "one-off");
  const left = (m) => [m.hoursLeft != null ? `${m.hoursLeft} h` : "", m.flightsLeft != null ? `${m.flightsLeft} flights` : "", m.daysLeft != null ? `${m.daysLeft} days` : ""].filter(Boolean).join(" · ");
  const open = tasks.filter((m) => m.status !== "done" && m.status !== "cancelled");
  const tile = (k, v) => `<div class="tile"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`;

  const summary = `<div class="page">
    ${header({ kind: "Aircraft logbook", org, title: `Aircraft Logbook — ${ac.id || ""}`, sub: `${ac.model || ""}${ac.serial ? " · S/N " + ac.serial : ""} · ${periodLabel(from, to)}`, right })}
    <h2>Aircraft particulars</h2>
    <div class="kv">
      <div><span>Aircraft ID</span><span>${esc(ac.id || "—")}</span></div>
      <div><span>Make / model</span><span>${esc(ac.model || "—")}</span></div>
      <div><span>Serial number</span><span>${esc(ac.serial || "—")}</span></div>
      <div><span>Payload</span><span>${esc(ac.payload || "—")}</span></div>
      <div><span>In service since</span><span>${esc(dmy(ac.inService) || "—")}</span></div>
      <div><span>Status</span><span>${esc(ac.status || "—")}</span></div>
    </div>
    <h2>Totals</h2>
    <div class="tiles">
      ${tile("Airframe hours", hmm(Number(ac.hours || 0) * 60))}${tile("Total flights", ac.flights ?? "—")}${tile("Flights in period", rows.length)}
      ${tile("Time in period", hmm(totalMin))}${tile("Open maintenance", open.length)}${tile("Batteries", batteries.length)}
    </div>
    <h2>Open maintenance tasks</h2>
    ${open.length ? `<table><thead><tr><th>Task</th><th>Interval</th><th>Last done</th><th>Remaining</th><th>Status</th><th>Assigned</th></tr></thead><tbody>${
      open.map((m) => `<tr><td>${esc(m.type)}</td><td>${esc(rule(m))}</td><td>${m.lastDoneAt ? dmy(m.lastDoneAt) + (m.lastDoneHours != null ? ` · ${m.lastDoneHours} h` : "") : "—"}</td><td>${esc(left(m))}</td><td>${st(m.state)}</td><td>${esc(m.assignee && m.assignee !== "—" ? m.assignee : "")}</td></tr>`).join("")}</tbody></table>` : `<div class="empty">No open maintenance tasks.</div>`}
    <h2>Batteries</h2>
    ${batteries.length ? `<table><thead><tr><th>Battery</th><th class="n">Cycles</th><th class="n">Rated</th><th class="n">Health</th><th>Status</th></tr></thead><tbody>${
      batteries.map((b) => `<tr><td class="mono">${esc(b.id)}</td><td class="n">${b.cycles ?? ""}</td><td class="n">${b.cycleRating || ""}</td><td class="n">${b.health != null ? b.health + "%" : ""}</td><td>${esc(b.status || "")}</td></tr>`).join("")}</tbody></table>` : `<div class="empty">No batteries paired with this aircraft.</div>`}
    <h2>Maintenance history</h2>
    ${mxLog.length ? `<table><thead><tr><th>Date</th><th>Task</th><th class="n">Airframe hours</th><th class="n">Flights</th><th>Done by</th><th>Notes</th></tr></thead><tbody>${
      mxLog.slice().sort((a, b) => String(b.doneAt).localeCompare(String(a.doneAt))).map((l) => `<tr><td style="white-space:nowrap">${dmy(l.doneAt)}</td><td>${esc(l.task)}</td><td class="n">${l.hoursAt ?? ""}</td><td class="n">${l.flightsAt ?? ""}</td><td>${esc(l.doneBy)}</td><td>${esc(l.notes)}</td></tr>`).join("")}</tbody></table>` : `<div class="empty">No maintenance recorded in Pilot Ops yet.</div>`}
  </div>`;

  const pages = chunk(rows, rowsPerPage);
  let run = bfMin, idx = 0, carried = 0;
  const flightPages = pages.map((list, p) => {
    const pageMin = list.reduce((s, f) => s + durMin(f), 0);
    const bf = carried; carried += pageMin;
    const body = list.length ? list.map((f) => {
      idx += 1; const d = durMin(f); run += d;
      const t0 = f.started_at ? new Date(f.started_at) : null, t1 = f.ended_at ? new Date(f.ended_at) : null;
      const tt = (t) => t ? t.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "";
      return `<tr><td class="c">${idx}</td><td style="white-space:nowrap">${dmy(f.started_at || f.date)}</td><td class="mono">${esc(f.code || "")}</td><td>${esc(f.pilot || "")}</td>
        <td class="mono">${f.timeKnown === false ? "" : tt(t0) + (t1 ? "–" + tt(t1) : "")}</td><td>${esc(f.area || "")}</td><td class="n">${hmm(d)}</td>${showRunning ? `<td class="n">${hmm(run)}</td>` : ""}
        <td class="n">${km(f.distance_m)}</td><td class="n">${f.max_alt_m != null ? Math.round(f.max_alt_m) + " m" : ""}</td><td class="mono">${esc((f.batteries || []).join(", "))}</td><td>${esc(f.source || "")}</td></tr>`;
    }).join("") : `<tr><td colspan="${showRunning ? 12 : 11}" class="muted" style="text-align:center;padding:14px">No flights in this period.</td></tr>`;
    const span = 6;
    const tot = (label, m, cls = "") => `<tr class="${cls}"><td colspan="${span}" style="text-align:right">${label}</td><td class="n">${hmm(m)}</td>${showRunning ? "<td></td>" : ""}<td colspan="4"></td></tr>`;
    return `<div class="page">
      ${header({ kind: "Aircraft logbook — flight record", org, right: `Aircraft <b>${esc(ac.id || "—")}</b> · ${esc(ac.model || "")}<br>Page <b>${p + 1}</b> of <b>${pages.length}</b>` })}
      ${p === 0 && showRunning ? `<div class="sub">Airframe time brought forward to this record: <b>${hmm(bfMin)}</b></div>` : ""}
      <table><thead><tr><th class="c">#</th><th>Date</th><th>Flight</th><th>Pilot</th><th>Times</th><th>Mission / area</th><th class="n">Time</th>${showRunning ? `<th class="n">Airframe total</th>` : ""}<th class="n">Distance</th><th class="n">Max alt</th><th>Batteries</th><th>Source</th></tr></thead>
        <tbody>${body}</tbody><tfoot>${tot("Totals this page", pageMin)}${tot("Brought forward", bf)}${tot("Total for the period", carried, "cum")}</tfoot></table>
      <div class="foot"><span>Generated by Pilot Ops from recorded flights · times in H:MM</span><span>${esc(ac.id || "")} · page ${p + 1}/${pages.length}</span></div>
    </div>`;
  });

  return docShell(`${ac.id || "Aircraft"} — Aircraft logbook`, "A4 landscape", summary + flightPages.join(""));
}

function docShell(title, size, body) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>@page { size: ${size}; margin: 11mm 10mm 11mm; }${BASE_CSS}</style></head><body>${body}</body></html>`;
}

// Print a standalone HTML document from a hidden iframe (→ "Save as PDF").
export function printHtml(html) {
  if (typeof window !== "undefined" && window.__poPrintHook) { window.__poPrintHook(html); return; }   // tests
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;";
  document.body.appendChild(iframe);
  const idoc = iframe.contentWindow.document;
  idoc.open(); idoc.write(html); idoc.close();
  const fire = () => {
    try { iframe.contentWindow.focus(); iframe.contentWindow.print(); } catch {}
    setTimeout(() => { try { iframe.remove(); } catch {} }, 1500);
  };
  if (idoc.readyState === "complete") setTimeout(fire, 60); else iframe.onload = fire;
}
