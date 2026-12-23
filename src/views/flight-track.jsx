import React from "react";
// Pilot Ops — Recorded flight track + replay (migration 0043).
// The stream-gateway writes each DJI FlightHub 2 fix onto the live flight; a DB
// trigger appends it to flight_track. This modal draws the trace, replays it
// with a scrubber, plots altitude, and exports GPX for regulators / GIS.
const { useState: ftUseState, useEffect: ftUseEffect, useMemo: ftUseMemo, useRef: ftUseRef } = React;

const fmtDist = (m) => (m == null ? "—" : m >= 1000 ? (m / 1000).toFixed(2) + " km" : Math.round(m) + " m");
const fmtClockS = (s) => {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(r).padStart(2, "0");
};

function toGPX(name, pts) {
  const esc = (x) => String(x).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
  const seg = pts.map((p) => `      <trkpt lat="${p.lat}" lon="${p.lng}">${p.alt != null ? `<ele>${p.alt}</ele>` : ""}<time>${new Date(p.t).toISOString()}</time></trkpt>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Pilot Ops" xmlns="http://www.topografix.com/GPX/1/1">
  <trk><name>${esc(name)}</name>
    <trkseg>
${seg}
    </trkseg>
  </trk>
</gpx>`;
}

function AltitudeProfile({ pts, idx, onSeek }) {
  const W = 600, H = 90, pad = 4;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t || t0 + 1;
  const alts = pts.map((p) => p.alt ?? 0);
  const maxA = Math.max(1, ...alts), minA = Math.min(0, ...alts);
  const x = (t) => pad + ((t - t0) / Math.max(1, t1 - t0)) * (W - 2 * pad);
  const y = (a) => H - pad - ((a - minA) / Math.max(1, maxA - minA)) * (H - 2 * pad);
  const d = pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.alt ?? 0).toFixed(1)}`).join(" ");
  const cur = pts[idx];
  function seek(e) {
    const r = e.currentTarget.getBoundingClientRect();
    const t = t0 + ((e.clientX - r.left) / r.width) * (t1 - t0);
    let best = 0;
    for (let i = 0; i < pts.length; i++) if (Math.abs(pts[i].t - t) < Math.abs(pts[best].t - t)) best = i;
    onSeek(best);
  }
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ width: "100%", height: 90, cursor: "pointer", display: "block" }} onClick={seek}>
      <path d={`${d} L${x(t1)},${H - pad} L${x(t0)},${H - pad} Z`} fill="color-mix(in oklab, var(--accent) 14%, transparent)" stroke="none"/>
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth="1.5" vectorEffect="non-scaling-stroke"/>
      {cur && <line x1={x(cur.t)} x2={x(cur.t)} y1={0} y2={H} stroke="var(--text)" strokeWidth="1" strokeDasharray="3 3" vectorEffect="non-scaling-stroke"/>}
    </svg>
  );
}

function FlightTrackModal({ flightId, entryId, title, subtitle, onClose }) {
  const [pts, setPts] = ftUseState(null);
  const [flight, setFlight] = ftUseState(null);
  const [err, setErr] = ftUseState("");
  const [idx, setIdx] = ftUseState(0);
  const [playing, setPlaying] = ftUseState(false);
  const [speed, setSpeed] = ftUseState(8);
  const [basemap, setBasemap] = ftUseState("satellite");
  const toast = useToast();
  const timer = ftUseRef(null);

  ftUseEffect(() => {
    let dead = false;
    (async () => {
      const sb = window.__supabase;
      // A live flight's track (0043) or an imported log on a logbook entry (0044).
      const [tr, fl] = await Promise.all([
        sb.from("flight_track").select("t,lat,lng,alt,speed,heading,battery").eq(entryId ? "entry_id" : "flight_id", entryId || flightId).order("t").limit(20000),
        entryId
          ? sb.from("logbook_entries").select("notes,started_at,duration_min,distance_m,max_alt_m,max_home_m,track_points,track_source").eq("id", entryId).single()
          : sb.from("flights").select("code,area,started_at,ended_at,distance_m,max_alt_m,max_home_m,track_points,launch_lat,launch_lng").eq("id", flightId).single(),
      ]);
      if (dead) return;
      if (tr.error) { setErr(tr.error.message); setPts([]); return; }
      setPts((tr.data || []).map((p) => ({ ...p, t: new Date(p.t).getTime() })));
      const f = fl.data || null;
      // Normalise the entry shape onto the flight fields the modal reads.
      setFlight(f && entryId ? { ...f, area: f.notes, ended_at: f.started_at && f.duration_min ? new Date(new Date(f.started_at).getTime() + f.duration_min * 60000).toISOString() : null } : f);
    })();
    return () => { dead = true; };
  }, [flightId, entryId]);

  // Replay: a virtual clock advancing at real time × speed.
  const idxRef = ftUseRef(0); idxRef.current = idx;
  ftUseEffect(() => {
    clearInterval(timer.current);
    if (!playing || !pts?.length) return;
    const t0 = pts[0].t;
    let clock = pts[idxRef.current].t - t0, last = performance.now();
    timer.current = setInterval(() => {
      const now = performance.now(); clock += (now - last) * speed; last = now;
      const target = t0 + clock;
      let j = idxRef.current;
      while (j < pts.length - 1 && pts[j + 1].t <= target) j++;
      if (j >= pts.length - 1) setPlaying(false);
      if (j !== idxRef.current) setIdx(j);
    }, 100);
    return () => clearInterval(timer.current);
  }, [playing, speed, pts]);

  const latlngs = ftUseMemo(() => (pts || []).map((p) => [p.lat, p.lng]), [pts]);
  const cur = pts?.[idx];
  const t0 = pts?.[0]?.t || 0;

  const flightPaths = ftUseMemo(() => latlngs.length > 1 ? [
    { latlngs, color: "#f59e0b", dashed: false, weight: 3, opacity: 0.95, fit: true },
    { latlngs: latlngs.slice(0, idx + 1), color: "var(--accent)", dashed: false, weight: 4, opacity: 1 },
  ] : [], [latlngs, idx]);

  const pins = ftUseMemo(() => {
    if (!pts?.length) return [];
    const out = [{ id: "home", lat: pts[0].lat, lng: pts[0].lng, color: "#16a34a", label: "Take-off" }];
    if (cur) out.push({ id: "uav", kind: "drone", lat: cur.lat, lng: cur.lng, heading: cur.heading, color: "var(--accent)", label: cur.alt != null ? `${Math.round(cur.alt)} m` : "" });
    return out;
  }, [pts, cur]);

  function exportGPX() {
    if (!pts?.length) return;
    const name = (flight?.code || title || "flight").replace(/[^\w.\-]+/g, "_");
    const url = URL.createObjectURL(new Blob([toGPX(name, pts)], { type: "application/gpx+xml" }));
    const a = document.createElement("a"); a.href = url; a.download = `${name}.gpx`;
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    toast({ kind: "success", title: "GPX exported", msg: `${pts.length} points` });
  }

  const durS = flight?.started_at && flight?.ended_at ? (new Date(flight.ended_at) - new Date(flight.started_at)) / 1000 : null;
  const stats = [
    ["Duration", durS != null ? fmtClockS(durS) : "—"],
    ["Distance flown", fmtDist(flight?.distance_m != null ? Number(flight.distance_m) : null)],
    ["Max altitude", flight?.max_alt_m != null ? `${Number(flight.max_alt_m).toFixed(0)} m` : "—"],
    ["Max range from home", fmtDist(flight?.max_home_m != null ? Number(flight.max_home_m) : null)],
  ];

  return (
    <Modal open onClose={onClose} title={title || flight?.code || "Flight track"} subtitle={[subtitle || flight?.area || "", flight?.track_source].filter(Boolean).join(" · ")} icon="pin" size="lg"
           footer={<>
             <button className="btn" onClick={onClose}>Close</button>
             <button className="btn" disabled={!pts?.length} onClick={exportGPX}><Icon name="download" size={14}/> Export GPX</button>
           </>}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10, marginBottom: 12 }}>
        {stats.map(([k, v]) => (
          <div key={k} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
            <div style={{ fontSize: 10.5, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.05em" }}>{k}</div>
            <div className="mono" style={{ fontSize: 15, fontWeight: 600, marginTop: 2 }}>{v}</div>
          </div>
        ))}
      </div>

      {pts == null ? (
        <div className="muted" style={{ padding: 40, textAlign: "center" }}><span className="loading-spin"/> Loading track…</div>
      ) : !pts.length ? (
        <div style={{ padding: 28, textAlign: "center", border: "1px dashed var(--border)", borderRadius: 10 }}>
          <Icon name="pin" size={22} style={{ color: "var(--text-3)" }}/>
          <div style={{ fontWeight: 600, marginTop: 8 }}>No recorded track for this flight</div>
          <div className="muted" style={{ fontSize: 12.5, marginTop: 4, lineHeight: 1.5 }}>
            {err || (entryId ? "Import a flight log onto this entry to see its track." : "Tracks are recorded automatically from DJI FlightHub 2 while a mission is live. The aircraft's serial number must match the drone's SN in FlightHub.")}
          </div>
        </div>
      ) : (
        <>
          <MapCanvas basemap={basemap} onBasemapChange={setBasemap} pins={pins} flightPaths={flightPaths} height={360}
                     showLegend={false} fitSig={`track:${entryId || flightId}:${pts.length}`} fitMaxZoom={18}/>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10 }}>
            <button className="btn btn-sm btn-primary" onClick={() => { if (idx >= pts.length - 1) setIdx(0); setPlaying((p) => !p); }} style={{ minWidth: 78 }}>
              <Icon name={playing ? "pause" : "play"} size={12}/> {playing ? "Pause" : "Replay"}
            </button>
            <input type="range" min="0" max={pts.length - 1} value={idx} onChange={(e) => { setPlaying(false); setIdx(+e.target.value); }} style={{ flex: 1 }}/>
            <span className="mono" style={{ fontSize: 12, minWidth: 92, textAlign: "right" }}>{fmtClockS((cur.t - t0) / 1000)} / {fmtClockS((pts[pts.length - 1].t - t0) / 1000)}</span>
            <select className="select" value={speed} onChange={(e) => setSpeed(+e.target.value)} style={{ width: 84, height: 28, fontSize: 12 }}>
              {[1, 4, 8, 16, 32].map((s) => <option key={s} value={s}>{s}×</option>)}
            </select>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8, marginTop: 8, fontSize: 12 }} className="mono">
            <span>Alt {cur.alt != null ? `${cur.alt.toFixed(0)} m` : "—"}</span>
            <span>Speed {cur.speed != null ? `${cur.speed.toFixed(1)} m/s` : "—"}</span>
            <span>Heading {cur.heading != null ? `${Math.round(cur.heading)}°` : "—"}</span>
            <span>Battery {cur.battery != null ? `${Math.round(cur.battery)}%` : "—"}</span>
          </div>
          <div style={{ marginTop: 10, border: "1px solid var(--border)", borderRadius: 8, padding: "6px 8px" }}>
            <div style={{ fontSize: 10.5, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: 4 }}>Altitude profile · click to seek</div>
            <AltitudeProfile pts={pts} idx={idx} onSeek={(i) => { setPlaying(false); setIdx(i); }}/>
          </div>
        </>
      )}
    </Modal>
  );
}

Object.assign(window, { FlightTrackModal });
