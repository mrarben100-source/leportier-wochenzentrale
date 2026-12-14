import { createClient } from "npm:@supabase/supabase-js@2";
import { ImapFlow } from "npm:imapflow@1.0.171";
import nodemailer from "npm:nodemailer@6.9.16";
import MailComposer from "npm:nodemailer@6.9.16/lib/mail-composer/index.js";

// Mails zu Vertragsfristen (Optionen in der Übersicht): nur Admins.
// action 'entwurf' legt die Mail in info@ unter «Entwürfe» ab (nichts wird gesendet),
// action 'senden' sendet sie (erst nach Bestätigung in der App) und legt eine Kopie in «Gesendet» ab.
// Beide Aktionen vermerken das in den Notizen des Eintrags und bei der Option (details.fristen[i].optionen[j]).
const cors = { "Access-Control-Allow-Origin": "https://mrarben100-source.github.io", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const mailOk = (a: string) => /^[^@\s,;]+@[^@\s,;]+\.[a-z]{2,}$/i.test(a);
const liste = (v: unknown) => String(v || "").split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
const heute = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Zurich" });
const fd = (d: string) => d.split("-").reverse().join(".");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const ua = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") || "" } } });
  const { data: { user } } = await ua.auth.getUser();
  if (!user) return json({ error: "Nicht angemeldet" }, 401);
  const { data: me } = await sb.from("lp_members").select("role,display_name").eq("user_id", user.id).maybeSingle();
  if (me?.role !== "admin") return json({ error: "Nur Administratoren können Mails senden" }, 403);
  const b = await req.json().catch(() => ({}));
  if (!["entwurf", "senden"].includes(b.action)) return json({ error: "unbekannte Aktion" }, 400);
  const an = liste(b.an), cc = liste(b.cc), betreff = String(b.betreff || "").trim().slice(0, 200), text = String(b.text || "").slice(0, 20000);
  if (!an.length || ![...an, ...cc].every(mailOk)) return json({ error: "Empfänger-Mail fehlt oder ist ungültig" }, 400);
  if (!betreff || !text.trim()) return json({ error: "Betreff und Text dürfen nicht leer sein" }, 400);
  const { data: rec } = await sb.from("lp_records").select("*").eq("id", b.id).maybeSingle();
  if (!rec) return json({ error: "Eintrag nicht gefunden" }, 404);
  const u = Deno.env.get("HOSTPOINT_USER")!, p = Deno.env.get("HOSTPOINT_PASS")!;
  const opts = { from: { name: "Le Portier N° 35", address: u }, to: an, cc: cc.length ? cc : undefined, subject: betreff, text, date: new Date() };
  const raw: Uint8Array = await new Promise((ok, no) => new (MailComposer as any)(opts).compile().build((e: any, x: Uint8Array) => e ? no(e) : ok(x)));
  let kopie = false;
  try {
    if (b.action === "senden") {
      const tr = nodemailer.createTransport({ host: "asmtp.mail.hostpoint.ch", port: 465, secure: true, auth: { user: u, pass: p } });
      await tr.sendMail({ envelope: { from: u, to: [...an, ...cc] }, raw });
    }
  } catch (e) { return json({ error: "Nicht gesendet: " + String((e as Error)?.message ?? e).slice(0, 200) }, 502); }
  try {
    const c = new ImapFlow({ host: "imap.mail.hostpoint.ch", port: 993, secure: true, auth: { user: u, pass: p }, logger: false });
    await c.connect(); await c.append(b.action === "senden" ? "Sent" : "Drafts", raw, b.action === "senden" ? ["\\Seen"] : ["\\Draft"]); kopie = true; await c.logout();
  } catch (e) { if (b.action === "entwurf") return json({ error: "Entwurf nicht abgelegt: " + String((e as Error)?.message ?? e).slice(0, 200) }, 502); }
  const h = heute(), wer = me.display_name || user.email, was = b.action === "senden" ? "GESENDET" : "als Entwurf in info@ abgelegt (nicht gesendet)";
  const d = { ...(rec.details || {}) };
  const fr = Array.isArray(d.fristen) ? d.fristen.map((f: any) => ({ ...f })) : [];
  const f = fr.find((x: any) => x.datum === b.frist_datum && x.titel === b.frist_titel);
  if (f && Array.isArray(f.optionen) && f.optionen[b.option] ) { f.optionen = f.optionen.map((o: any, i: number) => i === b.option ? { ...o, [b.action === "senden" ? "gesendet" : "entwurf"]: h } : o); d.fristen = fr; }
  await sb.from("lp_records").update({ details: d, notes: (rec.notes || "") + `\n${fd(h)}: Mail «${betreff}» an ${an.join(", ")}${cc.length ? " (Kopie " + cc.join(", ") + ")" : ""} ${was} von ${wer}.` }).eq("id", rec.id);
  return json({ ok: true, kopie });
});
