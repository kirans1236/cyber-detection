import { useEffect, useRef, useState } from "react";

/**
 * Connects to the server's live event stream. The server pushes the same question
 * to every student at the same moment. If the stream is blocked, it falls back to polling.
 * Returns the latest state, whether the stream is connected, and a clock ref holding
 * (serverTime - localTime) so countdowns match the server and every device.
 */
export function useLiveState(playerId, onKicked) {
  const [snap, setSnap] = useState({ state: null, forId: null });
  const [connected, setConnected] = useState(false);
  const clock = useRef(0);
  const connectedRef = useRef(false);
  const kickedRef = useRef(onKicked);
  kickedRef.current = onKicked;

  useEffect(() => {
    let es = null;
    let closed = false;
    let lastEvent = Date.now();
    const qs = `playerId=${encodeURIComponent(playerId || "")}`;

    const setConn = (v) => { connectedRef.current = v; setConnected(v); };
    const apply = (d) => {
      clock.current = d.serverNow - Date.now();
      lastEvent = Date.now();
      setSnap({ state: d, forId: playerId || "" });
    };

    const open = () => {
      if (closed) return;
      es = new EventSource(`/api/stream?${qs}`);
      es.onopen = () => setConn(true);
      es.onerror = () => setConn(false);
      es.addEventListener("state", (e) => { setConn(true); apply(JSON.parse(e.data)); });
      es.addEventListener("ping", (e) => {
        lastEvent = Date.now();
        clock.current = JSON.parse(e.data).serverNow - Date.now();
      });
      es.addEventListener("kicked", () => { es.close(); kickedRef.current?.(); });
    };
    open();

    // Fallback polling while the stream is down, and a watchdog for silently dead streams.
    const poll = setInterval(async () => {
      if (connectedRef.current) return;
      try {
        const r = await fetch(`/api/state?${qs}`, { cache: "no-store" });
        if (r.ok) apply(await r.json());
      } catch { /* offline */ }
    }, 4000);
    const watchdog = setInterval(() => {
      if (es && Date.now() - lastEvent > 40000) { es.close(); open(); }
    }, 10000);

    return () => { closed = true; clearInterval(poll); clearInterval(watchdog); es?.close(); };
  }, [playerId]);

  return { state: snap.state, forId: snap.forId, connected, clock };
}

/** Milliseconds left until `endsAt` (server time), re-rendering about 5 times a second. */
export function useRemaining(endsAt, clock) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!endsAt) return undefined;
    const id = setInterval(() => tick((n) => n + 1), 200);
    return () => clearInterval(id);
  }, [endsAt]);
  return endsAt ? Math.max(0, endsAt - (Date.now() + clock.current)) : 0;
}

export function useHashRoute() {
  const read = () => {
    const h = window.location.hash.replace(/^#\/?/, "");
    return h === "admin" || h === "leaderboard" ? h : "home";
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

export const go = (route) => { window.location.hash = route === "home" ? "#/" : `#/${route}`; window.scrollTo(0, 0); };
