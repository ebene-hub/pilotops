// Per-user notification read/clear state. Notifications are org-wide append-only
// event rows with no per-user flag, so "read" and "cleared" are tracked locally
// per user/device — marking read or clearing never affects other members.
const READ_KEY = "po:notif:readAt";
const CLEAR_KEY = "po:notif:clearedAt";

const get = (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } };
const set = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

// Rows the user hasn't cleared (newer than the clear marker).
export function visibleNotifs(items) {
  const c = get(CLEAR_KEY);
  return c ? items.filter((n) => n.created_at > c) : items;
}

// Count of visible rows newer than the last "mark all read".
export function unreadCount(items) {
  const r = get(READ_KEY);
  return visibleNotifs(items).filter((n) => !r || n.created_at > r).length;
}

export function isUnread(n) {
  const r = get(READ_KEY);
  return !r || n.created_at > r;
}

// Mark everything currently present as read (remembers the newest timestamp).
export function markAllRead(items) {
  const latest = (items && items[0] && items[0].created_at) || new Date().toISOString();
  set(READ_KEY, latest);
}

// Hide everything up to now from this user's list.
export function clearAllNotifs() {
  const now = new Date().toISOString();
  set(CLEAR_KEY, now);
  set(READ_KEY, now);
}

// Compliance alerts raised by the DB (migration 0043): maintenance due/overdue,
// battery cycle limits, pilot document expiry. Returns null for other types.
export function complianceNotif(n) {
  const p = n.payload || {};
  if (n.type === "maintenance_due") {
    const left = p.hours_left != null ? `${p.hours_left} h` : p.flights_left != null ? `${p.flights_left} flights` : p.days_left != null ? `${p.days_left} d` : "";
    return { icon: "wrench", urgent: p.state === "overdue",
      label: `Maintenance ${p.state === "overdue" ? "overdue" : "due soon"} · ${p.task || ""} · ${p.aircraft || ""}${p.state !== "overdue" && left ? ` (${left} left)` : ""}` };
  }
  if (n.type === "battery_cycles") {
    return { icon: "battery", urgent: p.state === "eol",
      label: `Battery ${p.battery || ""} ${p.state === "eol" ? "reached its cycle limit" : "nearing its cycle limit"} · ${p.cycles}/${p.rating}` };
  }
  if (n.type === "mission_upcoming") {
    const when = p.start ? new Date(p.start).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "";
    return { icon: "calendar", urgent: p.risk_level === "high",
      label: `Mission ${p.code || ""} · ${p.title || ""} — ${when}${p.pilot ? ` · ${p.pilot}` : ""}${p.risk_level === "high" ? " · high risk" : ""}` };
  }
  if (n.type === "document_expiry") {
    const who = p.pilot ? ` (${p.pilot})` : "";
    return { icon: "doc", urgent: p.bucket === "expired",
      label: p.bucket === "expired" ? `${p.document || "Document"}${who} has expired` : `${p.document || "Document"}${who} expires in ${p.days_left} days` };
  }
  return null;
}
