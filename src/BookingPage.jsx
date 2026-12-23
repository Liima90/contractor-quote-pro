// Public booking page: customers open it by scanning the QR code on the business card.
// URL: /book/<slug>. Lives outside the contractor app (no login) and loads on its own.
// /book/demo shows sample data and saves nothing.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "@fontsource/barlow/400.css";
import "@fontsource/barlow/500.css";
import "@fontsource/barlow/600.css";
import "@fontsource/barlow-condensed/600.css";
import "@fontsource/barlow-condensed/700.css";
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";

const SERVICES = [
  { id: "sanding", name: "Sand & refinish", desc: "Bring worn or scratched hardwood back to new" },
  { id: "installing", name: "Install new hardwood", desc: "Solid or engineered, including old floor removal" },
  { id: "combo", name: "Install & sand", desc: "Unfinished hardwood installed, then sanded and finished on site" },
  { id: "painting", name: "Painting", desc: "Walls, ceilings, trim and doors" },
  { id: "other", name: "Not sure yet", desc: "Tell me about the job and I'll take a look" },
];
const DEMO = {
  business_name: "Lima Prime Services", phone: "(704) 555-0182", area: "Charlotte, Matthews & nearby", owner_name: "Luiz Lima",
  about: "11 years sanding, refinishing and installing hardwood. I come out myself, measure every room and give you a written quote.",
  state: "NC", services: ["sanding", "installing", "combo", "other"], visit_minutes: 45, slot_minutes: 60,
  hours: { "1": ["16:30", "19:30"], "2": ["16:30", "19:30"], "3": ["16:30", "19:30"], "4": ["16:30", "19:30"], "5": ["16:30", "19:30"], "6": ["08:00", "12:00"] },
  blocked_dates: [], notice_hours: 12, days_ahead: 30, timezone: "America/New_York", taken: [],
};

// ---------- talking to the cloud (two public functions only) ----------
async function rpc(fn, args) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" }, body: JSON.stringify(args) });
  const text = await r.text(); let data = null; try { data = text ? JSON.parse(text) : null; } catch (e) {}
  if (!r.ok) { const code = (data && (data.message || data.error)) || `http_${r.status}`; const err = new Error(code); err.code = code; throw err; }
  return data;
}

// ---------- open times, worked out in the contractor's own time zone ----------
const pad = n => String(n).padStart(2, "0");
function tzParts(date, tz) {
  const o = {}; new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(date).forEach(p => { o[p.type] = p.value; });
  return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, s: +o.second };
}
const tzOffset = (ms, tz) => { const p = tzParts(new Date(ms), tz); return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000; };
function zonedToUtc(y, m, d, h, mi, tz) {
  const guess = Date.UTC(y, m - 1, d, h, mi); const off = tzOffset(guess, tz); let t = guess - off;
  const off2 = tzOffset(t, tz); if (off2 !== off) t = guess - off2; return new Date(t);
}
function buildDays(c) {
  const tz = c.timezone || "America/New_York"; const now = Date.now(); const minAt = now + (c.notice_hours || 0) * 3600000;
  const taken = new Set((c.taken || []).map(t => Date.parse(t))); const blocked = new Set(c.blocked_dates || []);
  const today = tzParts(new Date(now), tz); const toMin = s => { const [h, mi] = String(s).split(":").map(Number); return h * 60 + mi; };
  const out = [];
  for (let i = 0; i <= (c.days_ahead || 30); i++) {
    const base = new Date(Date.UTC(today.y, today.m - 1, today.d + i));
    const y = base.getUTCFullYear(), m = base.getUTCMonth() + 1, d = base.getUTCDate();
    const key = `${y}-${pad(m)}-${pad(d)}`; if (blocked.has(key)) continue;
    const win = c.hours && c.hours[String(base.getUTCDay())]; if (!win || win.length !== 2) continue;
    const ws = toMin(win[0]), we = toMin(win[1]); const times = [];
    for (let t = ws; t + c.visit_minutes <= we; t += c.slot_minutes) {
      const at = zonedToUtc(y, m, d, Math.floor(t / 60), t % 60, tz);
      if (at.getTime() < minAt) continue;
      times.push({ t: `${pad(Math.floor(t / 60))}:${pad(t % 60)}`, at, taken: taken.has(at.getTime()) });
    }
    if (times.length) out.push({ date: new Date(y, m - 1, d), key, times });
  }
  return out;
}
function compressPhoto(file) {
  return new Promise(res => {
    const r = new FileReader();
    r.onload = () => { const img = new Image(); img.onload = () => {
      const s = Math.min(1, 1000 / Math.max(img.width, img.height)); const c = document.createElement("canvas");
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s); c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      res(c.toDataURL("image/jpeg", 0.6));
    }; img.onerror = () => res(null); img.src = r.result; };
    r.onerror = () => res(null); r.readAsDataURL(file);
  });
}

// ---------- helpers ----------
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmtTime = t => { const [h, m] = t.split(":").map(Number); const ap = h >= 12 ? "PM" : "AM"; return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${ap}`; };
const fmtDay = d => `${DOW[d.getDay()]}, ${MON[d.getMonth()]} ${d.getDate()}`;
const fmtUsPhone = p => { const d = String(p || "").replace(/\D/g, ""); const n = d.length === 11 && d[0] === "1" ? d.slice(1) : d; return n.length === 10 ? `(${n.slice(0, 3)}) ${n.slice(3, 6)}-${n.slice(6)}` : String(p || "").trim(); };
const telHref = p => "tel:" + String(p).replace(/[^0-9+]/g, "");
const smsHref = p => "sms:" + String(p).replace(/[^0-9+]/g, "");
function icsFor(profile, slot, address) {
  const s = slot.at; const e = new Date(s.getTime() + profile.visitMinutes * 60000);
  const z = d => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const esc = t => String(t).replace(/\\/g, "\\\\").replace(/[,;]/g, m => "\\" + m).replace(/\n/g, "\\n");
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//ContractorQuote Pro//Booking//EN", "BEGIN:VEVENT", `UID:${s.getTime()}-${Math.random().toString(36).slice(2)}@cqpro`, `DTSTAMP:${z(new Date())}`,
    `DTSTART:${z(s)}`, `DTEND:${z(e)}`, `SUMMARY:${esc(`Free estimate - ${profile.name}`)}`, `LOCATION:${esc(address)}`,
    `DESCRIPTION:${esc(`${profile.name} will come measure and give you a written quote. Questions? ${profile.phone}`)}`, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  return URL.createObjectURL(new Blob([ics], { type: "text/calendar" }));
}

// ---------- the wood strip (the page's signature) ----------
const WOODS = ["#C99561", "#B9814B", "#D4A46E", "#A9733F", "#DAB07B", "#BF8A55", "#B07A45", "#CB9B66"];
function Planks({ rows = 5, seed = 3, height = 104 }) {
  const planks = useMemo(() => {
    let x = seed; const rnd = () => { x = (x * 9301 + 49297) % 233280; return x / 233280; };
    const out = []; const h = height / rows;
    for (let r = 0; r < rows; r++) {
      let left = -Math.round(rnd() * 200);
      while (left < 2000) { const w = Math.round(h * (6 + rnd() * 14)); out.push({ top: r * h, h, left, w, c: WOODS[Math.floor(rnd() * WOODS.length)], g: Math.floor(rnd() * 3), k: rnd() }); left += w; }
    }
    return out;
  }, [rows, seed, height]);
  return (
    <div className="bk-planks" style={{ height }} aria-hidden="true">
      {planks.map((p, i) => (
        <span key={i} className={"bk-plank g" + p.g} style={{ top: p.top, height: p.h, left: p.left, width: p.w, backgroundColor: p.c, backgroundPosition: `${Math.round(p.k * 300)}px ${Math.round(p.k * 7)}px` }} />
      ))}
    </div>
  );
}

// ---------- month calendar ----------
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function MonthCalendar({ days, selected, onPick }) {
  const byDay = useMemo(() => { const m = new Map(); days.forEach((d, i) => m.set(d.date.toDateString(), { i, free: d.times.some(x => !x.taken) })); return m; }, [days]);
  const firstOpen = days.find(d => d.times.some(x => !x.taken));
  const start = firstOpen ? firstOpen.date : new Date();
  const lastDay = days.length ? days[days.length - 1].date : start;
  const [view, setView] = useState(() => new Date(start.getFullYear(), start.getMonth(), 1));
  const minView = new Date(start.getFullYear(), start.getMonth(), 1);
  const maxView = new Date(lastDay.getFullYear(), lastDay.getMonth(), 1);
  const canPrev = view > minView, canNext = view < maxView;
  const move = n => setView(v => new Date(v.getFullYear(), v.getMonth() + n, 1));
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const lead = view.getDay();
  const count = new Date(view.getFullYear(), view.getMonth() + 1, 0).getDate();
  const cells = [];
  for (let k = 0; k < lead; k++) cells.push(<span key={"b" + k} />);
  for (let dnum = 1; dnum <= count; dnum++) {
    const date = new Date(view.getFullYear(), view.getMonth(), dnum);
    const info = byDay.get(date.toDateString());
    const open = info && info.free;
    const on = info && info.i === selected;
    cells.push(
      <button key={dnum} type="button" disabled={!open} aria-pressed={on} aria-label={`${fmtDay(date)}${open ? "" : ", not available"}`}
        className={"bk-cd" + (open ? " open" : "") + (on ? " on" : "") + (date.getTime() === today.getTime() ? " today" : "")}
        onClick={() => open && onPick(info.i)}>{dnum}</button>
    );
  }
  return (
    <div className="bk-cal-m">
      <div className="bk-cal-top">
        <button type="button" className="bk-arrow" onClick={() => move(-1)} disabled={!canPrev} aria-label="Previous month">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6"/></svg>
        </button>
        <b aria-live="polite">{MONTHS_LONG[view.getMonth()]} {view.getFullYear()}</b>
        <button type="button" className="bk-arrow" onClick={() => move(1)} disabled={!canNext} aria-label="Next month">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6"/></svg>
        </button>
      </div>
      <div className="bk-grid" role="grid">
        {["S", "M", "T", "W", "T", "F", "S"].map((d, k) => <span key={"h" + k} className="bk-dow" aria-hidden="true">{d}</span>)}
        {cells}
      </div>
    </div>
  );
}

// ---------- page ----------
const ERRORS = {
  time_taken: "Someone just booked that time. Please pick another one.",
  time_unavailable: "That time isn't available anymore. Please pick another one.",
  bad_name: "Check your name.", bad_phone: "Check the phone number: it needs 10 digits.", bad_address: "Check the street address.",
  bad_email: "Check the email address.", bad_photos: "The photos are too large. Remove one and try again.", too_long: "Some of the text is too long. Shorten the notes and try again.",
  bad_service: "That service isn't offered anymore. Please choose another one.",
};
export default function BookingPage() {
  const slug = decodeURIComponent(window.location.pathname.split("/")[2] || "").toLowerCase().trim();
  const demo = slug === "demo";
  const [cfg, setCfg] = useState(demo ? DEMO : null);
  const [loadErr, setLoadErr] = useState(null);
  const [service, setService] = useState(null);
  const [dayKey, setDayKey] = useState(null);
  const [time, setTime] = useState(null);
  const [f, setF] = useState({ name: "", phone: "", email: "", street: "", city: "", zip: "", notes: "" });
  const [hp, setHp] = useState("");
  const [photos, setPhotos] = useState([]);
  const [tried, setTried] = useState(false);
  const [done, setDone] = useState(null);
  const [busy, setBusy] = useState(false);
  const [sendErr, setSendErr] = useState("");
  const refs = { service: useRef(null), when: useRef(null), you: useRef(null) };

  const load = useCallback(async () => {
    if (demo) { setCfg({ ...DEMO }); return; }
    if (!/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(slug)) { setLoadErr("notfound"); return; }
    try { const d = await rpc("get_booking_page", { p_slug: slug }); if (!d) { setLoadErr("notfound"); return; } setCfg(d); setLoadErr(null); }
    catch (e) { setLoadErr("offline"); }
  }, [slug, demo]);
  useEffect(() => { load(); }, [load]);

  const profile = useMemo(() => cfg && ({ name: cfg.business_name, phone: fmtUsPhone(cfg.phone), area: cfg.area, owner: cfg.owner_name, about: cfg.about, visitMinutes: cfg.visit_minutes, state: cfg.state }), [cfg]);
  const days = useMemo(() => (cfg ? buildDays(cfg) : []), [cfg]);
  const services = useMemo(() => (cfg ? SERVICES.filter(s => (cfg.services || []).includes(s.id)) : []), [cfg]);

  useEffect(() => { // page look: light, scrollable (the app shell sets dark + no-scroll)
    document.body.style.background = "#FFFFFF"; document.body.style.overflow = "auto";
    document.title = profile && profile.name ? `Book a free estimate | ${profile.name}` : "Book a free estimate";
    const m = document.querySelector('meta[name="theme-color"]'); if (m) m.setAttribute("content", "#FFFFFF");
  }, [profile]);

  const dayIdx = days.findIndex(d => d.key === dayKey);
  const day = dayIdx >= 0 ? days[dayIdx] : null;
  const slot = day && time ? day.times.find(x => x.t === time && !x.taken) : null;
  const set = k => e => setF(v => ({ ...v, [k]: e.target.value }));
  const phoneOk = f.phone.replace(/\D/g, "").length >= 10;
  const missing = !service ? "service" : !slot ? "when" : (!f.name.trim() || !phoneOk || !f.street.trim()) ? "you" : null;
  const address = profile ? [f.street.trim(), f.city.trim(), [profile.state, f.zip.trim()].filter(Boolean).join(" ")].filter(Boolean).join(", ") : "";

  const addPhotos = async e => {
    const files = Array.from(e.target.files || []).slice(0, 3 - photos.length); e.target.value = "";
    for (const file of files) { const d = await compressPhoto(file); if (d) setPhotos(p => (p.length < 3 ? [...p, d] : p)); }
  };

  const submit = async () => {
    setTried(true); setSendErr("");
    if (missing) { refs[missing].current && refs[missing].current.scrollIntoView({ behavior: "smooth", block: "start" }); return; }
    setBusy(true);
    try {
      if (demo) await new Promise(r => setTimeout(r, 700));
      else await rpc("book_appointment", { p_slug: slug, p_start: slot.at.toISOString(), p_service: service, p_name: f.name, p_phone: f.phone, p_email: f.email,
        p_street: f.street, p_city: f.city, p_zip: f.zip, p_notes: f.notes, p_photos: photos.map((data, i) => ({ name: `photo${i + 1}.jpg`, data })), p_hp: hp });
      setDone({ service: SERVICES.find(s => s.id === service), slot: { date: day.date, t: time, at: slot.at }, address });
      window.scrollTo({ top: 0 });
    } catch (e) {
      const code = e.code || "";
      if (code === "time_taken" || code === "time_unavailable") { setTime(null); await load(); refs.when.current && refs.when.current.scrollIntoView({ behavior: "smooth", block: "start" }); }
      setSendErr(ERRORS[code]
        || (code === "too_many" ? `You already have visits booked. To change them, call or text ${profile.phone}.`
        : code === "busy" ? `Online booking is busy right now. Please call or text ${profile.phone}.`
        : code === "not_available" ? `Online booking was just turned off. Please call or text ${profile.phone}.`
        : /fetch|network|load failed/i.test(e.message || "") ? "Couldn't reach the server. Check your connection and try again."
        : `Something went wrong. Please try again, or call or text ${profile.phone}.`));
    } finally { setBusy(false); }
  };

  if (!cfg) return <Unavailable kind={loadErr} retry={() => { setLoadErr(null); load(); }} />;
  if (done) return <Confirmation profile={profile} done={done} name={f.name.trim().split(" ")[0]} />;

  return (
    <div className="bk">
      <style>{CSS}</style>
      {demo && <div className="bk-preview">Demo page: bookings here aren't saved.</div>}
      <Planks />
      <header className="bk-head">
        <div>
          <h1 className="bk-biz">{profile.name}</h1>
          <p className="bk-tag">Free in-home estimate{profile.area ? `, ${profile.area}` : ""}</p>
        </div>
        {profile.phone && <a className="bk-call" href={telHref(profile.phone)} aria-label={`Call ${profile.name}`}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/></svg>
          Call
        </a>}
      </header>
      {(profile.about || profile.owner) && <p className="bk-about">{profile.about}{profile.owner && <span className="bk-sig">{profile.owner}, owner</span>}</p>}

      <section ref={refs.service} className="bk-sec">
        <h2><span className="bk-n">1</span>What do you need?</h2>
        <div className="bk-opts" role="radiogroup" aria-label="Service">
          {services.map(s => (
            <button key={s.id} role="radio" aria-checked={service === s.id} className={"bk-opt" + (service === s.id ? " on" : "")} onClick={() => setService(s.id)}>
              <span className="bk-dot" />
              <span><b>{s.name}</b><small>{s.desc}</small></span>
            </button>
          ))}
        </div>
        {tried && missing === "service" && <p className="bk-err">Choose a service to continue.</p>}
      </section>

      <section ref={refs.when} className="bk-sec">
        <h2><span className="bk-n">2</span>When should I come by?</h2>
        <p className="bk-hint">Visits take about {profile.visitMinutes} minutes. Pick a day, then a time.</p>
        {days.length ? <MonthCalendar days={days} selected={dayIdx} onPick={i => { setDayKey(days[i].key); setTime(null); setSendErr(""); }} />
          : <p className="bk-err" style={{ color: "var(--ink)" }}>No open times right now. Please call or text {profile.phone}.</p>}
        {day && (
          <>
          <p className="bk-timeshead">Open times on {fmtDay(day.date)}</p>
          <div className="bk-times" role="listbox" aria-label="Time">
            {day.times.map(x => (
              <button key={x.t} disabled={x.taken} role="option" aria-selected={time === x.t} className={"bk-time" + (time === x.t ? " on" : "")} onClick={() => { setTime(x.t); setSendErr(""); }}>
                {x.taken ? <s>{fmtTime(x.t)}</s> : fmtTime(x.t)}
              </button>
            ))}
          </div>
          </>
        )}
        {tried && missing === "when" && <p className="bk-err">{day ? "Choose a time." : "Choose a day and a time."}</p>}
      </section>

      <section ref={refs.you} className="bk-sec">
        <h2><span className="bk-n">3</span>Where's the job?</h2>
        <div className="bk-form">
          <label className={tried && !f.name.trim() ? "bad" : ""}>Your name<input autoComplete="name" value={f.name} onChange={set("name")} maxLength={80} /></label>
          <label className={tried && !phoneOk ? "bad" : ""}>Phone<input type="tel" inputMode="tel" autoComplete="tel" value={f.phone} onChange={set("phone")} maxLength={20} placeholder="So I can text you before I arrive" /></label>
          <label><span>Email <em>optional</em></span><input type="email" inputMode="email" autoComplete="email" autoCapitalize="none" value={f.email} onChange={set("email")} maxLength={120} /></label>
          <label className={tried && !f.street.trim() ? "bad" : ""}>Street address<input autoComplete="street-address" value={f.street} onChange={set("street")} maxLength={120} /></label>
          <div className="bk-row">
            <label>City<input autoComplete="address-level2" value={f.city} onChange={set("city")} maxLength={60} /></label>
            <label className="zip">ZIP<input inputMode="numeric" autoComplete="postal-code" value={f.zip} onChange={set("zip")} maxLength={10} /></label>
          </div>
          <label><span>Anything I should know? <em>optional</em></span><textarea rows={3} value={f.notes} onChange={set("notes")} maxLength={1000} placeholder="Rooms, square footage, pets, stairs, gate code…" /></label>
          <div className="bk-hp" aria-hidden="true"><label>Company<input tabIndex={-1} autoComplete="off" value={hp} onChange={e => setHp(e.target.value)} /></label></div>
          <div className="bk-photos">
            {photos.map((p, i) => (
              <div key={i} className="bk-ph"><img src={p} alt={`Photo ${i + 1}`} /><button aria-label="Remove photo" onClick={() => setPhotos(ph => ph.filter((_, j) => j !== i))}>×</button></div>
            ))}
            {photos.length < 3 && (
              <label className="bk-addph">
                <input type="file" accept="image/*" multiple onChange={addPhotos} />
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
                <span>Add photos of the floor <em>optional</em></span>
              </label>
            )}
          </div>
        </div>
        {tried && missing === "you" && <p className="bk-err">Add your name, a phone number and the job address.</p>}
      </section>

      {profile.phone && <p className="bk-or">Rather talk? <a href={telHref(profile.phone)}>Call</a> or <a href={smsHref(profile.phone)}>text</a> {profile.phone}</p>}

      <div className="bk-bar">
        {sendErr && <div className="bk-senderr" role="alert">{sendErr}</div>}
        <div className="bk-sum">{slot ? <><b>{fmtDay(day.date)}</b><span>at {fmtTime(time)}</span></> : <span>Free estimate, no obligation</span>}</div>
        <button className="bk-go" onClick={submit} disabled={busy}>{busy ? "Booking…" : "Book free estimate"}</button>
      </div>
    </div>
  );
}

function Unavailable({ kind, retry }) {
  return (
    <div className="bk bk-done">
      <style>{CSS}</style>
      <Planks rows={3} seed={7} height={64} />
      {!kind ? <p className="bk-loading">Loading open times…</p> : (
        <div className="bk-na">
          <h1 className="bk-donehead">{kind === "notfound" ? "This booking page isn't available" : "Can't load this page"}</h1>
          <p>{kind === "notfound" ? "Check the link, or contact the business directly to schedule a visit." : "Check your internet connection and try again."}</p>
          {kind !== "notfound" && <button className="bk-go" onClick={retry}>Try again</button>}
        </div>
      )}
    </div>
  );
}

function Confirmation({ profile, done, name }) {
  const ics = useMemo(() => icsFor(profile, done.slot, done.address), [profile, done]);
  return (
    <div className="bk bk-done">
      <style>{CSS}</style>
      <Planks rows={3} seed={11} height={64} />
      <div className="bk-check" aria-hidden="true"><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg></div>
      <h1 className="bk-donehead">You're on the schedule{name ? `, ${name}` : ""}</h1>
      <div className="bk-card">
        <div className="bk-when"><b>{fmtDay(done.slot.date)}</b><span>{fmtTime(done.slot.t)}</span></div>
        <dl>
          <dt>Service</dt><dd>{done.service.name}</dd>
          <dt>Address</dt><dd>{done.address}</dd>
          <dt>With</dt><dd>{profile.owner}, {profile.name}</dd>
        </dl>
        <a className="bk-cal" href={ics} download="floor-estimate.ics">Add to my calendar</a>
      </div>
      <h2 className="bk-next">What happens next</h2>
      <ol className="bk-steps">
        <li>I'll text you the day before to confirm.</li>
        <li>At the visit I measure each room and check the floor.</li>
        <li>You get a written quote within 24 hours.</li>
      </ol>
      <p className="bk-or">Need to change the time? <a href={telHref(profile.phone)}>Call</a> or <a href={smsHref(profile.phone)}>text</a> {profile.phone}</p>
    </div>
  );
}

const CSS = `
.bk{--paper:#FFFFFF;--field:#F5F6F6;--ink:#1D232A;--muted:#5C6670;--line:#DCE0E3;--accent:#EA580C;--accent-soft:#FFF1E7;--wood:#A9733F;
  min-height:100vh;background:var(--paper);color:var(--ink);font-family:"Barlow",system-ui,sans-serif;font-size:17px;line-height:1.45;padding-bottom:120px;-webkit-font-smoothing:antialiased}
.bk *{box-sizing:border-box}
.bk button{font:inherit;color:inherit}
.bk :focus-visible{outline:3px solid #2563EB;outline-offset:2px}
.bk-hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
.bk-senderr{position:absolute;left:12px;right:12px;bottom:calc(100% + 8px);background:#FEF2F2;border:1.5px solid #FCA5A5;color:#991B1B;border-radius:12px;padding:10px 12px;font-size:15px;font-weight:500;box-shadow:0 6px 20px rgba(0,0,0,.08)}
.bk-loading{text-align:center;color:var(--muted);margin-top:40px}
.bk-na{max-width:520px;margin:30px auto 0;padding:0 20px;text-align:center}
.bk-na p{color:var(--muted)}
.bk-na .bk-go{margin-top:12px}
.bk-preview{background:#FEF3C7;color:#78350F;font-size:14px;font-weight:500;text-align:center;padding:7px 12px}
.bk-planks{position:relative;overflow:hidden;background:#9C6A3A;box-shadow:inset 0 -1px 0 rgba(0,0,0,.25)}
.bk-plank{position:absolute;border-right:1.5px solid rgba(60,30,10,.5);border-bottom:1.5px solid rgba(60,30,10,.38);
  background-image:repeating-linear-gradient(178.6deg,rgba(90,45,12,.13) 0 1px,transparent 1px 4px,rgba(255,235,205,.10) 4px 5px,transparent 5px 7px),linear-gradient(180deg,rgba(255,255,255,.14),rgba(0,0,0,.10))}
.bk-plank.g1{background-image:repeating-linear-gradient(179.3deg,rgba(90,45,12,.16) 0 1px,transparent 1px 6px),radial-gradient(ellipse 60% 140% at 30% 50%,rgba(255,240,215,.16),transparent 70%),linear-gradient(180deg,rgba(255,255,255,.10),rgba(0,0,0,.12))}
.bk-plank.g2{background-image:repeating-linear-gradient(180.8deg,rgba(255,238,210,.12) 0 2px,transparent 2px 5px,rgba(80,40,10,.12) 5px 6px,transparent 6px 9px),linear-gradient(180deg,rgba(0,0,0,.03),rgba(0,0,0,.13))}
.bk-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:22px 20px 0;max-width:560px;margin:0 auto}
.bk-biz{font-family:"Barlow Condensed",sans-serif;font-weight:700;font-size:36px;line-height:1;letter-spacing:.2px;margin:0}
.bk-tag{margin:6px 0 0;color:var(--muted);font-size:16px}
.bk-call{display:inline-flex;align-items:center;gap:7px;flex-shrink:0;margin-top:2px;padding:10px 16px;border:1.5px solid var(--ink);border-radius:999px;color:var(--ink);text-decoration:none;font-weight:600;font-size:16px}
.bk-about{max-width:560px;margin:14px auto 0;padding:0 20px;color:var(--muted);font-size:16px}
.bk-sig{display:block;margin-top:6px;color:var(--ink);font-weight:600}
.bk-sec{max-width:560px;margin:0 auto;padding:30px 20px 4px;scroll-margin-top:12px}
.bk-sec h2{display:flex;align-items:center;gap:12px;margin:0 0 14px;font-family:"Barlow Condensed",sans-serif;font-weight:600;font-size:27px;line-height:1.1}
.bk-n{display:inline-grid;place-items:center;width:30px;height:30px;border-radius:50%;background:var(--ink);color:#fff;font-family:"Barlow",sans-serif;font-size:15px;font-weight:600;flex-shrink:0}
.bk-hint{margin:-6px 0 14px;color:var(--muted);font-size:15px}
.bk-opts{display:grid;gap:10px}
.bk-opt{display:flex;align-items:flex-start;gap:14px;text-align:left;width:100%;padding:13px 16px;background:var(--paper);border:1.5px solid var(--line);border-radius:14px;cursor:pointer}
.bk-opt b{display:block;font-weight:600;font-size:18px}
.bk-opt small{display:block;color:var(--muted);font-size:15px;margin-top:1px}
.bk-dot{width:22px;height:22px;border-radius:50%;border:2px solid #A4ADB5;flex-shrink:0;margin-top:2px;position:relative}
.bk-opt.on{border-color:var(--accent);background:var(--accent-soft)}
.bk-opt.on .bk-dot{border-color:var(--accent)}
.bk-opt.on .bk-dot::after{content:"";position:absolute;inset:3px;border-radius:50%;background:var(--accent)}
.bk-cal-m{border:1.5px solid var(--line);border-radius:16px;padding:10px 10px 12px}
.bk-cal-top{display:flex;align-items:center;justify-content:space-between;padding:2px 2px 8px}
.bk-cal-top b{font-family:"Barlow Condensed",sans-serif;font-weight:600;font-size:23px}
.bk-arrow{width:40px;height:40px;border-radius:50%;border:none;background:var(--field);display:grid;place-items:center;cursor:pointer;color:var(--ink)}
.bk-arrow:disabled{opacity:.3;cursor:default}
.bk-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:4px;text-align:center}
.bk-dow{font-size:13px;font-weight:600;color:var(--muted);padding:4px 0 2px}
.bk-cd{aspect-ratio:1;max-height:48px;width:100%;margin:0 auto;border:none;border-radius:50%;background:transparent;color:#AEB5BC;font-size:17px;font-weight:500;cursor:default;position:relative}
.bk-cd.open{background:var(--field);color:var(--ink);font-weight:600;cursor:pointer}
.bk-cd.today::after{content:"";position:absolute;left:50%;bottom:5px;width:4px;height:4px;margin-left:-2px;border-radius:50%;background:var(--accent)}
.bk-cd.on{background:var(--ink);color:#fff}
.bk-timeshead{margin:16px 0 0;font-weight:600;font-size:15px}
.bk-times{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:8px}
.bk-time{padding:13px 0;border:1.5px solid var(--line);border-radius:12px;background:var(--paper);font-weight:600;font-size:17px;cursor:pointer}
.bk-time:disabled{color:#A4ADB5;background:var(--field);border-color:var(--field);cursor:default;font-weight:500}
.bk-time.on{border-color:var(--accent);background:var(--accent-soft);color:#9A3412}
.bk-form{display:grid;gap:14px}
.bk-form label{display:grid;gap:6px;font-weight:600;font-size:15px}
.bk-form em,.bk-addph em{font-style:normal;font-weight:400;color:var(--muted)}
.bk-form input,.bk-form textarea{width:100%;font:inherit;font-weight:400;font-size:17px;padding:13px 14px;background:var(--field);border:1.5px solid transparent;border-radius:12px;color:var(--ink);outline:none;-webkit-appearance:none}
.bk-form textarea{resize:vertical;min-height:84px}
.bk-form input:focus,.bk-form textarea:focus{border-color:var(--ink);background:var(--paper)}
.bk-form input:focus-visible,.bk-form textarea:focus-visible{outline:none}
.bk-form input::placeholder,.bk-form textarea::placeholder{color:#8A939C}
.bk-form label.bad input{border-color:#DC2626;background:#FEF2F2}
.bk-row{display:grid;grid-template-columns:1fr 112px;gap:10px}
.bk-photos{display:flex;flex-wrap:wrap;gap:10px}
.bk-ph{position:relative;width:84px;height:84px}
.bk-ph img{width:100%;height:100%;object-fit:cover;border-radius:12px}
.bk-ph button{position:absolute;top:-7px;right:-7px;width:26px;height:26px;border-radius:50%;border:2px solid #fff;background:var(--ink);color:#fff;font-size:16px;line-height:1;cursor:pointer}
.bk-addph{flex:1;min-width:200px;display:flex!important;grid-template-columns:none!important;align-items:center;gap:10px!important;padding:16px;border:1.5px dashed #B7BFC6;border-radius:12px;color:var(--ink);font-weight:500!important;cursor:pointer}
.bk-addph input{display:none}
.bk-err{color:#B91C1C;font-size:15px;font-weight:500;margin:10px 0 0}
.bk-or{max-width:560px;margin:28px auto 0;padding:0 20px;color:var(--muted);font-size:15px}
.bk-or a{color:var(--ink);font-weight:600}
.bk-bar{position:fixed;left:0;right:0;bottom:0;display:flex;align-items:center;gap:12px;padding:12px max(16px,calc(50% - 264px)) calc(12px + env(safe-area-inset-bottom));background:rgba(255,255,255,.96);border-top:1px solid var(--line);backdrop-filter:blur(8px)}
.bk-sum{flex:1;min-width:0;display:flex;flex-direction:column;line-height:1.2;font-size:15px;color:var(--muted)}
.bk-sum b{color:var(--ink);font-size:16px}
.bk-go{flex-shrink:0;padding:15px 20px;border:none;border-radius:14px;background:var(--accent);color:#fff!important;font-weight:600;font-size:18px;cursor:pointer}
.bk-go:disabled{opacity:.7}
.bk-done{padding-bottom:48px}
.bk-check{width:58px;height:58px;border-radius:50%;background:#15803D;display:grid;place-items:center;margin:-29px auto 0;position:relative;border:4px solid #fff}
.bk-donehead{font-family:"Barlow Condensed",sans-serif;font-weight:700;font-size:34px;line-height:1.05;text-align:center;margin:14px 20px 20px}
.bk-card{max-width:520px;margin:0 20px;padding:18px;border:1.5px solid var(--line);border-radius:16px}
@media (min-width:560px){.bk-card{margin:0 auto}}
.bk-when{display:flex;align-items:baseline;justify-content:space-between;gap:10px;padding-bottom:12px;border-bottom:1px solid var(--line);margin-bottom:12px}
.bk-when b{font-family:"Barlow Condensed",sans-serif;font-size:26px;font-weight:600}
.bk-when span{font-size:20px;font-weight:600;color:#9A3412}
.bk-card dl{display:grid;grid-template-columns:auto 1fr;gap:6px 14px;margin:0 0 16px;font-size:16px}
.bk-card dt{color:var(--muted)}
.bk-card dd{margin:0;font-weight:500}
.bk-cal{display:block;text-align:center;padding:13px;border-radius:12px;border:1.5px solid var(--ink);color:var(--ink);font-weight:600;text-decoration:none}
.bk-next{max-width:520px;margin:28px auto 8px;padding:0 20px;font-family:"Barlow Condensed",sans-serif;font-weight:600;font-size:24px}
.bk-steps{max-width:520px;margin:0 auto;padding:0 20px 0 42px;color:var(--ink);font-size:16px}
.bk-steps li{margin:6px 0;padding-left:4px}
@media (prefers-reduced-motion:reduce){.bk *{scroll-behavior:auto!important}}
`;
