// Live flight positions + DJI telemetry.
//   controller = GGIS UAV Companion GPS (flights.cur_lat/cur_lng)
//   drone      = DJI FlightHub 2 device state, written by the stream-gateway
//                (flights.drone_lat/drone_lng/telemetry/telemetry_at — migration 0042)
import React from "react";
import { supabase } from "./supabase.js";

// A telemetry snapshot older than this is "stale": keep the last-known drone
// position on the map (dimmed) but stop showing the numbers as live.
export const TELEMETRY_STALE_MS = 15000;

// Merge a realtime `flights` row into a mapped flight (see mapFlight in store.jsx).
export function applyFlightRow(f, row) {
  if (!row) return f;
  return {
    ...f,
    lat: row.cur_lat ?? f.lat, lng: row.cur_lng ?? f.lng,
    controllerLat: row.cur_lat ?? f.controllerLat, controllerLng: row.cur_lng ?? f.controllerLng,
    droneLat: row.drone_lat ?? f.droneLat, droneLng: row.drone_lng ?? f.droneLng,
    telemetry: row.telemetry ?? f.telemetry,
    telemetryAt: row.telemetry_at ? new Date(row.telemetry_at).getTime() : f.telemetryAt,
  };
}

// The flight's telemetry if it's fresh, else null.
export function liveTelemetry(f) {
  if (!f?.telemetry || !f.telemetryAt) return null;
  return Date.now() - f.telemetryAt < TELEMETRY_STALE_MS ? f.telemetry : null;
}

// Map pins for one flight: the controller, the drone, and a dashed link between.
export function flightMapItems(f, { color, label } = {}) {
  const pins = [], paths = [];
  const c = color || f.pilot?.color || "#2563eb";
  const hasCtrl = f.controllerLat != null && f.controllerLng != null;
  const hasDrone = f.droneLat != null && f.droneLng != null;
  const tel = liveTelemetry(f);
  if (hasDrone) {
    pins.push({ lat: f.droneLat, lng: f.droneLng, kind: "drone", color: c, label: label || f.id,
      heading: tel?.heading ?? null, stale: !tel });
  }
  if (hasCtrl) {
    pins.push({ lat: f.controllerLat, lng: f.controllerLng, kind: hasDrone ? "controller" : "drone", color: c,
      label: hasDrone ? "Controller" : (label || f.id) });
  }
  if (hasDrone && hasCtrl) paths.push({ latlngs: [[f.controllerLat, f.controllerLng], [f.droneLat, f.droneLng]], color: c });
  if (!hasDrone && !hasCtrl && f.lat != null && f.lng != null) {
    pins.push({ lat: f.lat, lng: f.lng, kind: "drone", color: c, label: label || f.id });
  }
  return { pins, paths };
}

// Keep a list of mapped flights live: merges realtime `flights` UPDATEs (controller
// GPS + DJI telemetry) and re-renders every few seconds so staleness is re-evaluated.
export function useLiveFlights(flights) {
  const [rows, setRows] = React.useState({});
  const [, setTick] = React.useState(0);
  React.useEffect(() => {
    const ch = supabase.channel("flights-live-" + Math.random().toString(36).slice(2, 8))
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "flights" }, (p) => {
        if (p.new?.id) setRows((r) => ({ ...r, [p.new.id]: p.new }));
      })
      .subscribe();
    const t = setInterval(() => setTick((x) => x + 1), 5000);
    return () => { clearInterval(t); try { supabase.removeChannel(ch); } catch {} };
  }, []);
  return (flights || []).map((f) => applyFlightRow(f, rows[f.dbId]));
}

// Display helpers — "—" when there's no live value.
export const fmtNum = (v, digits = 0) => (v == null || !Number.isFinite(Number(v)) ? "—" : Number(v).toFixed(digits));
