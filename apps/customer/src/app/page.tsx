"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type User = { id: string; name: string; email: string };
type Location = { id: string; name: string; address: string; city: string; restaurant: { id: string; name: string } };
type Reservation = {
  id: string; scheduledAt: string; partySize: number; status: string; arrivalStatus: string;
  restaurantLocation: Location;
  locationUpdates: Array<{ distanceMeters: number; estimatedTravelMinutes: number; estimatedArrivalAt: string; recordedAt: string }>;
};
type Arrival = { success: boolean; arrivalStatus: string; tracking: boolean; latestLocation: null | { distanceMeters: number; estimatedTravelMinutes: number; estimatedArrivalAt: string; accuracyMeters: number; recordedAt: string } };

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

async function request<T>(path: string, token?: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message ?? `Request failed (${response.status})`);
  return payload as T;
}

function prettyDistance(meters: number) {
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`;
}
function prettyStatus(status: string) {
  return status.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export default function CustomerHome() {
  const [token, setToken] = useState("");
  const [user, setUser] = useState<User | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [arrival, setArrival] = useState<Arrival | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [lastSent, setLastSent] = useState<string | null>(null);
  const [watching, setWatching] = useState(false);
  const watchId = useRef<number | null>(null);
  const sending = useRef(false);
  const lastLocationPostAt = useRef(0);
  const selected = reservations.find((reservation) => reservation.id === selectedId) ?? null;

  const stopBrowserWatch = useCallback(() => {
    if (watchId.current !== null && typeof navigator !== "undefined" && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchId.current);
      watchId.current = null;
    }
    setWatching(false);
  }, []);

  const loadReservations = useCallback(async (accessToken: string) => {
    const result = await request<{ reservations: Reservation[] }>("/reservations", accessToken);
    setReservations(result.reservations);
    setSelectedId((current) => current || result.reservations.find((r) => r.status === "CONFIRMED")?.id || result.reservations[0]?.id || "");
  }, []);

  const loadArrival = useCallback(async (reservationId: string, accessToken: string) => {
    const result = await request<Arrival>(`/reservations/${reservationId}/arrival`, accessToken);
    setArrival(result);
    if (result.arrivalStatus === "ARRIVED") stopBrowserWatch();
  }, [stopBrowserWatch]);

  useEffect(() => {
    let active = true;
    request<{ success: boolean; accessToken: string }>("/auth/refresh", undefined, { method: "POST" })
      .then(async (result) => {
        if (!active) return;
        setToken(result.accessToken);
        const profile = await request<{ user: User }>("/auth/me", result.accessToken).catch(() => null);
        if (profile) setUser(profile.user);
        await loadReservations(result.accessToken);
      })
      .catch(() => undefined);
    return () => { active = false; stopBrowserWatch(); };
  }, [loadReservations, stopBrowserWatch]);

  useEffect(() => {
    if (!token) return;
    const timer = window.setInterval(() => {
      request<{ accessToken: string }>("/auth/refresh", undefined, { method: "POST" })
        .then((session) => setToken(session.accessToken))
        .catch(() => setError("Your session expired. Please sign in again."));
    }, 10 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [token]);

  useEffect(() => {
    if (!token || !selectedId) return;
    loadArrival(selectedId, token).catch(() => undefined);
    const timer = window.setInterval(() => loadArrival(selectedId, token).catch(() => undefined), 12000);
    return () => window.clearInterval(timer);
  }, [token, selectedId, loadArrival]);

  async function login(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const result = await request<{ accessToken: string; user: User }>("/auth/login", undefined, { method: "POST", body: JSON.stringify({ email, password }) });
      setToken(result.accessToken); setUser(result.user); setPassword("");
      await loadReservations(result.accessToken);
      setMessage("Signed in. Your reservations are ready.");
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to sign in."); }
    finally { setBusy(false); }
  }

  async function startTracking() {
    if (!selected || !token) return;
    if (!consent) { setError("Please provide explicit consent before sharing your location."); return; }
    if (!navigator.geolocation) { setError("This browser does not support location services."); return; }
    if (!window.isSecureContext) { setError("GPS requires HTTPS or localhost. Open the customer app using a secure connection."); return; }
    setBusy(true); setError(""); setMessage("");
    try {
      const started = await request<{ arrivalStatus: string }>(`/reservations/${selected.id}/tracking/start`, token, { method: "POST", body: JSON.stringify({ consent: true }) });
      setArrival((current) => ({ success: true, tracking: true, arrivalStatus: started.arrivalStatus, latestLocation: current?.latestLocation ?? null }));
      setMessage("Location tracking enabled. Your location is shared only for this reservation.");
      lastLocationPostAt.current = 0;
      watchId.current = navigator.geolocation.watchPosition(async (position) => {
        const now = Date.now();
        if (sending.current || now - lastLocationPostAt.current < 10000) return;
        sending.current = true;
        lastLocationPostAt.current = now;
        try {
          const result = await request<{ location: { distanceMeters: number; estimatedTravelMinutes: number; estimatedArrivalAt: string; recordedAt: string }; arrivalStatus: string }>(`/reservations/${selected.id}/location`, token, {
            method: "POST",
            body: JSON.stringify({
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
              accuracyMeters: position.coords.accuracy,
              ...(position.coords.speed !== null ? { speedMetersPerSecond: position.coords.speed } : {}),
              ...(position.coords.heading !== null ? { headingDegrees: position.coords.heading } : {}),
              recordedAt: new Date(position.timestamp).toISOString(),
            }),
          });
          setArrival({ success: true, tracking: true, arrivalStatus: result.arrivalStatus, latestLocation: { ...result.location, accuracyMeters: position.coords.accuracy } });
          setLastSent(new Date().toLocaleTimeString());
          if (result.arrivalStatus === "ARRIVED") stopBrowserWatch();
        } catch (e) { setError(e instanceof Error ? e.message : "Unable to send location update."); }
        finally { sending.current = false; }
      }, (geoError) => {
        setWatching(false);
        const messages: Record<number, string> = { 1: "Location permission was denied. Enable it in your browser settings to track arrival.", 2: "Your current location is unavailable. Try moving to an open area.", 3: "Location request timed out. Tracking will retry on the next update." };
        setError(messages[geoError.code] ?? geoError.message);
      }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
      setWatching(true);
      await loadArrival(selected.id, token);
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to start tracking."); }
    finally { setBusy(false); }
  }

  async function selectReservation(reservationId: string) {
    if (reservationId === selectedId) return;
    if (serverTracking && selectedId && token) {
      stopBrowserWatch();
      await request(`/reservations/${selectedId}/tracking/stop`, token, { method: "POST", body: JSON.stringify({}) }).catch(() => undefined);
    }
    setSelectedId(reservationId);
    setArrival(null);
    setConsent(false);
    setError("");
  }

  async function stopTracking() {
    if (!selected || !token) return;
    setBusy(true); setError("");
    try {
      stopBrowserWatch();
      await request(`/reservations/${selected.id}/tracking/stop`, token, { method: "POST", body: JSON.stringify({}) });
      setWatching(false);
      setArrival({ success: true, tracking: false, arrivalStatus: "NOT_STARTED", latestLocation: arrival?.latestLocation ?? null });
      setConsent(false); setMessage("Location tracking stopped.");
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to stop tracking."); }
    finally { setBusy(false); }
  }

  async function signOut() {
    stopBrowserWatch();
    await request("/auth/logout", token, { method: "POST", body: JSON.stringify({}) }).catch(() => undefined);
    setToken(""); setUser(null); setReservations([]); setArrival(null); setSelectedId("");
  }

  const serverTracking = arrival ? arrival.tracking && arrival.arrivalStatus !== "ARRIVED" : (selected ? selected.arrivalStatus !== "NOT_STARTED" && selected.arrivalStatus !== "ARRIVED" : false);
  const active = serverTracking && watching;
  const latest = arrival?.latestLocation;

  return (
    <main className="customer-shell">
      <header className="topbar"><a className="brand" href="#"><span className="brand-mark">D</span><span>DineSync<small>Arrive. Dine. Enjoy.</small></span></a><span className="topbar-note">CUSTOMER EXPERIENCE</span>{user && <button className="text-button" onClick={signOut}>Sign out</button>}</header>
      {!token ? (
        <section className="login-layout"><div className="hero-copy"><span className="eyebrow">YOUR TABLE, IN SYNC</span><h1>Good food.<br /><em>Perfect timing.</em></h1><p>Track your journey to the restaurant and help the team prepare for your arrival — only when you choose to share your location.</p><div className="hero-points"><span>01 · Reserve your table</span><span>02 · Enable arrival tracking</span><span>03 · Enjoy less waiting</span></div></div><form className="login-card" onSubmit={login}><span className="eyebrow">WELCOME BACK</span><h2>Sign in to DineSync</h2><p>Access your reservations and arrival tracking.</p><label>Email address<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" required autoComplete="email" /></label><label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Your password" required autoComplete="current-password" /></label><button className="primary-button" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>{error && <p className="alert error">{error}</p>}<p className="muted-note">Your session is secured with a short-lived access token and an HTTP-only refresh cookie.</p></form></section>
      ) : (
        <section className="dashboard"><div className="welcome-row"><div><span className="eyebrow">YOUR DINESYNC SPACE</span><h1>Welcome, {user?.name ?? "there"}.</h1><p>Manage your reservation and keep your arrival in sync.</p></div><div className="live-pill"><span /> CUSTOMER PORTAL</div></div>
          {error && <p className="alert error">{error}</p>}{message && <p className="alert success">{message}</p>}
          <div className="customer-grid"><section className="panel reservation-panel"><div className="panel-heading"><div><span className="eyebrow">YOUR BOOKINGS</span><h2>Reservations</h2></div><span className="count-pill">{reservations.length} total</span></div>
            {reservations.length === 0 ? <div className="empty-state"><div className="empty-icon">▤</div><h3>No reservations yet</h3><p>Your confirmed restaurant reservations will appear here.</p></div> : <div className="reservation-list">{reservations.map((reservation) => <button key={reservation.id} className={`reservation-item ${selectedId === reservation.id ? "selected" : ""}`} onClick={() => void selectReservation(reservation.id)}><span className="restaurant-avatar">{reservation.restaurantLocation.restaurant.name.slice(0, 1)}</span><span className="reservation-copy"><strong>{reservation.restaurantLocation.restaurant.name}</strong><small>{reservation.restaurantLocation.name} · {reservation.restaurantLocation.city}</small><small>{new Date(reservation.scheduledAt).toLocaleString()} · {reservation.partySize} guests</small></span><span className={`status-tag ${reservation.status.toLowerCase()}`}>{prettyStatus(reservation.status)}</span></button>)}</div>}
          </section>
          <section className="panel tracking-panel"><div className="panel-heading"><div><span className="eyebrow">GPS PROXIMITY</span><h2>Arrival tracking</h2></div><span className={`tracking-indicator ${active ? "on" : ""}`}><i />{active ? "Tracking" : serverTracking ? "Session active" : "Inactive"}</span></div>
            {!selected ? <div className="empty-state"><h3>Select a reservation</h3><p>Choose a booking to view arrival information.</p></div> : <><div className="selected-restaurant"><div><strong>{selected.restaurantLocation.restaurant.name}</strong><span>{selected.restaurantLocation.address}, {selected.restaurantLocation.city}</span></div><span className="booking-status">{prettyStatus(selected.status)}</span></div><div className="arrival-metrics"><div><span>DISTANCE TO RESTAURANT</span><strong>{latest ? prettyDistance(latest.distanceMeters) : "—"}</strong></div><div><span>ESTIMATED TRAVEL TIME</span><strong>{latest ? `${latest.estimatedTravelMinutes} min` : "—"}</strong></div><div><span>ARRIVAL STATUS</span><strong className="metric-status">{prettyStatus(arrival?.arrivalStatus ?? selected.arrivalStatus)}</strong></div></div>{latest && <p className="location-meta">GPS accuracy ±{Math.round(latest.accuracyMeters)} m · Updated {new Date(latest.recordedAt).toLocaleTimeString()}</p>}
              {selected.status !== "CONFIRMED" ? <p className="alert warning">Tracking is available only for confirmed reservations.</p> : arrival?.arrivalStatus === "ARRIVED" ? <p className="alert success">You have arrived. Location updates have stopped.</p> : !watching ? <div className="consent-box"><label className="consent-line"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /><span>I consent to sharing my device location with this restaurant for this reservation while tracking is active.</span></label><p>Your location is used to calculate distance and an estimated arrival time. You can stop sharing at any time. GPS proximity does not automatically trigger food preparation.</p><button className="primary-button" onClick={startTracking} disabled={busy || !consent}>{busy ? "Enabling…" : serverTracking ? "Resume location sharing" : "Enable arrival tracking"}</button>{serverTracking && <button className="stop-session-button" onClick={stopTracking} disabled={busy}>Stop existing tracking session</button>}</div> : <div className="tracking-active"><div className="pulse-ring"><span>⌖</span></div><div><strong>Your journey is being tracked</strong><p>Keep this page open for continuous updates. Last location sent: {lastSent ?? (latest ? new Date(latest.recordedAt).toLocaleTimeString() : "Waiting for GPS…")}</p></div><button className="danger-button" onClick={stopTracking} disabled={busy}>Stop sharing</button></div>}
            </>}
          </section></div>
          <p className="privacy-footnote">Location is collected only after explicit consent. Tracking ends when you stop it or when the reservation reaches ARRIVED.</p>
        </section>
      )}
      <footer className="footer">© {2026} DineSync · Intelligent restaurant experiences</footer>
    </main>
  );
}
