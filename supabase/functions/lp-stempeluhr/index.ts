import { createClient } from "npm:@supabase/supabase-js@2";

// Nur-Lese-Schnittstelle zur Stempeluhr (separates Projekt). Es werden ausschliesslich GET-Abfragen gesendet.
const SU = "https://kkpuysjkixsddrsxpdrm.supabase.co";
// Öffentlicher (publishable) Schlüssel der Stempeluhr: bleibt der apikey.
const FALLBACK = "sb_publishable_RGRonhL13HHjANoHSg5wxw_EUg3qRFr";
// Zugriffsschlüssel der Stempeluhr (Secret STEMPELUHR_KEY) geht als x-admin-key mit.
const suHeaders = (): Record<string, string> => {
  const k = Deno.env.get("STEMPELUHR_KEY");
  return { apikey: FALLBACK, Authorization: `Bearer ${FALLBACK}`, ...(k ? { "x-admin-key": k } : {}) };
};
const cors = {
  "Access-Control-Allow-Origin": "https://mrarben100-source.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: req.headers.get("Authorization") || "" } },
    });
    const { data: { user } } = await sb.auth.getUser();
    if (!user) return json({ error: "Nicht angemeldet" }, 401);
    const { data: m } = await sb.from("lp_members").select("role").eq("user_id", user.id).maybeSingle();
    if (!["admin", "partner", "event"].includes(m?.role)) return json({ error: "Keine Berechtigung" }, 403); // Partner: nur lesen
    // Rolle «event» (Eventabrechnung): nur Namen und Stempelzeiten für die Personalkosten der Events, keine Personaldaten
    const knapp = m?.role === "event";

    const body = await req.json().catch(() => ({}));
    const monat = String(body.monat || "");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monat)) return json({ error: "monat (JJJJ-MM) fehlt" }, 400);
    const [y, mo] = monat.split("-").map(Number);
    const from = `${monat}-01`, to = `${monat}-${String(new Date(y, mo, 0).getDate()).padStart(2, "0")}`;

    const get = async (p: string) => {
      const r = await fetch(`${SU}/rest/v1/${p}`, { method: "GET", headers: suHeaders() });
      if (!r.ok) throw new Error(`Stempeluhr antwortet mit ${r.status}`);
      return r.json();
    };
    const [mitarbeiter, stamps] = await Promise.all([
      get(knapp ? "mitarbeiter?select=id,vorname,nachname&order=vorname" : "mitarbeiter?select=id,vorname,nachname,strasse,plz,ort,geburtsdatum,auslaenderausweis,ahv_nr,quellensteuer_satz,iban,email&order=vorname"),
      get(`stamps?datum=gte.${from}&datum=lte.${to}&select=id,name,datum,in_time,out_time,pause_min&order=datum`),
    ]);
    return json({ monat, mitarbeiter, stamps, ...(knapp ? {} : { admin_key: !!Deno.env.get("STEMPELUHR_KEY") }) });
  } catch (e) {
    return json({ error: String((e as any)?.message || e) }, 500);
  }
});
