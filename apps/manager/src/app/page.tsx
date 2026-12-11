"use client";

import { useCallback, useEffect, useState } from "react";

type Membership = { restaurantId: string; role: string; restaurant: { id: string; name: string; slug: string; status: string } };
type User = { id: string; name: string; email: string; restaurantMemberships: Membership[] };
type Arrival = {
  reservationId: string; customerName: string; locationName: string; scheduledAt: string; partySize: number;
  arrivalStatus: string; latestLocation: null | { distanceMeters: number; estimatedTravelMinutes: number; estimatedArrivalAt: string; accuracyMeters: number; recordedAt: string };
};
const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

async function request<T>(path: string, token?: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...init, credentials: "include",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init.headers },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message ?? `Request failed (${response.status})`);
  return payload as T;
}
function statusLabel(status: string) { return status.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (c) => c.toUpperCase()); }
function distanceLabel(meters: number) { return meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`; }

export default function ManagerHome() {
  const [token, setToken] = useState("");
  const [user, setUser] = useState<User | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [restaurantId, setRestaurantId] = useState("");
  const [arrivals, setArrivals] = useState<Arrival[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const loadArrivals = useCallback(async (accessToken: string, id: string) => {
    if (!id) return;
    const result = await request<{ arrivals: Arrival[] }>(`/reservations/manager/${id}/arrivals`, accessToken);
    setArrivals(result.arrivals); setLastUpdated(new Date());
  }, []);

  useEffect(() => {
    let active = true;
    request<{ accessToken: string }>("/auth/refresh", undefined, { method: "POST" })
      .then(async (session) => {
        const profile = await request<{ user: User }>("/auth/me", session.accessToken);
        if (!active) return;
        const eligible = profile.user.restaurantMemberships.filter((m) => ["OWNER", "MANAGER"].includes(m.role));
        if (!eligible.length) { setError("This account has no OWNER or MANAGER access to a restaurant."); return; }
        setToken(session.accessToken); setUser(profile.user);
        setRestaurantId(eligible[0].restaurantId);
      }).catch(() => undefined);
    return () => { active = false; };
  }, []);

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
    if (!token || !restaurantId) return;
    loadArrivals(token, restaurantId).catch((e) => setError(e instanceof Error ? e.message : "Unable to load arrivals."));
    const timer = window.setInterval(() => loadArrivals(token, restaurantId).catch((e) => setError(e instanceof Error ? e.message : "Unable to refresh arrivals.")), 12000);
    return () => window.clearInterval(timer);
  }, [token, restaurantId, loadArrivals]);

  async function login(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setLoading(true); setError("");
    try {
      const session = await request<{ accessToken: string; user: { id: string; name: string; email: string; memberships: Membership[] } }>("/auth/login", undefined, { method: "POST", body: JSON.stringify({ email, password }) });
      const eligible = session.user.memberships.filter((m) => ["OWNER", "MANAGER"].includes(m.role));
      if (!eligible.length) throw new Error("This account has no OWNER or MANAGER access to a restaurant.");
      setToken(session.accessToken); setUser({ ...session.user, restaurantMemberships: session.user.memberships }); setPassword("");
      setRestaurantId(eligible[0].restaurantId);
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to sign in."); }
    finally { setLoading(false); }
  }

  async function signOut() {
    await request("/auth/logout", token, { method: "POST", body: JSON.stringify({}) }).catch(() => undefined);
    setToken(""); setUser(null); setArrivals([]); setRestaurantId("");
  }

  const counts = {
    tracking: arrivals.filter((a) => a.arrivalStatus === "TRACKING").length,
    approaching: arrivals.filter((a) => a.arrivalStatus === "APPROACHING").length,
    nearby: arrivals.filter((a) => a.arrivalStatus === "NEARBY").length,
    arrived: arrivals.filter((a) => a.arrivalStatus === "ARRIVED").length,
  };

  return <main className="manager-shell">
    <header className="topbar"><a className="brand" href="#"><span className="brand-mark">D</span><span>DineSync<small>Restaurant operations</small></span></a><span className="topbar-note">MANAGER CONSOLE</span>{user && <button className="text-button" onClick={signOut}>Sign out</button>}</header>
    {!token || !user ? <section className="login-layout"><div className="hero-copy"><span className="eyebrow">THE KITCHEN, IN SYNC</span><h1>Know who's<br /><em>on the way.</em></h1><p>Monitor customer arrival progress, estimated travel time and reservation readiness from one live operations view.</p><div className="hero-points"><span>LIVE · Arrival status</span><span>SMART · Proximity insights</span><span>PRIVATE · No raw GPS coordinates</span></div></div><form className="login-card" onSubmit={login}><span className="eyebrow">MANAGER ACCESS</span><h2>Sign in to operations</h2><p>Use your restaurant owner or manager account.</p><label>Email address<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="manager@example.com" required autoComplete="email" /></label><label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Your password" required autoComplete="current-password" /></label><button className="primary-button" disabled={loading}>{loading ? "Signing in…" : "Sign in"}</button>{error && <p className="alert error">{error}</p>}<p className="muted-note">Only restaurant OWNER and MANAGER roles can access live arrival monitoring.</p></form></section> : <section className="dashboard">
      <div className="welcome-row"><div><span className="eyebrow">RESTAURANT OPERATIONS</span><h1>Arrival overview</h1><p>Monitor confirmed reservations sharing their journey to your restaurant.</p></div><div className="live-pill"><span /> LIVE MONITORING</div></div>
      {error && <p className="alert error">{error}</p>}
      <div className="toolbar"><label className="restaurant-select-label">RESTAURANT<select value={restaurantId} onChange={(e) => setRestaurantId(e.target.value)}>{user.restaurantMemberships.filter((m) => ["OWNER", "MANAGER"].includes(m.role)).map((m) => <option key={m.restaurantId} value={m.restaurantId}>{m.restaurant.name} · {m.role}</option>)}</select></label><div className="refresh-meta">{lastUpdated ? `Updated ${lastUpdated.toLocaleTimeString()}` : "Waiting for arrival data"}<button className="refresh-button" onClick={() => loadArrivals(token, restaurantId).catch((e) => setError(e.message))}>↻ Refresh</button></div></div>
      <div className="stats-grid"><article className="stat-card"><span>TRACKING</span><strong>{counts.tracking}</strong><small>Sharing location</small></article><article className="stat-card"><span>APPROACHING</span><strong>{counts.approaching}</strong><small>Within 5 km</small></article><article className="stat-card"><span>NEARBY</span><strong>{counts.nearby}</strong><small>Close to restaurant</small></article><article className="stat-card"><span>ARRIVED</span><strong>{counts.arrived}</strong><small>Arrival detected</small></article></div>
      <section className="panel arrivals-panel"><div className="panel-heading"><div><span className="eyebrow">CONFIRMED RESERVATIONS</span><h2>Customer arrivals</h2></div><span className="count-pill">{arrivals.length} active</span></div>
        {arrivals.length === 0 ? <div className="empty-state"><div className="empty-icon">⌖</div><h3>No active arrival tracking</h3><p>When customers enable GPS tracking for confirmed reservations, their arrival progress will appear here.</p></div> : <div className="table-wrap"><table><thead><tr><th>CUSTOMER</th><th>RESERVATION</th><th>STATUS</th><th>DISTANCE</th><th>EST. ARRIVAL</th><th>LAST UPDATE</th></tr></thead><tbody>{arrivals.map((arrival) => <tr key={arrival.reservationId}><td><strong>{arrival.customerName}</strong><small>{arrival.partySize} guests</small></td><td><strong>{arrival.locationName}</strong><small>{new Date(arrival.scheduledAt).toLocaleString()}</small></td><td><span className={`status-tag ${arrival.arrivalStatus.toLowerCase()}`}>{statusLabel(arrival.arrivalStatus)}</span></td><td>{arrival.latestLocation ? <strong>{distanceLabel(arrival.latestLocation.distanceMeters)}</strong> : "—"}</td><td>{arrival.latestLocation ? <><strong>{arrival.latestLocation.estimatedTravelMinutes} min</strong><small>{new Date(arrival.latestLocation.estimatedArrivalAt).toLocaleTimeString()}</small></> : "Awaiting GPS"}</td><td>{arrival.latestLocation ? <><strong>{new Date(arrival.latestLocation.recordedAt).toLocaleTimeString()}</strong><small>±{Math.round(arrival.latestLocation.accuracyMeters)} m accuracy</small></> : "No location yet"}</td></tr>)}</tbody></table></div>}
      </section><p className="privacy-footnote">This dashboard displays derived distance and ETA only. Customer latitude and longitude are never shown to restaurant staff.</p>
    </section>}
    <footer className="footer">© {2026} DineSync · Restaurant intelligence platform</footer>
  </main>;
}
