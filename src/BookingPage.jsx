// Public booking page: customers open it by scanning the QR code on the business card.
// URL: /book/<slug>. Lives outside the contractor app (no login) and loads on its own.
import { useEffect, useMemo, useRef, useState } from "react";
import "@fontsource/barlow/400.css";
import "@fontsource/barlow/500.css";
import "@fontsource/barlow/600.css";
import "@fontsource/barlow-condensed/600.css";
import "@fontsource/barlow-condensed/700.css";

// ---------- data (mock for the design review; replaced by the cloud later) ----------
const PREVIEW = true; // design preview: nothing is saved yet
const SERVICES = [
  { id: "sanding", name: "Sand & refinish", desc: "Bring worn or scratched hardwood back to new" },
  { id: "installing", name: "Install new hardwood", desc: "Solid or engineered, including old floor removal" },
  { id: "combo", name: "Install & sand", desc: "Unfinished hardwood installed, then sanded and finished on site" },
  { id: "other", name: "Not sure yet", desc: "Tell me about the floor and I'll take a look" },
];
function mockProfile() {
  return {
    name: "Lima Prime Services",
    phone: "(704) 555-0182",
    area: "Charlotte, Matthews & nearby",
    owner: "Luiz Lima",
    about: "11 years sanding, refinishing and installing hardwood. I come out myself, measure every room and give you a written quote.",
    visitMinutes: 45,
    state: "NC",
  };
}
function mockSlots() {
  // weekdays after work, Saturday mornings, Sundays off; a few already taken
  const out = []; const now = new Date(); now.setHours(0, 0, 0, 0);
  for (let i = 1; i <= 42; i++) {
    const d = new Date(now); d.setDate(now.getDate() + i);
    const wd = d.getDay(); if (wd === 0) continue;
    const md = `${d.getMonth() + 1}-${d.getDate()}`; if (["12-24", "12-25", "12-31", "1-1"].includes(md)) continue;
    const times = wd === 6 ? ["08:00", "09:30", "11:00"] : ["16:30", "17:30", "18:30"];
    out.push({ date: d, times: times.map((t, j) => ({ t, taken: (i * 7 + j) % 5 === 0 })) });
  }
  return out;
}

// ---------- helpers ----------
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmtTime = t => { const [h, m] = t.split(":").map(Number); const ap = h >= 12 ? "PM" : "AM"; return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${ap}`; };
const fmtDay = d => `${DOW[d.getDay()]}, ${MON[d.getMonth()]} ${d.getDate()}`;
const telHref = p => "tel:" + String(p).replace(/[^0-9+]/g, "");
const smsHref = p => "sms:" + String(p).replace(/[^0-9+]/g, "");
function icsFor(profile, slot, address) {
  const [h, m] = slot.t.split(":").map(Number);
  const s = new Date(slot.date); s.setHours(h, m, 0, 0);
  const e = new Date(s.getTime() + profile.visitMinutes * 60000);
  const z = d => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//ContractorQuote Pro//Booking//EN", "BEGIN:VEVENT", `UID:${Date.now()}@cqpro`, `DTSTAMP:${z(new Date())}`,
    `DTSTART:${z(s)}`, `DTEND:${z(e)}`, `SUMMARY:Free floor estimate - ${profile.name}`, `LOCATION:${address.replace(/,/g, "\\,")}`,
    `DESCRIPTION:${profile.name} will come measure and give you a written quote. Questions? ${profile.phone}`, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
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
export default function BookingPage() {
  const profile = useMemo(mockProfile, []);
  const days = useMemo(mockSlots, []);
  const [service, setService] = useState(null);
  const [dayIdx, setDayIdx] = useState(null);
  const [time, setTime] = useState(null);
  const [f, setF] = useState({ name: "", phone: "", email: "", street: "", city: "", zip: "", notes: "" });
  const [photos, setPhotos] = useState([]);
  const [tried, setTried] = useState(false);
  const [done, setDone] = useState(null);
  const [busy, setBusy] = useState(false);
  const refs = { service: useRef(null), when: useRef(null), you: useRef(null) };

  useEffect(() => { // page look: light, scrollable (the app shell sets dark + no-scroll)
    document.body.style.background = "#FFFFFF"; document.body.style.overflow = "auto";
    document.title = `Book a free estimate | ${profile.name}`;
    const m = document.querySelector('meta[name="theme-color"]'); if (m) m.setAttribute("content", "#FFFFFF");
  }, [profile.name]);

  const day = dayIdx != null ? days[dayIdx] : null;
  const set = k => e => setF(v => ({ ...v, [k]: e.target.value }));
  const phoneOk = f.phone.replace(/\D/g, "").length >= 10;
  const missing = !service ? "service" : !(day && time) ? "when" : (!f.name.trim() || !phoneOk || !f.street.trim()) ? "you" : null;
  const address = [f.street.trim(), f.city.trim(), [profile.state, f.zip.trim()].filter(Boolean).join(" ")].filter(Boolean).join(", ");

  const addPhotos = e => {
    const files = Array.from(e.target.files || []).slice(0, 3 - photos.length);
    files.forEach(file => { const r = new FileReader(); r.onload = () => setPhotos(p => p.length < 3 ? [...p, r.result] : p); r.readAsDataURL(file); });
    e.target.value = "";
  };

  const submit = async () => {
    setTried(true);
    if (missing) { refs[missing].current && refs[missing].current.scrollIntoView({ behavior: "smooth", block: "start" }); return; }
    setBusy(true);
    await new Promise(r => setTimeout(r, 700)); // mock save
    setBusy(false);
    setDone({ service: SERVICES.find(s => s.id === service), slot: { date: day.date, t: time }, address });
    window.scrollTo({ top: 0 });
  };

  if (done) return <Confirmation profile={profile} done={done} name={f.name.trim().split(" ")[0]} />;

  return (
    <div className="bk">
      <style>{CSS}</style>
      {PREVIEW && <div className="bk-preview">Preview: bookings on this page aren't saved yet.</div>}
      <Planks />
      <header className="bk-head">
        <div>
          <h1 className="bk-biz">{profile.name}</h1>
          <p className="bk-tag">Free in-home floor estimate, {profile.area}</p>
        </div>
        <a className="bk-call" href={telHref(profile.phone)} aria-label={`Call ${profile.name}`}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/></svg>
          Call
        </a>
      </header>
      <p className="bk-about">{profile.about}<span className="bk-sig">{profile.owner}, owner</span></p>

      <section ref={refs.service} className="bk-sec">
        <h2><span className="bk-n">1</span>What do you need?</h2>
        <div className="bk-opts" role="radiogroup" aria-label="Service">
          {SERVICES.map(s => (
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
        <MonthCalendar days={days} selected={dayIdx} onPick={i => { setDayIdx(i); setTime(null); }} />
        {day && (
          <>
          <p className="bk-timeshead">Open times on {fmtDay(day.date)}</p>
          <div className="bk-times" role="listbox" aria-label="Time">
            {day.times.map(x => (
              <button key={x.t} disabled={x.taken} role="option" aria-selected={time === x.t} className={"bk-time" + (time === x.t ? " on" : "")} onClick={() => setTime(x.t)}>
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
          <label className={tried && !f.name.trim() ? "bad" : ""}>Your name<input autoComplete="name" value={f.name} onChange={set("name")} /></label>
          <label className={tried && !phoneOk ? "bad" : ""}>Phone<input type="tel" inputMode="tel" autoComplete="tel" value={f.phone} onChange={set("phone")} placeholder="So I can text you before I arrive" /></label>
          <label><span>Email <em>optional</em></span><input type="email" inputMode="email" autoComplete="email" autoCapitalize="none" value={f.email} onChange={set("email")} /></label>
          <label className={tried && !f.street.trim() ? "bad" : ""}>Street address<input autoComplete="street-address" value={f.street} onChange={set("street")} /></label>
          <div className="bk-row">
            <label>City<input autoComplete="address-level2" value={f.city} onChange={set("city")} /></label>
            <label className="zip">ZIP<input inputMode="numeric" autoComplete="postal-code" value={f.zip} onChange={set("zip")} /></label>
          </div>
          <label><span>Anything I should know? <em>optional</em></span><textarea rows={3} value={f.notes} onChange={set("notes")} placeholder="Rooms, square footage, pets, stairs, gate code…" /></label>
          <div className="bk-photos">
            {photos.map((p, i) => (
              <div key={i} className="bk-ph"><img src={p} alt={`Floor photo ${i + 1}`} /><button aria-label="Remove photo" onClick={() => setPhotos(ph => ph.filter((_, j) => j !== i))}>×</button></div>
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

      <p className="bk-or">Rather talk? <a href={telHref(profile.phone)}>Call</a> or <a href={smsHref(profile.phone)}>text</a> {profile.phone}</p>

      <div className="bk-bar">
        <div className="bk-sum">{day && time ? <><b>{fmtDay(day.date)}</b><span>at {fmtTime(time)}</span></> : <span>Free estimate, no obligation</span>}</div>
        <button className="bk-go" onClick={submit} disabled={busy}>{busy ? "Booking…" : "Book free estimate"}</button>
      </div>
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
        <li>You get a written quote with photos within 24 hours.</li>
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
