// Calendar subscription feed for the contractor's phone calendar (iPhone: Settings > Calendar > Accounts > Add Subscribed Calendar).
// GET /api/calendar?token=<calendar_token>  ->  text/calendar with upcoming visits.
// The token is a long random secret stored on the contractor's booking profile; the database function checks it.
const SUPABASE_URL = "https://srrekmuglvgjpldxpper.supabase.co";
const SUPABASE_KEY = "sb_publishable_tEhyi8PZKDD3DHpQ13W_uw_kLqa65gu";

export default async function handler(req, res) {
  const token = String((req.query && req.query.token) || "").replace(/\.ics$/i, "").trim();
  if (!/^[0-9a-f]{64}$/i.test(token)) { res.status(404).send("Not found"); return; }
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/calendar_feed`, {
      method: "POST",
      headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ p_token: token }),
    });
    if (!r.ok) { res.status(502).send("Calendar is unavailable right now"); return; }
    const ics = await r.json();
    if (!ics) { res.status(404).send("Not found"); return; }
    res.setHeader("Content-Type", "text/calendar; charset=utf-8");
    res.setHeader("Content-Disposition", 'inline; filename="estimates.ics"');
    res.setHeader("Cache-Control", "private, max-age=300");
    res.status(200).send(ics);
  } catch (e) {
    res.status(502).send("Calendar is unavailable right now");
  }
}
