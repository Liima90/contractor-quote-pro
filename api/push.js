// Sends a notification to the contractor's devices. Called only by the database (see supabase/push.sql).
// The request must carry the signing key that matches VAPID_PUBLIC; without it Apple/Google reject the message,
// so this endpoint can't be used to push to anyone else.
import webpush from "web-push";

const VAPID_PUBLIC = "BP4AnTYVOQPKF4A3IADPiveVXbq-hM3nR_W3KUDjo8K3PWxdc8K1dOvrUdxuqM-ShgbvcBI9x08ujnmjDj0eQ44";
const PUSH_HOSTS = /^https:\/\/(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com)\//;
const clip = (v, n) => String(v == null ? "" : v).slice(0, n);

export default async function handler(req, res) {
  if (req.method !== "POST") { res.status(405).json({ error: "method" }); return; }
  let b = req.body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = null; } }
  const v = b && b.vapid; const subs = b && b.subscriptions; const p = b && b.payload;
  if (!v || v.publicKey !== VAPID_PUBLIC || typeof v.privateKey !== "string" || v.privateKey.length < 20
    || !Array.isArray(subs) || !subs.length || subs.length > 20 || !p || typeof p !== "object") {
    res.status(400).json({ error: "bad_request" }); return;
  }
  const data = JSON.stringify({
    title: clip(p.title, 90) || "ContractorQuote Pro",
    body: clip(p.body, 240),
    url: typeof p.url === "string" && /^\/[^/]/.test(p.url + "x") ? clip(p.url, 200) : "/",
    tag: clip(p.tag, 80),
    badge: Number.isFinite(p.badge) ? Math.max(0, Math.min(99, Math.floor(p.badge))) : undefined,
  });
  const options = { vapidDetails: { subject: "https://contractor-quote-pro.vercel.app", publicKey: VAPID_PUBLIC, privateKey: v.privateKey }, TTL: 60 * 60 * 24, urgency: "high" };
  const results = await Promise.all(subs.map(async s => {
    if (!s || typeof s.endpoint !== "string" || !PUSH_HOSTS.test(s.endpoint) || !s.keys || !s.keys.p256dh || !s.keys.auth) return { ok: false, status: 0 };
    try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } }, data, options); return { ok: true }; }
    catch (e) { return { ok: false, status: e.statusCode || 0, endpoint: s.endpoint }; }
  }));
  res.status(200).json({ sent: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).map(r => r.status), gone: results.filter(r => r.status === 404 || r.status === 410).map(r => r.endpoint) });
}
