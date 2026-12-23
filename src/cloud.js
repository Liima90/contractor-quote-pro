// Cloud sync for ContractorQuote Pro
// - Login (email + password) with Supabase Auth
// - Quotes, prices and company info sync between devices (last change wins, per quote)
// - Works offline: everything is saved on the device first and uploaded when online
// - Job photos live in IndexedDB on the device (no 5 MB limit) and in a private storage bucket in the cloud
import { createClient } from "@supabase/supabase-js";
import { useEffect, useRef, useState, useCallback } from "react";

// Public project settings. Safe to ship in the app: row-level security only lets each account reach its own data.
import { SUPABASE_URL, SUPABASE_KEY, VAPID_PUBLIC } from "./config.js";
export { SUPABASE_URL, SUPABASE_KEY };
export const cloudEnabled = !!(SUPABASE_URL && SUPABASE_KEY);
const BUCKET = "quote-photos";

export const supabase = cloudEnabled
  ? createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: "cqp_auth", flowType: "implicit" },
    })
  : null;

// ---------- small storage helpers ----------
const ls = {
  get(k, fb) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fb; } catch (e) { return fb; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} },
};

// ---------- photo store (IndexedDB) ----------
let dbPromise = null;
function idb() {
  if (!dbPromise) {
    dbPromise = new Promise((res, rej) => {
      try {
        if (!window.indexedDB) return rej(new Error("no indexedDB"));
        const r = indexedDB.open("cqp", 1);
        r.onupgradeneeded = () => r.result.createObjectStore("photos");
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      } catch (e) { rej(e); }
    });
    dbPromise.catch(() => {});
  }
  return dbPromise;
}
function idbReq(mode, fn) {
  return idb().then(db => new Promise((res, rej) => {
    const tx = db.transaction("photos", mode); const st = tx.objectStore("photos");
    const out = fn(st);
    tx.oncomplete = () => res(out && "result" in out ? out.result : undefined);
    tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
  }));
}
const photoPut = (id, data) => idbReq("readwrite", st => { st.put(data, id); });
const photoDel = ids => idbReq("readwrite", st => { ids.forEach(id => st.delete(id)); });
const photoClear = () => idbReq("readwrite", st => { st.clear(); });
async function photoGetMany(ids) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction("photos", "readonly"); const st = tx.objectStore("photos"); const out = {};
    ids.forEach(id => { const r = st.get(id); r.onsuccess = () => { if (r.result) out[id] = r.result; }; });
    tx.oncomplete = () => res(out); tx.onerror = () => rej(tx.error);
  });
}

export const photoKey = ph => String(ph.id != null ? ph.id : (ph.path || "")).replace(/[^A-Za-z0-9_-]/g, "_");
const safe = s => String(s).replace(/[^A-Za-z0-9_-]/g, "_");

// ---------- quotes on this device ----------
let idbOk = true;
const storedPhotos = new Set(); // photo keys already saved in IndexedDB this session
export function loadQuotesLocal() { return ls.get("cqp_quotes", []); }
function persistQuotesLocal(quotes) {
  const slim = quotes.map(q => (q.photos && q.photos.length && idbOk)
    ? { ...q, photos: q.photos.map(ph => { const { data, ...rest } = ph; return { ...rest, id: ph.id != null ? ph.id : photoKey(ph) }; }) }
    : q);
  ls.set("cqp_quotes", slim);
  if (!idbOk) return;
  quotes.forEach(q => (q.photos || []).forEach(ph => {
    const k = photoKey(ph);
    if (ph.data && !storedPhotos.has(k)) {
      storedPhotos.add(k);
      photoPut(k, ph.data).catch(() => { storedPhotos.delete(k); idbOk = false; ls.set("cqp_quotes", quotes); });
    }
  }));
}

// ---------- sync bookkeeping (one object in memory, saved on every change) ----------
const FRESH = () => ({ owner: null, dirty: {}, deleted: {}, cursor: null, profileDirty: 0, profileTs: 0, paths: {} });
const S = Object.assign(FRESH(), ls.get("cqp_sync", {}));
const saveS = () => ls.set("cqp_sync", S);
const pendingCount = () => Object.keys(S.dirty).length + Object.keys(S.deleted).length + (S.profileDirty ? 1 : 0);

function dataUrlToBlob(d) {
  const [head, b64] = d.split(",");
  const mime = (head.match(/data:([^;]+)/) || [])[1] || "image/jpeg";
  const bin = atob(b64); const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}
const blobToDataUrl = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(b); });
const stripForCompare = q => JSON.stringify({ ...q, photos: (q.photos || []).map(ph => ({ id: photoKey(ph), name: ph.name || "" })) });

// ---------- auth actions ----------
const friendly = e => {
  const m = (e && e.message) || String(e || "");
  if (/invalid login credentials/i.test(m)) return "Wrong email or password.";
  if (/email not confirmed/i.test(m)) return "Please confirm your email first (check your inbox), then sign in.";
  if (/already registered|already been registered/i.test(m)) return "There's already an account with this email. Try signing in.";
  if (/password should be at least/i.test(m)) return "Password must be at least 6 characters.";
  if (/rate limit|too many/i.test(m)) return "Too many attempts. Please wait a few minutes and try again.";
  if (/failed to fetch|network|load failed/i.test(m)) return "No internet connection. Connect and try again.";
  return m || "Something went wrong. Please try again.";
};
export async function signIn(email, password) {
  const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
  return error ? friendly(error) : null;
}
export async function signUp(email, password) {
  const { data, error } = await supabase.auth.signUp({ email: email.trim(), password, options: { emailRedirectTo: window.location.origin } });
  if (error) return { error: friendly(error) };
  return { needsConfirm: !data.session };
}
export async function sendReset(email) {
  const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: window.location.origin });
  return error ? friendly(error) : null;
}
export async function setNewPassword(password) {
  const { error } = await supabase.auth.updateUser({ password });
  return error ? friendly(error) : null;
}

// ---------- the sync hook ----------
// app = { quotes, setQuotes, pricing, setPricing, company, setCompany, profileIsDefault(), mergePricing(p), emptyCompany }
export function useCloudSync(app) {
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(!cloudEnabled);
  const [recovery, setRecovery] = useState(false);
  const [status, setStatus] = useState({ state: "idle", last: ls.get("cqp_last_sync", null), pending: pendingCount(), error: null });

  const ref = useRef(app); ref.current = app;
  const userRef = useRef(null); userRef.current = user;
  const remoteObjs = useRef(new WeakSet());   // objects that came from the cloud (not local edits)
  const remoteGone = useRef(new Set());       // ids removed because the cloud said so
  const prevQuotes = useRef(app.quotes);
  const prevProfile = useRef({ p: app.pricing, c: app.company });
  const running = useRef(false); const again = useRef(false); const timer = useRef(null);
  const wanted = useRef(new Map()); // photo key -> cloud path still to download

  const refreshStatus = useCallback((patch) => setStatus(s => ({ ...s, pending: pendingCount(), ...(patch || {}) })), []);

  // Hydrate photos from IndexedDB on start
  useEffect(() => {
    const keys = []; app.quotes.forEach(q => (q.photos || []).forEach(ph => { if (!ph.data) keys.push(photoKey(ph)); }));
    if (!keys.length) return;
    photoGetMany(keys).then(found => {
      Object.keys(found).forEach(k => storedPhotos.add(k));
      if (Object.keys(found).length) applyPhotoData(found);
    }).catch(() => {});
    // eslint-disable-next-line
  }, []);

  function applyPhotoData(found) {
    ref.current.setQuotes(prev => prev.map(q => {
      if (!(q.photos || []).some(ph => !ph.data && found[photoKey(ph)])) return q;
      const nq = { ...q, photos: q.photos.map(ph => (!ph.data && found[photoKey(ph)]) ? { ...ph, data: found[photoKey(ph)] } : ph) };
      remoteObjs.current.add(nq); return nq;
    }));
  }

  // Save on this device + note what changed locally
  useEffect(() => {
    const quotes = app.quotes;
    persistQuotesLocal(quotes);
    const prev = prevQuotes.current; prevQuotes.current = quotes;
    if (prev === quotes) return;
    const prevMap = new Map(prev.map(q => [q.id, q]));
    const now = Date.now(); let changed = false;
    quotes.forEach(q => {
      if (prevMap.get(q.id) === q) return;
      if (remoteObjs.current.has(q)) return;
      S.dirty[q.id] = now; delete S.deleted[q.id]; changed = true;
    });
    const ids = new Set(quotes.map(q => q.id));
    const inUse = new Set(); quotes.forEach(q => (q.photos || []).forEach(ph => inUse.add(photoKey(ph))));
    prev.forEach(q => {
      if (ids.has(q.id)) return;
      const gone = (q.photos || []).map(photoKey).filter(k => !inUse.has(k)); if (gone.length) photoDel(gone).catch(() => {});
      if (remoteGone.current.has(q.id)) { remoteGone.current.delete(q.id); return; }
      S.deleted[q.id] = { ts: now, paths: (q.photos || []).filter(ph => !inUse.has(photoKey(ph))).map(ph => S.paths[photoKey(ph)]).filter(Boolean) };
      delete S.dirty[q.id]; changed = true;
    });
    if (changed) { saveS(); refreshStatus(); schedule(1500); }
    // eslint-disable-next-line
  }, [app.quotes]);

  useEffect(() => {
    try { localStorage.setItem("cqp_pricing", JSON.stringify(app.pricing)); localStorage.setItem("cqp_company", JSON.stringify(app.company)); } catch (e) {}
    const prev = prevProfile.current; prevProfile.current = { p: app.pricing, c: app.company };
    if (prev.p === app.pricing && prev.c === app.company) return;
    if (remoteObjs.current.has(app.pricing) && remoteObjs.current.has(app.company)) return;
    S.profileDirty = Date.now(); saveS(); refreshStatus(); schedule(1500);
    // eslint-disable-next-line
  }, [app.pricing, app.company]);

  // Auth state
  useEffect(() => {
    if (!cloudEnabled) return;
    let alive = true;
    supabase.auth.getSession().then(({ data }) => { if (!alive) return; setUser(data.session ? data.session.user : null); setAuthReady(true); });
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY") setRecovery(true);
      if (event === "SIGNED_OUT") { setUser(null); return; }
      if (session && session.user) setUser(u => (u && u.id === session.user.id ? u : session.user));
    });
    return () => { alive = false; sub.subscription.unsubscribe(); };
  }, []);

  // When someone signs in on this device
  useEffect(() => {
    if (!user) return;
    if (S.owner !== user.id) {
      if (S.owner) {
        // a different account used this device before: start clean
        resetLocalData();
      } else {
        // data made on this device before logging in: upload it to this account
        const now = Date.now();
        ref.current.quotes.forEach(q => { S.dirty[q.id] = now; });
        S.profileDirty = ref.current.profileIsDefault() ? 0 : -1; // -1 = "upload only if the cloud has no profile yet"
      }
      S.owner = user.id; S.cursor = null; S.profileTs = 0; saveS();
    }
    refreshStatus(); sync();
    // eslint-disable-next-line
  }, [user]);

  // Sync when the app comes back, the internet returns, and every minute while open
  useEffect(() => {
    if (!cloudEnabled) return;
    const onVis = () => { if (document.visibilityState === "visible") schedule(300); };
    const onOnline = () => schedule(300);
    const onOffline = () => refreshStatus({ state: "offline" });
    document.addEventListener("visibilitychange", onVis); window.addEventListener("online", onOnline); window.addEventListener("offline", onOffline);
    const iv = setInterval(() => { if (document.visibilityState === "visible") schedule(0); }, 60000);
    return () => { document.removeEventListener("visibilitychange", onVis); window.removeEventListener("online", onOnline); window.removeEventListener("offline", onOffline); clearInterval(iv); };
    // eslint-disable-next-line
  }, []);

  function schedule(ms) {
    if (!cloudEnabled || !userRef.current) return;
    clearTimeout(timer.current); timer.current = setTimeout(sync, ms);
  }

  async function sync() {
    const u = userRef.current; if (!cloudEnabled || !u) return;
    if (running.current) { again.current = true; return; }
    if (typeof navigator !== "undefined" && navigator.onLine === false) { refreshStatus({ state: "offline" }); return; }
    running.current = true; refreshStatus({ state: "syncing", error: null });
    try {
      await pullProfile(u); await pullQuotes(u); await pushQuotes(u); await pushDeletes(u); await pushProfile(u);
      const last = new Date().toISOString(); ls.set("cqp_last_sync", last);
      refreshStatus({ state: "synced", last, error: null });
      fetchMissingPhotos().catch(() => {});
    } catch (e) {
      const offline = /failed to fetch|network|load failed/i.test((e && e.message) || "");
      refreshStatus({ state: offline ? "offline" : "error", error: offline ? null : ((e && e.message) || String(e)) });
    } finally {
      running.current = false;
      if (again.current) { again.current = false; schedule(500); }
    }
  }

  async function pullProfile(u) {
    const { data, error } = await supabase.from("profiles").select("pricing,company,client_updated_at").eq("user_id", u.id).maybeSingle();
    if (error) throw error;
    if (!data) { if (S.profileDirty === -1) { S.profileDirty = Date.now(); saveS(); } return; }
    if (S.profileDirty === -1) { S.profileDirty = 0; saveS(); } // the cloud already has this account's prices: keep those
    const ts = Number(data.client_updated_at) || 0;
    if (ts > (S.profileTs || 0) && (!S.profileDirty || ts > S.profileDirty)) {
      const a = ref.current;
      const p = data.pricing ? a.mergePricing(data.pricing) : a.pricing;
      const c = data.company ? { ...a.emptyCompany, ...data.company } : a.company;
      remoteObjs.current.add(p); remoteObjs.current.add(c);
      prevProfile.current = { p, c };
      a.setPricing(p); a.setCompany(c);
      S.profileTs = ts; S.profileDirty = 0; saveS();
    }
  }

  async function pullQuotes(u) {
    const since = S.cursor ? new Date(Date.parse(S.cursor) - 60000).toISOString() : null; // overlap a minute, merging is idempotent
    let from = 0; const rows = [];
    for (;;) {
      let q = supabase.from("quotes").select("id,data,deleted,client_updated_at,updated_at").eq("user_id", u.id)
        .order("updated_at", { ascending: true }).order("id", { ascending: true }).range(from, from + 499);
      if (since) q = q.gt("updated_at", since);
      const { data, error } = await q; if (error) throw error;
      rows.push(...data); if (data.length < 500) break; from += 500;
    }
    if (!rows.length) return;
    let maxTs = S.cursor;
    const apply = [];
    rows.forEach(r => {
      if (!maxTs || r.updated_at > maxTs) maxTs = r.updated_at;
      const ts = Number(r.client_updated_at) || 0;
      if (S.dirty[r.id] && S.dirty[r.id] >= ts) return;           // our newer local edit wins
      if (S.deleted[r.id] && S.deleted[r.id].ts >= ts) return;     // our newer local delete wins
      delete S.dirty[r.id]; delete S.deleted[r.id];
      apply.push(r);
    });
    if (apply.length) {
      apply.forEach(r => { if (!r.deleted) (r.data.photos || []).forEach(ph => { if (ph.path) { S.paths[photoKey(ph)] = ph.path; if (!storedPhotos.has(photoKey(ph))) wanted.current.set(photoKey(ph), ph.path); } }); });
      ref.current.setQuotes(prev => {
        const map = new Map(prev.map(q => [q.id, q])); let added = false; let next = prev.slice();
        apply.forEach(r => {
          const local = map.get(r.id);
          if (r.deleted) { if (local) { remoteGone.current.add(r.id); next = next.filter(q => q.id !== r.id); } return; }
          const localPh = new Map(((local && local.photos) || []).map(ph => [photoKey(ph), ph]));
          const incoming = { ...r.data, id: r.id, photos: (r.data.photos || []).map(ph => { const lp = localPh.get(photoKey(ph)); return lp && lp.data ? { ...ph, data: lp.data } : { ...ph }; }) };
          if (local && stripForCompare(local) === stripForCompare(incoming)) return;
          remoteObjs.current.add(incoming);
          if (local) next = next.map(q => (q.id === r.id ? incoming : q)); else { next.push(incoming); added = true; }
        });
        if (added) next.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")) || String(b.id).localeCompare(String(a.id)));
        return next;
      });
    }
    S.cursor = maxTs; saveS();
  }

  async function pushQuotes(u) {
    const ids = Object.keys(S.dirty); if (!ids.length) return;
    const rows = []; const sent = {};
    for (const id of ids) {
      const q = ref.current.quotes.find(x => x.id === id);
      if (!q) { delete S.dirty[id]; continue; }
      let complete = true; const photos = [];
      for (const ph of (q.photos || [])) {
        const k = photoKey(ph); let path = S.paths[k];
        if (!path) {
          if (!ph.data) { complete = false; continue; }
          path = `${u.id}/${safe(q.id)}/${k}.jpg`;
          const blob = dataUrlToBlob(ph.data);
          const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { upsert: true, contentType: blob.type || "image/jpeg" });
          if (error) throw error;
          S.paths[k] = path; saveS();
        }
        photos.push({ id: k, name: ph.name || "", path });
      }
      const { photos: _drop, ...rest } = q;
      rows.push({ user_id: u.id, id, data: { ...rest, photos }, deleted: false, client_updated_at: S.dirty[id] });
      if (complete) sent[id] = S.dirty[id];
    }
    for (let i = 0; i < rows.length; i += 50) {
      const { error } = await supabase.from("quotes").upsert(rows.slice(i, i + 50), { onConflict: "user_id,id" });
      if (error) throw error;
    }
    Object.keys(sent).forEach(id => { if (S.dirty[id] === sent[id]) delete S.dirty[id]; });
    saveS(); refreshStatus();
  }

  async function pushDeletes(u) {
    const ids = Object.keys(S.deleted); if (!ids.length) return;
    const rows = ids.map(id => ({ user_id: u.id, id, data: {}, deleted: true, client_updated_at: S.deleted[id].ts }));
    const { error } = await supabase.from("quotes").upsert(rows, { onConflict: "user_id,id" });
    if (error) throw error;
    const paths = ids.flatMap(id => S.deleted[id].paths || []);
    if (paths.length) await supabase.storage.from(BUCKET).remove(paths).catch(() => {});
    const snap = ids.map(id => [id, S.deleted[id].ts]);
    snap.forEach(([id, ts]) => { if (S.deleted[id] && S.deleted[id].ts === ts) delete S.deleted[id]; });
    saveS(); refreshStatus();
  }

  async function pushProfile(u) {
    if (!S.profileDirty || S.profileDirty < 0) return;
    const ts = S.profileDirty; const a = ref.current;
    const { error } = await supabase.from("profiles").upsert({ user_id: u.id, pricing: a.pricing, company: a.company, client_updated_at: ts }, { onConflict: "user_id" });
    if (error) throw error;
    S.profileTs = ts; if (S.profileDirty === ts) S.profileDirty = 0; saveS(); refreshStatus();
  }

  async function fetchMissingPhotos() {
    const needMap = new Map(wanted.current);
    ref.current.quotes.forEach(q => (q.photos || []).forEach(ph => { if (!ph.data && ph.path) needMap.set(photoKey(ph), ph.path); }));
    const need = [...needMap.entries()];
    if (!need.length) return;
    let have = {}; try { have = await photoGetMany(need.map(n => n[0])); } catch (e) {}
    const found = { ...have };
    for (const [k, path] of need) {
      if (found[k]) continue;
      const { data, error } = await supabase.storage.from(BUCKET).download(path);
      if (error || !data) continue;
      const url = await blobToDataUrl(data); found[k] = url; storedPhotos.add(k); photoPut(k, url).catch(() => {});
    }
    Object.keys(found).forEach(k => wanted.current.delete(k));
    if (Object.keys(found).length) applyPhotoData(found);
  }

  function resetLocalData() {
    const a = ref.current; const fresh = FRESH();
    Object.keys(S).forEach(k => delete S[k]); Object.assign(S, fresh); saveS();
    ls.del("cqp_last_sync"); ls.del("cqp_appts"); try { Object.keys(localStorage).filter(k => k.startsWith("cqp_draft:")).forEach(k => localStorage.removeItem(k)); } catch (e) {} storedPhotos.clear(); photoClear().catch(() => {});
    const p = a.mergePricing({}); const c = { ...a.emptyCompany };
    remoteObjs.current.add(p); remoteObjs.current.add(c); prevProfile.current = { p, c }; prevQuotes.current = [];
    a.setQuotes([]); a.setPricing(p); a.setCompany(c);
  }

  const signOut = useCallback(async () => {
    try { await Promise.race([disablePush(), new Promise(r => setTimeout(r, 2500))]); } catch (e) {} // this device stops getting this account's notifications
    try { await supabase.auth.signOut({ scope: "local" }); } catch (e) {}
    resetLocalData(); setUser(null); setStatus({ state: "idle", last: null, pending: 0, error: null });
    // eslint-disable-next-line
  }, []);

  return { enabled: cloudEnabled, user, authReady, recovery, endRecovery: () => setRecovery(false), status, syncNow: () => schedule(0), signOut };
}


// ---------- online booking: appointments + booking page settings ----------
const slimAppt = a => ({ ...a, photos: [], photoCount: Array.isArray(a.photos) ? a.photos.length : 0 });
export function useAppointments(user) {
  const [list, setList] = useState(() => ls.get("cqp_appts", []));
  const [state, setState] = useState({ loading: false, error: null, loadedAt: null });
  const userRef = useRef(user); userRef.current = user;
  const refresh = useCallback(async () => {
    const u = userRef.current; if (!cloudEnabled || !u) return;
    setState(s => ({ ...s, loading: true }));
    const since = new Date(Date.now() - 60 * 86400000).toISOString();
    const { data, error } = await supabase.from("appointments").select("*").eq("user_id", u.id).gte("start_at", since).order("start_at", { ascending: true });
    if (error) { setState(s => ({ ...s, loading: false, error: /fetch|network|load failed/i.test(error.message || "") ? "offline" : error.message })); return; }
    setList(data); ls.set("cqp_appts", data.map(slimAppt));
    setState({ loading: false, error: null, loadedAt: Date.now() });
  }, []);
  useEffect(() => {
    if (!user) { setList([]); return; }
    refresh();
    const onVis = () => { if (document.visibilityState === "visible") refresh(); };
    document.addEventListener("visibilitychange", onVis); window.addEventListener("online", refresh);
    const iv = setInterval(() => { if (document.visibilityState === "visible") refresh(); }, 60000);
    return () => { document.removeEventListener("visibilitychange", onVis); window.removeEventListener("online", refresh); clearInterval(iv); };
  }, [user, refresh]);
  const update = useCallback(async (id, patch) => {
    setList(l => l.map(a => (a.id === id ? { ...a, ...patch } : a)));
    const { error } = await supabase.from("appointments").update(patch).eq("id", id);
    if (error) { refresh(); return friendly(error); }
    setList(l => { ls.set("cqp_appts", l.map(slimAppt)); return l; });
    return null;
  }, [refresh]);
  const markSeen = useCallback(async () => {
    const u = userRef.current; if (!cloudEnabled || !u) return;
    setList(l => l.some(a => !a.seen) ? l.map(a => ({ ...a, seen: true })) : l);
    await supabase.from("appointments").update({ seen: true }).eq("user_id", u.id).eq("seen", false);
  }, []);
  const unseen = list.filter(a => !a.seen && a.status !== "cancelled" && Date.parse(a.start_at) > Date.now() - 86400000).length;
  return { list, ...state, refresh, update, markSeen, unseen };
}

export async function loadBookingProfile(userId) {
  const { data, error } = await supabase.from("booking_profiles").select("*").eq("user_id", userId).maybeSingle();
  if (error) return { error: friendly(error) };
  return { profile: data };
}
export async function saveBookingProfile(userId, profile) {
  const row = { ...profile, user_id: userId }; delete row.updated_at; delete row.calendar_token;
  const { data, error } = await supabase.from("booking_profiles").upsert(row, { onConflict: "user_id" }).select("*").single();
  if (error) {
    if (/duplicate key|unique/i.test(error.message || "")) return { error: "That link is already taken. Try another one." };
    if (/check constraint.*slug|booking_profiles_slug_check/i.test(error.message || "")) return { error: "Use 3–40 lowercase letters, numbers or dashes for the link." };
    return { error: friendly(error) };
  }
  return { profile: data };
}


// ---------- phone notifications (web push) ----------
const b64ToU8 = str => { const pad = "=".repeat((4 - (str.length % 4)) % 4); const bin = atob((str + pad).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(bin, c => c.charCodeAt(0)); };
const sameKey = (buf, str) => { try { const a = new Uint8Array(buf), b = b64ToU8(str); return a.length === b.length && a.every((x, i) => x === b[i]); } catch (e) { return false; } };
export function pushInfo() {
  const ua = navigator.userAgent || "";
  const ios = /iP(hone|ad|od)/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  return { supported, ios, standalone, permission: supported ? Notification.permission : "unsupported" };
}
const swReady = () => Promise.race([navigator.serviceWorker.ready, new Promise((_, rej) => setTimeout(() => rej(new Error("The app is still loading. Try again in a moment.")), 8000))]);
const deviceName = () => { const u = navigator.userAgent || ""; return /iPhone/.test(u) ? "iPhone" : /iPad/.test(u) ? "iPad" : /Android/.test(u) ? "Android" : /Windows/.test(u) ? "Windows PC" : /Mac/.test(u) ? (navigator.maxTouchPoints > 1 ? "iPad" : "Mac") : "Browser"; };
async function saveSub(sub) {
  const { data } = await supabase.auth.getSession(); const u = data && data.session && data.session.user; if (!u) return "Sign in first.";
  const j = sub.toJSON();
  const { error } = await supabase.from("push_subscriptions").upsert({ user_id: u.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, device: deviceName() }, { onConflict: "user_id,endpoint" });
  return error ? friendly(error) : null;
}
export async function pushIsOn() {
  try { const i = pushInfo(); if (!i.supported || i.permission !== "granted") return false; const reg = await swReady(); return !!(await reg.pushManager.getSubscription()); } catch (e) { return false; }
}
// Must be called straight from a tap: iPhone only shows the permission prompt for a user action.
export async function enablePush() {
  const i = pushInfo();
  if (!i.supported) return { error: i.ios && !i.standalone ? "ios_browser" : "unsupported" };
  let perm = Notification.permission;
  if (perm === "default") { try { perm = await Notification.requestPermission(); } catch (e) { perm = "denied"; } }
  if (perm !== "granted") return { error: "denied" };
  try {
    const reg = await swReady();
    let sub = await reg.pushManager.getSubscription();
    if (sub && sub.options && sub.options.applicationServerKey && !sameKey(sub.options.applicationServerKey, VAPID_PUBLIC)) { await sub.unsubscribe(); sub = null; }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(VAPID_PUBLIC) });
    const err = await saveSub(sub);
    return err ? { error: err } : { ok: true };
  } catch (e) { return { error: (e && e.message) || "Couldn't turn on notifications." }; }
}
// On app open: keep this device registered (the address Apple/Google give a device can change).
export async function refreshPush() {
  try { if (!(await pushIsOn())) return; const reg = await swReady(); const sub = await reg.pushManager.getSubscription(); if (sub) await saveSub(sub); } catch (e) {}
}
export async function disablePush() {
  try {
    const i = pushInfo(); if (!i.supported) return;
    const reg = await swReady(); const sub = await reg.pushManager.getSubscription(); if (!sub) return;
    const { data } = await supabase.auth.getSession(); const u = data && data.session && data.session.user;
    if (u) await supabase.from("push_subscriptions").delete().eq("user_id", u.id).eq("endpoint", sub.endpoint);
    await sub.unsubscribe();
  } catch (e) {}
}
export async function sendTestPush() {
  const { data, error } = await supabase.rpc("send_test_push");
  return error ? { error: friendly(error) } : { count: data };
}
