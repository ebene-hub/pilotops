// Web Worker: parse a flight log off the main thread (big .bin/.ulg files).
import { parseFlightLog, FlightLogError } from "./flightlog.js";

self.onmessage = (e) => {
  const { id, buf, name } = e.data;
  try {
    self.postMessage({ id, ok: true, result: parseFlightLog(buf, name) });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof FlightLogError ? err.message : `Could not read this log: ${err.message}`, known: err instanceof FlightLogError });
  }
};
