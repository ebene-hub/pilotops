// Activity heartbeat: stamps profiles.last_active for the signed-in user so the
// admin Members view shows a real "Last active". Writes on start, when the tab
// becomes visible again, and every few minutes while it stays visible.
import { supabase } from "./supabase.js";

const INTERVAL_MS = 5 * 60 * 1000;

export function startActivityHeartbeat(userId) {
  if (!userId) return;
  let last = 0;
  const beat = () => {
    if (document.visibilityState !== "visible") return;
    const now = Date.now();
    if (now - last < 60000) return; // throttle focus/visibility bursts
    last = now;
    supabase.from("profiles").update({ last_active: new Date(now).toISOString() }).eq("id", userId)
      .then(({ error }) => { if (error) console.warn("last_active update failed", error.message); });
  };
  beat();
  setInterval(beat, INTERVAL_MS);
  document.addEventListener("visibilitychange", beat);
}
