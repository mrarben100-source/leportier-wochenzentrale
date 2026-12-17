import { createClient } from "npm:@supabase/supabase-js@2";
import { ImapFlow } from "npm:imapflow@1.0.171";
import MailComposer from "npm:nodemailer@6.9.16/lib/mail-composer/index.js";
import nodemailer from "npm:nodemailer@6.9.16";

// Zugang für eine Person mit eingeschränkter Rolle anlegen (zurzeit nur «event» = Eventabrechnung, Oberfläche italienisch).
// Legt das Konto mit einem Erstpasswort an (muss beim ersten Anmelden geändert werden, user_metadata.pw_neu),
// trägt die Rolle ein und legt eine Einladungs-Mail als ENTWURF in den Ordner «Entwürfe». Gesendet wird nichts.
// Das Erstpasswort steht nur im Entwurf, nie in der Antwort dieser Funktion.
// Aufruf: Admin-JWT oder x-cron-secret, Body { email, name, rolle: "event" }
// Nach Freigabe durch einen Admin: { senden: email } schickt den Einladungs-Entwurf an diese Person ab
// (nur für bestehende Konten mit eingeschränkter Rolle) und verschiebt ihn nach «Gesendet».
const cors = { "Access-Control-Allow-Origin": "https://mrarben100-source.github.io", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const APP = "https://mrarben100-source.github.io/leportier-wochenzentrale/";
const ROLLEN = ["event"];

function passwort() {
  const z = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789", b = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(b, (x) => z[x % z.length]).join("");
}

function mailText(name: string, email: string, pw: string) {
  return `Ciao ${name},

ti ho creato un accesso alla Wochenzentrale di Le Portier N°35, così puoi occuparti dei rendiconti degli eventi.

Link: ${APP}
E-mail: ${email}
Password provvisoria: ${pw}

Al primo accesso ti verrà chiesto di scegliere una password personale.
Consiglio: sul telefono apri il link e aggiungilo alla schermata Home (iPhone: Condividi → «Aggiungi alla schermata Home»), così si apre come un’app.

Cosa puoi fare:
- vedere tutti gli eventi e aprire il rendiconto (interno o per l’organizzatore) e scaricarlo come PDF
- inserire nome dell’evento, organizzatore, entrate, costi di security, bevande e altre spese
- caricare le chiusure di cassa BF-POS (CSV, PDF o foto), se non arrivano da sole
- la panoramica annuale degli eventi

In basso a destra c’è il pulsante «?» con una breve spiegazione.

Grazie e a presto
Le Portier N°35`;
}

const BETREFF = "Accesso Wochenzentrale Le Portier – rendiconti eventi";
async function senden(sb: any, email: string): Promise<[unknown, number]> {
  const { data: m } = await sb.from("lp_members").select("role").eq("email", email).maybeSingle();
  if (!m || !ROLLEN.includes(m.role)) return [{ error: "Kein Konto mit eingeschränkter Rolle für diese Adresse" }, 404];
  const u = Deno.env.get("HOSTPOINT_USER"), p = Deno.env.get("HOSTPOINT_PASS");
  if (!u || !p) return [{ error: "Postfach nicht eingerichtet" }, 500];
  const c = new ImapFlow({ host: "imap.mail.hostpoint.ch", port: 993, secure: true, auth: { user: u, pass: p }, logger: false });
  await c.connect();
  try {
    const boxes = await c.list();
    const drafts = boxes.find((b: any) => b.path === "Drafts") || boxes.find((b: any) => b.specialUse === "\\Drafts") || boxes.find((b: any) => /^(inbox\.)?(drafts|entw)/i.test(b.path));
    const sent = boxes.find((b: any) => b.specialUse === "\\Sent") || boxes.find((b: any) => /^(inbox\.)?(sent|gesendet)/i.test(b.path));
    if (!drafts) return [{ error: "Ordner Entwürfe nicht gefunden" }, 500];
    const lock = await c.getMailboxLock(drafts.path);
    try {
      const uids = (await c.search({ to: email, subject: BETREFF }, { uid: true })) || [];
      if (!uids.length) return [{ error: "Kein Einladungs-Entwurf an " + email + " gefunden" }, 404];
      const uid = uids[uids.length - 1];
      const msg: any = await c.fetchOne(String(uid), { source: true }, { uid: true });
      const tr = nodemailer.createTransport({ host: Deno.env.get("HOSTPOINT_SMTP_HOST") || "asmtp.mail.hostpoint.ch", port: 465, secure: true, auth: { user: u, pass: p } });
      await tr.sendMail({ envelope: { from: u, to: [email] }, raw: msg.source });
      let verschoben = false;
      if (sent) { try { await c.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true }); await c.messageFlagsRemove(String(uid), ["\\Draft"], { uid: true }); await c.messageMove(String(uid), sent.path, { uid: true }); verschoben = true; } catch (e) { console.warn("verschieben", String(e)); } }
      return [{ ok: true, gesendet_an: email, nach_gesendet: verschoben, weitere_entwuerfe: uids.length - 1 }, 200];
    } finally { lock.release(); }
  } finally { await c.logout().catch(() => {}); }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const cron = req.headers.get("x-cron-secret");
  if (cron) {
    const { data } = await sb.from("lp_push_config").select("cron_secret").eq("id", 1).maybeSingle();
    const gleich = (a: string, b: string) => { const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b); if (x.length !== y.length) return false; let d = 0; for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i]; return d === 0; };
    if (!data?.cron_secret || !gleich(cron, data.cron_secret)) return json({ error: "Nicht erlaubt" }, 401);
  } else {
    const ua = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") || "" } } });
    const { data: { user } } = await ua.auth.getUser();
    if (!user) return json({ error: "Nicht angemeldet" }, 401);
    const { data: me } = await sb.from("lp_members").select("role").eq("user_id", user.id).maybeSingle();
    if (me?.role !== "admin") return json({ error: "Nur Administratoren" }, 403);
  }
  const body = await req.json().catch(() => ({}));
  if (body.senden) return json(...(await senden(sb, String(body.senden).trim().toLowerCase())));
  const email = String(body.email || "").trim().toLowerCase(), name = String(body.name || "").trim(), rolle = String(body.rolle || "event");
  if (!/^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(email)) return json({ error: "E-Mail-Adresse ungültig" }, 400);
  if (!name) return json({ error: "Name fehlt" }, 400);
  if (!ROLLEN.includes(rolle)) return json({ error: "Rolle nicht erlaubt" }, 400);
  const u = Deno.env.get("HOSTPOINT_USER"), hp = Deno.env.get("HOSTPOINT_PASS");
  if (!u || !hp) return json({ error: "Postfach nicht eingerichtet" }, 500);

  // Nur Wartung/Test über den Cron-Schlüssel: eigenes Passwort, kein Mail-Entwurf
  const test = !!cron && typeof body.test_passwort === "string" && body.test_passwort.length >= 12;
  const pw = test ? body.test_passwort : passwort();
  const { data: neu, error } = await sb.auth.admin.createUser({ email, password: pw, email_confirm: true, user_metadata: { pw_neu: true, name } });
  if (error) return json({ error: /already|registered|exists/i.test(error.message) ? "Für diese E-Mail-Adresse gibt es schon ein Konto" : error.message }, 409);
  const uid = neu.user!.id;
  const { error: e2 } = await sb.from("lp_members").insert({ user_id: uid, role: rolle, display_name: name, email });
  if (e2) { await sb.auth.admin.deleteUser(uid); return json({ error: "Rolle konnte nicht gespeichert werden: " + e2.message }, 500); }

  if (test) return json({ ok: true, user_id: uid, entwurf: false, test: true });
  try {
    const raw: Uint8Array = await new Promise((ok, no) => new (MailComposer as any)({ from: `Le Portier 35 <${u}>`, to: email, subject: "Accesso Wochenzentrale Le Portier – rendiconti eventi", text: mailText(name, email, pw) }).compile().build((e: any, b: Uint8Array) => e ? no(e) : ok(b)));
    const c = new ImapFlow({ host: "imap.mail.hostpoint.ch", port: 993, secure: true, auth: { user: u, pass: hp }, logger: false });
    await c.connect();
    try { await c.append("Drafts", raw, ["\\Draft"]); } finally { await c.logout().catch(() => {}); }
  } catch (e) {
    return json({ ok: true, user_id: uid, entwurf: false, hinweis: "Konto angelegt, aber der Mail-Entwurf konnte nicht abgelegt werden: " + String((e as Error)?.message ?? e) });
  }
  return json({ ok: true, user_id: uid, entwurf: true });
});
