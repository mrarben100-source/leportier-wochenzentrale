import { createClient } from "npm:@supabase/supabase-js@2";
import { ImapFlow } from "npm:imapflow@1.0.171";
import { Buffer } from "node:buffer";
import webpush from "npm:web-push@3.6.7";
import nodemailer from "npm:nodemailer@6.9.16";
import MailComposer from "npm:nodemailer@6.9.16/lib/mail-composer/index.js";
import { simpleParser } from "npm:mailparser@3.7.1";

// Push-Mitteilungen aufs Handy (Web Push, gratis, ohne Telefonnummer).
// - Ohne Anmeldung (pg_cron alle 5 Min): neue Mails in info@ und contact@ prüfen, Anfragen/Clubmiete/Offerten als Aufgabe
//   für Levent anlegen (gleiche Erkennung wie im Dashboard) und neue Anfragen/Mahnungen an die abonnierten Geräte schicken.
// - Mit Anmeldung: action 'key' (öffentlicher Schlüssel) oder 'test' (Test-Mitteilung an die eigenen Geräte).
// Sicherheit: Postfächer nur lesend; der private Schlüssel wird hier erzeugt und bleibt in lp_push_config (nur Server).
const cors = { "Access-Control-Allow-Origin": "https://mrarben100-source.github.io", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const MK = {
  rechnung: /rechnung|invoice|faktura|facture|mahnung|zahlungserinnerung|betreibung|zahlung|inkasso|verlustschein|ratenplan|saldo/i,
  auto: /^(automatische antwort|auto(?:matic)? ?reply|abwesenheit|out of office|r[ée]ponse automatique|unzustellbar|undeliverable|delivery status)/i,
  offerte: /offerte|\bangebot|quotation|\bquote\b|\bdevis\b|kostenvoranschlag|preisliste|konditionen|unverbindlich(?:e|es)? (?:angebot|offerte)/i,
  anfrage: /club ?miete|club (?:mieten|buchen|reservieren)|clubvermietung|vermietung|(?:club|lokal|location|raum|bar) (?:zu )?mieten|exklusiv(?:e|es)? (?:miete|nutzung)|privatparty|private party|polterabend|hochzeit|weihnachtsessen|weihnachtsfeier|firmenfeier|teamevent|apéro|apero|verfügbarkeit|freie[rn]? (?:termin|datum)|zusammenarbeit|kooperation|partnerschaft|sponsoring|sponsor|booking|buchungsanfrage|\banfrage\b|reservation|reservierung|location (?:mieten|miete|buchen)|raum ?miete|eventlocation|event bei (?:euch|ihnen)|firmenanlass|firmenevent|privatanlass|geburtstag(?:sfeier|sparty)|auftritt|auftreten|\bdj\b|künstler|artist|collaboration|partnership|cooperation|influencer|promotion|veranstalt(?:en|ung) bei/i,
  werbung: /newsletter|abmelden|unsubscribe|no-?reply|noreply|wordpress|please moderate|medienmitteilung|pressemitteilung|press release|media release|mailchimp|sendinblue|brevo|hubspot|linkedin|facebookmail|google\.com|apple\.com/i,
};
// Fundsachen (Jacke vergessen usw.): automatisch an Jenny weiterleiten (Auftrag Arben 06.12.2026)
const FUND_DING = /jacke|mantel|jacket|coat|veste|garderobe|handy|natel|iphone|telefon|portemonnaie|portmonee|geldbeutel|brieftasche|wallet|schl(ü|ue)ssel|tasche|bag|kopfh(ö|oe)rer|airpods|ausweis|identit|kreditkarte|bankkarte|schal|m(ü|ue)tze|cap\b|brille|uhr\b|ring\b|kette|halskette|pullover|hoodie|sweatshirt/i;
const FUND_TAT = /vergessen|liegen ?(ge)?lassen|liegengelassen|verloren|verlegt|fundsache|fundb(ü|ue)ro|gefunden|abholen|lost|left (my|behind)|forgot|oubli(é|e)|perdu/i;
async function fundWeiterleiten(sb: any, c: any, k: any, m: any, e: any, f: any) {
  const { data: j } = await sb.from("lp_members").select("user_id,email,display_name").ilike("display_name", "jenny%").maybeSingle();
  if (!j?.email) return false;
  const one: any = await c.fetchOne(String(m.uid), { source: true }, { uid: true });
  const pm: any = await simpleParser(one.source);
  const von = f.address || "", datum = e.date ? new Date(e.date).toLocaleString("de-CH", { timeZone: "Europe/Zurich", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
  const text = `Hoi ${j.display_name || "Jenny"}\n\nBitte kümmere dich um dieses Mail (Fundsache / vergessener Gegenstand). Schau bitte, ob es bei uns liegt, und melde dich direkt bei der Person – mit «Antworten» geht deine Antwort direkt an sie (${von}).\n\nDanke dir!\nLevent\n\n(Automatisch weitergeleitet von der Wochenzentrale)\n\n---------- Weitergeleitete Nachricht ----------\nVon: ${f.name || ""} <${von}>\nDatum: ${datum}\nBetreff: ${e.subject || ""}\nAn: ${k.u}\n\n${String(pm.text || "").trim()}\n`;
  const atts = (pm.attachments || []).slice(0, 5).map((a: any) => ({ filename: a.filename, content: a.content, contentType: a.contentType }));
  const u = Deno.env.get("HOSTPOINT_USER")!, p = Deno.env.get("HOSTPOINT_PASS")!;
  const raw: Uint8Array = await new Promise((ok, no) => new (MailComposer as any)({ from: { name: "Le Portier N° 35", address: u }, to: j.email, replyTo: von, subject: "WG: " + (e.subject || "Fundsache"), text, attachments: atts, date: new Date() }).compile().build((er: any, b: Uint8Array) => er ? no(er) : ok(b)));
  await nodemailer.createTransport({ host: "asmtp.mail.hostpoint.ch", port: 465, secure: true, auth: { user: u, pass: p } }).sendMail({ envelope: { from: u, to: [j.email] }, raw });
  try { const s2 = new ImapFlow({ host: "imap.mail.hostpoint.ch", port: 993, secure: true, auth: { user: u, pass: p }, logger: false }); await s2.connect(); await s2.append("Sent", raw, ["\\Seen"]); await s2.logout(); } catch (_) { /* Kopie optional */ }
  const kurz = (f.name || von) + ": " + String(e.subject || "").slice(0, 80);
  const { data: js } = await sb.from("lp_push_subs").select("id,sub").eq("user_id", j.user_id);
  await senden(sb, js || [], { title: "Fundsache – bitte kümmern", body: kurz + ". Das Mail ist in deinem Posteingang.", url: "./", tag: "fund-" + k.pre + m.uid });
  const { data: ad } = await sb.from("lp_members").select("user_id").eq("role", "admin");
  const { data: adm } = await sb.from("lp_push_subs").select("id,sub").in("user_id", (ad || []).map((x: any) => x.user_id));
  await senden(sb, adm || [], { title: "Fundsache an Jenny weitergeleitet", body: kurz, url: "./#email", tag: "fund-a-" + k.pre + m.uid });
  return true;
}
const KINDL: Record<string, string> = { offerte: "Offerte", anfrage: "Anfrage / Zusammenarbeit" };
function kind(subj: string, att: string, snip: string, from: string) {
  const head = subj + " " + att, all = head + " " + snip;
  if (MK.auto.test(subj.trim())) return null;
  if (MK.rechnung.test(head)) return null;
  if (MK.werbung.test(from) || /wordpress|please moderate|medienmitteilung|pressemitteilung|press release/i.test(subj) || /unsubscribe|abmelden|newsletter/i.test(snip)) return null;
  if (MK.offerte.test(head) || (MK.offerte.test(snip) && !MK.anfrage.test(head))) return "offerte";
  if (MK.anfrage.test(all)) return "anfrage";
  return null;
}
function atts(node: any, out: string[] = []) { if (!node) return out; const n = node.dispositionParameters?.filename || node.parameters?.name; if (n) out.push(n); for (const c of node.childNodes || []) atts(c, out); return out; }
function textPart(node: any, want: string): string | null { if (!node) return null; if (node.type === want && node.disposition !== "attachment") return node.part || "1"; for (const c of node.childNodes || []) { const p = textPart(c, want); if (p) return p; } return null; }
const strip = (s: string) => s.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const iso = (d: Date) => d.toISOString().slice(0, 10), fd = (s: string) => s.split("-").reverse().join(".");

async function keys(sb: any) {
  const { data } = await sb.from("lp_push_config").select("public_key,private_key").eq("id", 1).maybeSingle();
  if (data) return data;
  const k = webpush.generateVAPIDKeys();
  await sb.from("lp_push_config").insert({ id: 1, public_key: k.publicKey, private_key: k.privateKey });
  const { data: d2 } = await sb.from("lp_push_config").select("public_key,private_key").eq("id", 1).single();
  return d2;
}
async function senden(sb: any, subs: any[], payload: any) {
  let ok = 0, weg = 0;
  for (const s of subs) {
    try { await webpush.sendNotification(s.sub, JSON.stringify(payload), { TTL: 86400, urgency: "high" }); ok++; await sb.from("lp_push_subs").update({ last_ok: new Date().toISOString() }).eq("id", s.id); }
    catch (e: any) { if (e?.statusCode === 404 || e?.statusCode === 410) { await sb.from("lp_push_subs").delete().eq("id", s.id); weg++; } else console.warn("push", e?.statusCode, String(e?.body || e?.message || e).slice(0, 200)); }
  }
  return { ok, weg };
}

// Neue Zugangsanfragen (lp_members.role = 'pending') an die Geräte der Admins melden, je Anfrage einmal
async function zugang(sb: any) {
  const { data: offen } = await sb.from("lp_members").select("user_id,display_name,email").eq("role", "pending").is("notified_at", null);
  if (!offen?.length) return 0;
  const { data: admins } = await sb.from("lp_members").select("user_id").eq("role", "admin");
  const { data: subs } = await sb.from("lp_push_subs").select("id,sub,user_id").in("user_id", (admins || []).map((a: any) => a.user_id));
  let n = 0;
  for (const p of offen) {
    const r = await senden(sb, subs || [], { title: "Neue Zugangsanfrage", body: (p.display_name || "Jemand") + (p.email ? " (" + p.email + ")" : "") + " möchte Zugang zur Wochenzentrale. Tippen zum Freischalten.", url: "./#uebersicht", tag: "zugang-" + p.user_id });
    await sb.from("lp_members").update({ notified_at: new Date().toISOString() }).eq("user_id", p.user_id);
    n += r.ok;
  }
  return n;
}

// Erinnerung Stardrinks-Bestellung: Frist Mittwoch 12:00 (Zürcher Zeit).
// Jenny (Rolle «bestellung»): Di 10:00 und Mi 08:00, falls diese Woche noch keine Stardrinks-Bestellung erfasst/gesendet ist.
// Arben/Levent (admin): Mi 10:00 und 11:30, falls eine Bestellung noch auf Freigabe wartet.
function zh() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short" }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday), datum = `${p.year}-${p.month}-${p.day}`, min = (+p.hour % 24) * 60 + +p.minute;
  const mo = new Date(datum + "T12:00:00Z"); mo.setUTCDate(mo.getUTCDate() - ((dow + 6) % 7));
  return { dow, datum, min, montag: mo.toISOString().slice(0, 10) };
}
async function einmal(sb: any, key: string) {
  const { error } = await sb.from("lp_push_sent").insert({ key });
  return !error; // schon gesendet → Konflikt
}
async function erinnerung(sb: any) {
  const t = zh(), out: string[] = [];
  const faellig = (dow: number, ab: number, bis: number) => t.dow === dow && t.min >= ab && t.min < bis;
  const plan = [
    { k: "jenny-di", an: "bestellung", ok: faellig(2, 600, 1080), title: "Stardrinks-Bestellung nicht vergessen", body: "Bitte die Stardrinks-Bestellung im Bestellrechner erfassen und zur Freigabe senden. Spätestens Mittwoch 12:00 muss sie bei Stardrinks sein." },
    { k: "jenny-mi", an: "bestellung", ok: faellig(3, 480, 690), title: "Heute bis 12:00: Stardrinks-Bestellung", body: "Die Stardrinks-Bestellung ist noch nicht erfasst. Bitte jetzt im Bestellrechner eintragen und zur Freigabe senden." },
    { k: "admin-mi-1000", an: "freigabe", ok: faellig(3, 600, 690), title: "Stardrinks-Bestellung freigeben", body: "Eine Bestellung wartet auf Freigabe. Frist: heute 12:00 bei Stardrinks." },
    { k: "admin-mi-1130", an: "freigabe", ok: faellig(3, 690, 720), title: "Letzte Erinnerung: Freigabe bis 12:00", body: "Die Stardrinks-Bestellung wartet noch auf Freigabe. Bitte jetzt freigeben, damit das Mail vor 12:00 bei Stardrinks ist." },
  ].filter((x) => x.ok);
  if (!plan.length) return out;
  const { data: woche } = await sb.from("lp_records").select("details").eq("details->>art", "bestellung").gte("details->>bestelldatum", t.montag);
  const sd = (woche || []).filter((r: any) => (r.details?.lieferant === "stardrinks" || r.details?.lieferant_domain === "stardrinks.ch") && r.details?.freigabe?.status !== "abgelehnt");
  const wartet = sd.some((r: any) => ["offen", "sendet"].includes(r.details?.freigabe?.status));
  for (const x of plan) {
    if (x.an === "bestellung" && sd.length) continue;
    if (x.an === "freigabe" && !wartet) continue;
    if (!(await einmal(sb, "erinnerung-" + t.datum + "-" + x.k))) continue;
    const { data: ms } = await sb.from("lp_members").select("user_id").eq("role", x.an === "bestellung" ? "bestellung" : "admin");
    const { data: subs } = await sb.from("lp_push_subs").select("id,sub").in("user_id", (ms || []).map((m: any) => m.user_id));
    const r = await senden(sb, subs || [], { title: x.title, body: x.body, url: "./#bestellungen", tag: "erinnerung-" + x.k });
    out.push(x.k + ":" + r.ok);
  }
  return out;
}

// Wochenstart (Montag 07:30–10:00 Zürcher Zeit): jede Person mit Push bekommt einmal pro Woche ihre Zahl
// überfälliger und diese Woche fälliger Einträge (Zuständigkeit über den Vornamen, wie «Meine Aufgaben» in der Zentrale).
async function wochenstart(sb: any) {
  const t = zh();
  if (t.dow !== 1 || t.min < 450 || t.min >= 600) return 0;
  const { data: ms } = await sb.from("lp_members").select("user_id,display_name,role").in("role", ["admin", "editor"]);
  const so = new Date(t.montag + "T12:00:00Z"); so.setUTCDate(so.getUTCDate() + 6); const sonntag = so.toISOString().slice(0, 10);
  const { data: R } = await sb.from("lp_records").select("responsible,due_date,status").neq("status", "erledigt").neq("category", "event").not("due_date", "is", null).lte("due_date", sonntag);
  let n = 0;
  for (const m of ms || []) {
    const vn = String(m.display_name || "").split(/[\s@]/)[0];
    if (vn.length < 2) continue;
    if (!(await einmal(sb, "wochenstart-" + t.montag + "-" + m.user_id))) continue;
    const re = new RegExp("(^|[^\\p{L}])" + vn.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "($|[^\\p{L}])", "iu");
    const mine = (R || []).filter((r: any) => re.test(r.responsible || ""));
    const ueber = mine.filter((r: any) => r.due_date < t.datum).length, woche = mine.length - ueber;
    if (!ueber && !woche) continue;
    const { data: subs } = await sb.from("lp_push_subs").select("id,sub").eq("user_id", m.user_id);
    if (!subs?.length) continue;
    const teile = [ueber ? ueber + " überfällig" : "", woche ? woche + " diese Woche fällig" : ""].filter(Boolean).join(", ");
    const r = await senden(sb, subs, { title: "Wochenstart, " + vn, body: teile + (ueber ? ". Tippen zum Aufräumen." : ". Tippen zum Öffnen."), url: ueber ? "./#aufraeumen" : "./#uebersicht", tag: "wochenstart-" + t.montag });
    n += r.ok;
  }
  return n;
}

// Hintergrundlauf nur mit Cron-Schlüssel (steht in lp_push_config, nur für den Server lesbar) oder als angemeldetes Mitglied
async function darf(req: Request, sb: any) {
  const h = req.headers.get("x-cron-secret");
  if (h) { const { data } = await sb.from("lp_push_config").select("cron_secret").eq("id", 1).maybeSingle(); if (data?.cron_secret && h === data.cron_secret) return true; }
  const auth = req.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return false;
  const ua = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
  const { data: { user } } = await ua.auth.getUser();
  if (!user) return false;
  const { data: m } = await sb.from("lp_members").select("role").eq("user_id", user.id).maybeSingle();
  return !!m && ["admin", "editor", "partner", "viewer"].includes(m.role);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const K = await keys(sb);
  webpush.setVapidDetails("mailto:info@leportier.ch", K.public_key, K.private_key);
  const auth = req.headers.get("Authorization") || "";
  const body = await req.json().catch(() => ({}));
  if (body.action) {
    // nur angemeldete Mitglieder
    const ua = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
    const { data: { user } } = await ua.auth.getUser();
    if (!user) return json({ error: "Nicht angemeldet" }, 401);
    const { data: m } = await sb.from("lp_members").select("role,display_name").eq("user_id", user.id).maybeSingle();
    if (!m) return json({ error: "Keine Berechtigung" }, 403);
    if (body.action === "key") return json({ publicKey: K.public_key });
    if (body.action === "zugang") return json({ gemeldet: await zugang(sb) });
    if (body.action === "login") {
      // Anmeldung melden: nur bei echter Anmeldung (last_sign_in_at < 3 Min.), höchstens einmal pro 3 Min. und Person, nie die eigene
      const { data: au } = await sb.auth.admin.getUserById(user.id);
      const last = Date.parse(au?.user?.last_sign_in_at || "");
      if (!(Date.now() - last < 180e3)) return json({ gemeldet: 0 });
      if (!(await einmal(sb, "login-" + user.id + "-" + Math.floor(last / 180e3)))) return json({ gemeldet: 0 });
      const { data: an } = await sb.from("lp_members").select("user_id,display_name").eq("role", "admin").ilike("display_name", "arben%");
      const ziel = (an || []).map((a: any) => a.user_id).filter((id: string) => id !== user.id);
      if (!ziel.length) return json({ gemeldet: 0 });
      const { data: subs } = await sb.from("lp_push_subs").select("id,sub").in("user_id", ziel);
      const RL: Record<string, string> = { admin: "Admin", partner: "Partner", bestellung: "Bestellungen", viewer: "Nur lesen", editor: "Bearbeiter", pending: "noch nicht freigeschaltet" };
      const zeit = new Intl.DateTimeFormat("de-CH", { timeZone: "Europe/Zurich", hour: "2-digit", minute: "2-digit" }).format(new Date());
      const ger = String(body.geraet || "").slice(0, 20);
      const r = await senden(sb, subs || [], { title: "Anmeldung: " + (m.display_name || user.email), body: `${m.display_name || ""} (${user.email}, ${RL[m.role] || m.role}) hat sich um ${zeit} angemeldet${ger ? " – " + ger : ""}.`, url: "./#protokoll", tag: "login-" + user.id });
      return json({ gemeldet: r.ok });
    }
    if (body.action === "test") {
      const { data: subs } = await sb.from("lp_push_subs").select("id,sub").eq("user_id", user.id);
      const r = await senden(sb, subs || [], { title: "Wochenzentrale", body: "Test: Push-Mitteilungen funktionieren auf diesem Gerät, " + (m.display_name || "") + ".", url: "./#uebersicht" });
      return json(r);
    }
    return json({ error: "unbekannte Aktion" }, 400);
  }

  // --- Lauf ohne Anmeldung (Cron) ---
  if (!(await darf(req, sb))) return new Response(JSON.stringify({ error: "Nicht erlaubt" }), { status: 401, headers: { ...cors, "Content-Type": "application/json" } });
  const res: any = { neue_anfragen: 0, gesendet: 0, fehler: 0, warteschlange: 0, zugang: 0, erinnerung: [] };
  try { res.zugang = await zugang(sb); } catch (e) { console.warn("zugang", String(e)); }
  try { res.erinnerung = await erinnerung(sb); } catch (e) { console.warn("erinnerung", String(e)); }
  try { res.wochenstart = await wochenstart(sb); } catch (e) { console.warn("wochenstart", String(e)); }
  // Warteschlange (lp_push_queue, nur Server): einzelne Mitteilungen, z. B. Tests oder Hinweise
  {
    const { data: q } = await sb.from("lp_push_queue").select("*").is("sent_at", null).order("created_at").limit(20);
    if (q?.length) {
      const { data: alle } = await sb.from("lp_push_subs").select("id,sub,topics,user_id");
      for (const m of q) {
        const ziel = (alle || []).filter((s: any) => (!m.user_id || s.user_id === m.user_id) && (!m.topic || (s.topics || []).includes(m.topic)));
        const r = await senden(sb, ziel, { title: m.title, body: m.body, url: m.url, tag: "q-" + m.id });
        await sb.from("lp_push_queue").update({ sent_at: new Date().toISOString(), sent_count: r.ok }).eq("id", m.id);
        res.warteschlange += r.ok;
      }
    }
  }
  const u = Deno.env.get("HOSTPOINT_USER"), p = Deno.env.get("HOSTPOINT_PASS");
  const konten = u && p ? [{ u, p, pre: "", pf: "info" }] : [];
  const cu = Deno.env.get("CONTACT_USER"), cp = Deno.env.get("CONTACT_PASS");
  if (cu && cp) konten.push({ u: cu.trim(), p: cp, pre: "c:", pf: "contact" });
  const since = new Date(Date.now() - 2 * 864e5);
  // Thema «mails»: jedes neue Mail (ohne Werbung/Newsletter/Auto-Antworten, ohne Anfragen – die haben ein eigenes Thema)
  const { data: nb } = await sb.from("lp_members").select("user_id").eq("role", "bestellung");
  const nbs = new Set((nb || []).map((m: any) => m.user_id));
  const { data: ms0 } = await sb.from("lp_push_subs").select("id,sub,topics,user_id").contains("topics", ["mails"]);
  const mailSubs = (ms0 || []).filter((s: any) => !nbs.has(s.user_id));
  res.mails = 0;
  for (const k of konten) {
    const c = new ImapFlow({ host: Deno.env.get("HOSTPOINT_IMAP_HOST") || "imap.mail.hostpoint.ch", port: 993, secure: true, auth: { user: k.u, pass: k.p }, logger: false });
    try {
      await c.connect();
      const lock = await c.getMailboxLock("INBOX", { readOnly: true });
      try {
        const uids = ((await c.search({ since }, { uid: true })) || []) as number[];
        if (!uids.length) continue;
        const keysWanted = uids.map((x) => "mail-" + k.pre + x + "-lead");
        const { data: vorh } = await sb.from("lp_records").select("source_key").in("source_key", keysWanted);
        const have = new Set((vorh || []).map((r: any) => r.source_key));
        const msgs: any[] = [];
        for await (const m of c.fetch(uids.filter((x) => !have.has("mail-" + k.pre + x + "-lead")), { envelope: true, bodyStructure: true, uid: true }, { uid: true })) msgs.push(m);
        for (const m of msgs) {
          const e: any = m.envelope || {}, f = e.from?.[0] || {};
          if ((f.address || "").toLowerCase().endsWith("@leportier.ch")) continue;
          let snip = "";
          const pl = textPart(m.bodyStructure, "text/plain"), ht = pl ? null : textPart(m.bodyStructure, "text/html");
          if (pl || ht) { try { const { content } = await c.download(String(m.uid), (pl || ht)!, { uid: true, maxBytes: 12000 }); const ch: Uint8Array[] = []; for await (const x of content) ch.push(x as Uint8Array); const s = Buffer.concat(ch).toString("utf-8"); snip = (ht ? strip(s) : s.replace(/\s+/g, " ").trim()).slice(0, 1500); } catch (_) { /* optional */ } }
          const fundTxt = (e.subject || "") + " " + snip;
          if (FUND_DING.test(fundTxt) && FUND_TAT.test(fundTxt) && !MK.werbung.test((f.address || "") + " " + (f.name || "")) && !MK.auto.test(String(e.subject || "").trim()) && !MK.rechnung.test(String(e.subject || "")) && e.date && Date.now() - Date.parse(e.date) < 2 * 864e5) {
            if (await einmal(sb, "fund-" + k.pre + m.uid)) { try { if (await fundWeiterleiten(sb, c, k, m, e, f)) res.fund = (res.fund || 0) + 1; } catch (er) { console.warn("fund", String((er as Error)?.message ?? er)); await sb.from("lp_push_sent").delete().eq("key", "fund-" + k.pre + m.uid); } }
            continue;
          }
          const kd = kind(e.subject || "", atts(m.bodyStructure).join(" "), snip, (f.address || "") + " " + (f.name || ""));
          if (!kd && mailSubs.length && e.date && Date.now() - Date.parse(e.date) < 30 * 60e3) {
            const subj = String(e.subject || "(ohne Betreff)"), fa = (f.address || "") + " " + (f.name || "");
            const spam = MK.auto.test(subj.trim()) || MK.werbung.test(fa) || /newsletter|unsubscribe|abmelden/i.test(snip) || /wordpress|please moderate|medienmitteilung|pressemitteilung|press release/i.test(subj);
            if (!spam && (await einmal(sb, "mailpush-" + k.pre + m.uid))) {
              const r = await senden(sb, mailSubs, { title: "Neues Mail" + (k.pf === "contact" ? " (contact@)" : ""), body: (f.name || f.address || "Unbekannt") + ": " + subj.slice(0, 120), url: "./#email", tag: "mail-" + k.pre + m.uid });
              res.mails += r.ok;
            }
          }
          if (!kd) continue;
          const from = f.name || f.address, when = e.date ? iso(new Date(e.date)) : iso(new Date()), due = iso(new Date(Date.parse(when) + 3 * 864e5));
          const { error } = await sb.from("lp_records").insert({ source_key: "mail-" + k.pre + m.uid + "-lead", category: "aufgabe", title: (kd === "offerte" ? "Offerte: " : "Anfrage/Zusammenarbeit: ") + from + " – " + String(e.subject || "(ohne Betreff)").slice(0, 90), status: "offen", priority: "mittel", responsible: "Levent", due_date: due,
            notes: "Automatisch aus E-Mail erkannt (" + KINDL[kd] + "). Von " + from + " <" + (f.address || "") + "> am " + fd(when) + ".\nAuszug: " + snip.slice(0, 600) + "\nZuständig: Levent (Anfragen, Clubmiete, Offerten)" + (k.pf === "contact" ? "; eingegangen an contact@" : "") + ". Bitte prüfen und beantworten. Es wurde nichts beantwortet oder zugesagt.",
            details: { art: "mail_lead", mail_uid: k.pre + m.uid, mail_kind: kd, firma: from, postfach: k.pf } });
          if (!error) res.neue_anfragen++;
        }
      } finally { lock.release(); }
    } catch (e) { res.fehler++; console.warn("lp-notify mail", k.pf, String((e as Error)?.message ?? e)); }
    finally { await c.logout().catch(() => {}); }
  }

  // Mitteilungen für noch nicht gemeldete Einträge (nur neue, höchstens 3 Tage alt)
  const ab = new Date(Date.now() - 3 * 864e5).toISOString();
  const { data: offen } = await sb.from("lp_records").select("id,title,details,notes,source_key,created_at").gte("created_at", ab).is("details->>push_at", null).limit(50);
  // Themen-Mitteilungen (Anfragen, Mahnungen, Rechnungen) nie an Konten mit Rolle «bestellung»
  const { data: ohne } = await sb.from("lp_members").select("user_id").eq("role", "bestellung");
  const nein = new Set((ohne || []).map((m: any) => m.user_id));
  const { data: subs0 } = await sb.from("lp_push_subs").select("id,sub,topics,user_id");
  const subs = (subs0 || []).filter((s: any) => !nein.has(s.user_id));
  for (const r of offen || []) {
    const d = r.details || {};
    const topic = d.art === "mail_lead" ? "anfragen" : (String(r.source_key || "").startsWith("mailrechnung-") && d.mahnung_am) ? "mahnungen" : String(r.source_key || "").startsWith("mailrechnung-") && !d.dublette ? "rechnungen" : null;
    if (!topic) continue;
    const ziel = (subs || []).filter((s: any) => (s.topics || []).includes(topic));
    const payload = topic === "anfragen"
      ? { title: (d.mail_kind === "offerte" ? "Neue Offerte" : "Neue Anfrage") + (d.postfach === "contact" ? " (contact@)" : ""), body: String(r.title).replace(/^(Offerte|Anfrage\/Zusammenarbeit): /, ""), url: "./#aufgaben", tag: "lead-" + r.id }
      : { title: topic === "mahnungen" ? "Mahnung eingegangen" : "Neue Rechnung", body: String(r.title), url: "./#rechnungen", tag: "rech-" + r.id };
    if (ziel.length) { const s = await senden(sb, ziel, payload); res.gesendet += s.ok; }
    await sb.from("lp_records").update({ details: { ...d, push_at: new Date().toISOString() } }).eq("id", r.id);
  }
  return json(res);
});
