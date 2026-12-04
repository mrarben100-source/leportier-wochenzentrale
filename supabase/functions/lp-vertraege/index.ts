import { createClient } from "npm:@supabase/supabase-js@2";
import { ImapFlow } from "npm:imapflow@1.0.171";
import nodemailer from "npm:nodemailer@6.9.16";
import MailComposer from "npm:nodemailer@6.9.16/lib/mail-composer/index.js";
import webpush from "npm:web-push@3.6.7";
import { PDFDocument, StandardFonts, rgb } from "npm:pdf-lib@1.17.1";

// Verträge automatisch begleiten (pg_cron stündlich, ohne Anmeldung):
// 1) Fristen-Wächter: details.fristen [{datum,titel}] an Verträgen/Aufgaben → Push an die Admins 30, 7, 1 und 0 Tage vorher (08–20 Uhr).
// 2) Wiederkehrende Rechnungen: details.rechnungsplan an Verträgen → am Stichtag wird die Rechnung als PDF erstellt und wartet
//    auf Freigabe (details.rechnung_freigabe.status 'offen'). Gesendet wird NUR nach Klick «Freigeben & senden» (Admin).
//    Nach dem Senden bleibt die Rechnung «offen»; als bezahlt gilt sie erst, wenn der Eingang auf der Bank gefunden wird (3).
// 3) Zahlungseingänge: Gutschriften in lp_bank_tx werden offenen Kundenrechnungen zugeordnet (Rechnungsnummer im Text,
//    oder gleicher Betrag + Kundenname). Erst dann Status «erledigt».
// 4) Antworten: Mails in info@/contact@ von Absendern aus details.kontakte → Notiz am Vertrag + Push.
// Mit Anmeldung (nur Admin): vorschau, setzen (PO/Empfänger), freigeben, verwerfen.
const cors = { "Access-Control-Allow-Origin": "https://mrarben100-source.github.io", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const IBAN = "CH68 0630 0507 6413 4090 7";
const iso = (d: Date) => d.toISOString().slice(0, 10), fd = (s: string) => s ? s.split("-").reverse().join(".") : "";
const addD = (s: string, n: number) => iso(new Date(Date.parse(s + "T12:00:00Z") + n * 864e5));
const chf = (n: number) => n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, "'");
const tage = (a: string, b: string) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 864e5);
function zh() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { datum: `${p.year}-${p.month}-${p.day}`, std: +p.hour % 24 };
}
async function einmal(sb: any, key: string) { const { error } = await sb.from("lp_push_sent").insert({ key }); return !error; }
async function adminSubs(sb: any) {
  const { data: a } = await sb.from("lp_members").select("user_id").eq("role", "admin");
  const { data: s } = await sb.from("lp_push_subs").select("id,sub").in("user_id", (a || []).map((x: any) => x.user_id));
  return s || [];
}
async function push(sb: any, payload: any) {
  let ok = 0;
  for (const s of await adminSubs(sb)) {
    try { await webpush.sendNotification(s.sub, JSON.stringify(payload), { TTL: 86400, urgency: "high" }); ok++; }
    catch (e: any) { if (e?.statusCode === 404 || e?.statusCode === 410) await sb.from("lp_push_subs").delete().eq("id", s.id); }
  }
  return ok;
}

/* ---------- 1) Fristen ---------- */
async function fristen(sb: any) {
  const t = zh();
  if (t.std < 8 || t.std >= 20) return [];
  const { data } = await sb.from("lp_records").select("id,title,status,details").not("details->fristen", "is", null);
  const fällig: string[] = [];
  for (const r of data || []) {
    for (const f of r.details?.fristen || []) {
      if (f.erledigt) continue;
      const d = tage(t.datum, f.datum);
      if (d < 0 || d > 30) continue;
      const stufe = d === 0 ? 0 : d <= 1 ? 1 : d <= 7 ? 7 : 30;
      if (!(await einmal(sb, `frist-${r.id}-${f.datum}-${stufe}`))) continue;
      fällig.push(`${d === 0 ? "HEUTE" : d === 1 ? "morgen" : "in " + d + " Tagen"} (${fd(f.datum)}): ${f.titel}`);
    }
  }
  if (fällig.length) await push(sb, { title: fällig.length === 1 ? "Vertragsfrist" : fällig.length + " Vertragsfristen", body: fällig.join("\n").slice(0, 900), url: "./#uebersicht", tag: "fristen-" + t.datum });
  return fällig;
}

/* ---------- 2) Rechnungen ---------- */
async function nextNr(sb: any, jahr: string) {
  const { data } = await sb.from("lp_records").select("details,title,source_key").or(`details->>rechnung_nr.like.PV-${jahr}-%,title.ilike.%PV-${jahr}-%,source_key.ilike.%PV-${jahr}-%`);
  let mx = 0;
  for (const r of data || []) for (const m of JSON.stringify(r).matchAll(new RegExp(`PV-${jahr}-(\\d{3})`, "g"))) mx = Math.max(mx, +m[1]);
  return `PV-${jahr}-${String(mx + 1).padStart(3, "0")}`;
}
async function pdf(rf: any, datum: string) {
  const doc = await PDFDocument.create(), pg = doc.addPage([595.28, 841.89]);
  const F = await doc.embedFont(StandardFonts.Helvetica), B = await doc.embedFont(StandardFonts.HelveticaBold);
  const tx = (s: string, x: number, y: number, o: any = {}) => pg.drawText(s, { x, y, size: o.size || 10, font: o.bold ? B : F, color: o.grey ? rgb(0.4, 0.4, 0.4) : rgb(0, 0, 0) });
  const rx = (s: string, x: number, y: number, o: any = {}) => tx(s, x - (o.bold ? B : F).widthOfTextAtSize(s, o.size || 10), y, o);
  let y = 790;
  ["PrimeVibes GmbH", "Club Le Portier N° 35", "Aarbergergasse 35", "3011 Bern", "UID/MWST: CHE-203.631.646 MWST"].forEach((l, i) => { tx(l, 50, y, { bold: i === 0, size: i === 0 ? 12 : 10 }); y -= 14; });
  y = 690;
  tx("Rechnung an:", 50, y, { grey: true });
  rf.kunde.zeilen.forEach((l: string, i: number) => tx(l, 50, y - 16 - i * 14, { bold: i === 0 }));
  tx("RECHNUNG", 330, y, { bold: true, size: 16 });
  const due = addD(datum, rf.frist_tage || 30);
  const meta: [string, string][] = [["Rechnungsnummer:", rf.nr], ["Rechnungsdatum:", fd(datum)], ["Leistungsdatum:", fd(rf.leistungsdatum || datum)]];
  if (rf.po) meta.push(["PO-Nummer:", rf.po + (rf.posten.pos ? ", Pos. " + rf.posten.pos : "")]);
  if (rf.lieferanten_nr) meta.push([rf.lieferanten_nr_label || "Lieferanten-Nr.:", rf.lieferanten_nr]);
  meta.push(["Zahlungsfrist:", `${rf.frist_tage || 30} Tage netto (${fd(due)})`]);
  meta.forEach(([a, b], i) => { tx(a, 330, y - 22 - i * 14, { size: 9 }); tx(b, 440, y - 22 - i * 14, { size: 9 }); });
  y = 540;
  pg.drawLine({ start: { x: 50, y: y + 14 }, end: { x: 545, y: y + 14 }, thickness: 0.6 });
  tx("Pos.", 50, y, { bold: true, size: 9 }); tx("Beschreibung", 90, y, { bold: true, size: 9 }); rx("Menge", 380, y, { bold: true, size: 9 }); rx("Einzelpreis", 465, y, { bold: true, size: 9 }); rx("Total CHF", 545, y, { bold: true, size: 9 });
  y -= 20;
  const b = +rf.posten.betrag;
  tx(String(rf.posten.pos || "1"), 50, y); tx(rf.posten.titel, 90, y, { bold: true }); rx("1 LE", 380, y); rx(chf(b), 465, y); rx(chf(b), 545, y);
  String(rf.posten.text || "").split("\n").forEach((l: string, i: number) => tx(l, 90, y - 14 - i * 13, { size: 9, grey: true }));
  y -= 90;
  const netto = Math.round(b / 1.081 * 100) / 100, mw = Math.round((b - netto) * 100) / 100;
  pg.drawLine({ start: { x: 330, y: y + 14 }, end: { x: 545, y: y + 14 }, thickness: 0.6 });
  tx("Total exkl. MWST", 330, y); rx(chf(netto), 545, y);
  tx("MWST 8.1 %", 330, y - 15); rx(chf(mw), 545, y - 15);
  tx("Total inkl. MWST (CHF)", 330, y - 34, { bold: true }); rx(chf(b), 545, y - 34, { bold: true });
  y -= 90;
  tx("Zahlungsinformationen", 50, y, { bold: true });
  ["Bank: Valiant Bank AG", "Kontoinhaber: PrimeVibes GmbH, Aarbergergasse 35, 3011 Bern", "IBAN: " + IBAN, "Vermerk: " + rf.nr + (rf.po ? " / PO " + rf.po : "")].forEach((l, i) => tx(l, 50, y - 16 - i * 14));
  tx(rf.dank || "Besten Dank für die Partnerschaft.", 50, y - 90);
  const fz = "PrimeVibes GmbH · Aarbergergasse 35 · 3011 Bern · CHE-203.631.646 MWST · info@leportier.ch";
  tx(fz, (595.28 - F.widthOfTextAtSize(fz, 8)) / 2, 40, { size: 8, grey: true });
  return { bytes: await doc.save(), due };
}
function mailText(rf: any, due: string) {
  return `Guten Tag\n\nIm Anhang erhalten Sie unsere Rechnung ${rf.nr} über CHF ${chf(+rf.posten.betrag)} inkl. MWST (${rf.posten.titel}${rf.po ? ", PO " + rf.po : ""}).\n\nZahlbar bis ${fd(due)} auf IBAN ${IBAN} (Valiant Bank AG, PrimeVibes GmbH), Vermerk ${rf.nr}.\n\nBesten Dank und freundliche Grüsse\nArben Iljazi\nPrimeVibes GmbH – Le Portier N° 35\nAarbergergasse 35, 3011 Bern\ninfo@leportier.ch\n`;
}
// gleicher Dateiname im Archiv und im Mail-Anhang → lp-mailrechnungen erkennt die gesendete Rechnung als «schon im Archiv» (keine Dublette)
const fname = (rf: any) => `Rechnung_${rf.nr}_${String(rf.kunde?.kurz || "Kunde").replace(/[^\w-]+/g, "_")}.pdf`;
async function ablegen(sb: any, rec: any, rf: any, datum: string) {
  const { bytes, due } = await pdf(rf, datum);
  const path = `kundenrechnungen/auto-${rf.nr}.pdf`;
  const up = await sb.storage.from("lp-dokumente").upload(path, bytes, { upsert: true, contentType: "application/pdf" });
  if (up.error) throw new Error("PDF speichern: " + up.error.message);
  await sb.from("lp_documents").upsert({ library_file_id: "libfile_auto_" + rf.nr, file_name: fname(rf), category: "Kundenrechnungen", size_bytes: bytes.length, storage_path: path, record_id: rec.id, doc_date: datum, modified_on: datum, notes: "Automatisch erstellt (Rechnungsplan)" }, { onConflict: "library_file_id" });
  return { path, due, bytes };
}
async function rechnungen(sb: any) {
  const heute = zh().datum, out: string[] = [];
  const { data } = await sb.from("lp_records").select("id,title,source_key,details").not("details->rechnungsplan", "is", null);
  for (const v of data || []) {
    const P = v.details.rechnungsplan;
    for (const j of [+heute.slice(0, 4) - 1, +heute.slice(0, 4)]) {
      for (const p of P.posten || []) {
        const stichtag = `${j}-${p.tag}`;
        if (j < (p.ab_jahr || 0) || (P.bis && stichtag > P.bis) || stichtag > heute || tage(stichtag, heute) > 45) continue;
        const key = `autorechnung-${v.source_key}-${stichtag}`;
        const { data: ex } = await sb.from("lp_records").select("id").eq("source_key", key).maybeSingle();
        if (ex) continue;
        const nr = await nextNr(sb, heute.slice(0, 4));
        const posten = { ...p, text: String(p.text || "").replaceAll("{J}", String(j)), titel: String(p.titel).replaceAll("{J}", String(j)) };
        const rf = { nr, kunde: P.kunde, an: P.an || "", cc: P.cc || [], po: P.po_pflicht ? "" : (P.po || ""), po_pflicht: !!P.po_pflicht, frist_tage: P.frist_tage || 30, lieferanten_nr: P.lieferanten_nr, lieferanten_nr_label: P.lieferanten_nr_label, leistungsdatum: stichtag, posten, vertrag_id: v.id, status: "offen", erstellt_am: new Date().toISOString() };
        const { data: rec, error } = await sb.from("lp_records").insert({ source_key: key, category: "zahlung", status: "wartet", priority: "hoch", responsible: "Arben", amount_chf: +p.betrag, due_date: heute, title: `Kundenrechnung ${P.kunde.kurz} – ${nr} (zur Freigabe)`,
          notes: `Automatisch erstellt am ${fd(heute)} aus dem Rechnungsplan «${v.title}». Wartet auf Freigabe – es wurde noch nichts gesendet.${rf.po_pflicht ? " PO-Nummer fehlt noch (bei " + P.kunde.kurz + " anfragen und eintragen)." : ""}${rf.an ? "" : " Empfänger-Mail fehlt noch."}`,
          details: { art: "kundenrechnung", firma: P.kunde.name, rechnung_nr: nr, quelle: "Rechnungsplan", rechnung_freigabe: rf } }).select("*").single();
        if (error) { console.warn("rechnung", error.message); continue; }
        try { await ablegen(sb, rec, rf, heute); } catch (e) { console.warn(String(e)); }
        out.push(nr + " " + P.kunde.kurz);
        await push(sb, { title: "Rechnung bereit zur Freigabe", body: `${P.kunde.kurz}: ${nr} über CHF ${chf(+p.betrag)}.${rf.po_pflicht ? " PO-Nummer noch eintragen." : ""} Tippen zum Prüfen und Senden.`, url: "./#uebersicht", tag: "rech-frei-" + rec.id });
      }
    }
  }
  return out;
}

/* ---------- 3) Zahlungseingänge ---------- */
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
async function eingaenge(sb: any) {
  const out: string[] = [];
  const { data: kr } = await sb.from("lp_records").select("id,title,amount_chf,status,notes,details,created_at").eq("details->>art", "kundenrechnung").neq("status", "erledigt");
  const offen = (kr || []).filter((r: any) => r.amount_chf != null && r.details?.rechnung_freigabe?.status !== "offen" && r.details?.rechnung_freigabe?.status !== "verworfen");
  if (!offen.length) return out;
  const { data: tx } = await sb.from("lp_bank_tx").select("id,booking_date,description,amount_chf").gt("amount_chf", 0).is("record_id", null).gte("booking_date", iso(new Date(Date.now() - 400 * 864e5)));
  const used = new Set<string>();
  for (const t of tx || []) {
    const d = norm(t.description || ""), amt = +t.amount_chf, nrs = d.match(/pv-\d{4}-\d{3}/g) || [];
    const ab = (r: any) => addD((r.details?.rechnung_freigabe?.rechnungsdatum || r.created_at || "2000-01-01").slice(0, 10), -5);
    const frei = offen.filter((r: any) => !used.has(r.id) && t.booking_date >= ab(r) && (!nrs.length || nrs.includes(norm(r.details?.rechnung_nr || "-"))));
    let c = frei.filter((r: any) => r.details?.rechnung_nr && d.includes(norm(r.details.rechnung_nr)));
    if (c.length !== 1) c = frei.filter((r: any) => Math.abs(+r.amount_chf - amt) < 0.005 && norm(r.details?.firma || "").split(/[^a-z0-9]+/).filter((w: string) => w.length >= 3 && !["gmbh", "swiss", "schweiz", "international"].includes(w)).some((w: string) => d.includes(w)));
    if (c.length !== 1) continue;
    const r = c[0];
    const u = await sb.from("lp_bank_tx").update({ record_id: r.id, review_state: "ok" }).eq("id", t.id).is("record_id", null).select("id");
    if (!u.data?.length) continue;
    const bez = +amt + (await sb.from("lp_bank_tx").select("amount_chf").eq("record_id", r.id).neq("id", t.id)).data?.reduce((s: number, x: any) => s + +x.amount_chf, 0);
    const ganz = bez >= +r.amount_chf - 0.05;
    await sb.from("lp_records").update({ status: ganz ? "erledigt" : r.status, confirmed_on: ganz ? t.booking_date : null, notes: (r.notes || "") + `\nZahlungseingang laut Bank am ${fd(t.booking_date)}: CHF ${chf(amt)}${ganz ? " – Rechnung bezahlt." : " (Teilzahlung)."}` }).eq("id", r.id);
    used.add(r.id);
    out.push(`${r.details?.rechnung_nr || r.title} CHF ${chf(amt)}`);
    await push(sb, { title: "Zahlung eingegangen 💰", body: `${r.details?.firma || r.title}: CHF ${chf(amt)} am ${fd(t.booking_date)}${ganz ? " – Rechnung " + (r.details?.rechnung_nr || "") + " ist bezahlt." : " (Teilzahlung)."}`, url: "./#rechnungen", tag: "eingang-" + t.id });
  }
  return out;
}

/* ---------- 4) Antworten zu Verträgen ---------- */
async function antworten(sb: any) {
  const out: string[] = [];
  const { data: V } = await sb.from("lp_records").select("id,title,notes,details").not("details->kontakte", "is", null);
  if (!V?.length) return out;
  const konten: any[] = [];
  const u = Deno.env.get("HOSTPOINT_USER"), p = Deno.env.get("HOSTPOINT_PASS"); if (u && p) konten.push({ u, p, pre: "", pf: "info@" });
  const cu = Deno.env.get("CONTACT_USER"), cp = Deno.env.get("CONTACT_PASS"); if (cu && cp) konten.push({ u: cu.trim(), p: cp, pre: "c:", pf: "contact@" });
  const since = new Date(Date.now() - 3 * 864e5);
  for (const k of konten) {
    const c = new ImapFlow({ host: "imap.mail.hostpoint.ch", port: 993, secure: true, auth: { user: k.u, pass: k.p }, logger: false });
    try {
      await c.connect();
      const lock = await c.getMailboxLock("INBOX", { readOnly: true });
      try {
        const uids = ((await c.search({ since }, { uid: true })) || []) as number[];
        if (!uids.length) continue;
        for await (const m of c.fetch(uids, { envelope: true, bodyStructure: true, uid: true }, { uid: true })) {
          const f = m.envelope?.from?.[0] || {}, von = String(f.address || "").toLowerCase(), subj = String(m.envelope?.subject || "");
          const names: string[] = []; (function w(n: any) { if (!n) return; const x = n.dispositionParameters?.filename || n.parameters?.name; if (x) names.push(x); (n.childNodes || []).forEach(w); })(m.bodyStructure);
          for (const v of V) {
            const K = v.details.kontakte;
            const kont: string[] = Array.isArray(K) ? K : K.absender || [];
            if (!kont.some((x: string) => von.endsWith(x.toLowerCase()))) continue;
            const reply = /^(aw|re|wg|fw|fwd)\s*:/i.test(subj.trim());
            if (!Array.isArray(K) && K.nur_wenn && !new RegExp(K.nur_wenn, "i").test(subj + " " + names.join(" "))) continue;
            if (!reply && /rechnung|invoice|facture|mahnung|auftragsbest|lieferschein|bestellung|newsletter/i.test(subj) && Array.isArray(K)) continue;
            if (!(await einmal(sb, `vmail-${k.pre}${m.uid}-${v.id}`))) continue;
            const datum = m.envelope?.date ? iso(new Date(m.envelope.date)) : iso(new Date());
            const eintrag = { datum, von: (f.name ? f.name + " " : "") + "<" + von + ">", betreff: subj.slice(0, 200), anhaenge: names.slice(0, 8), postfach: k.pf, uid: k.pre + m.uid };
            const { data: cur } = await sb.from("lp_records").select("notes,details").eq("id", v.id).single();
            const det = { ...cur.details, antworten: [eintrag, ...(cur.details.antworten || [])].slice(0, 30) };
            await sb.from("lp_records").update({ details: det, notes: (cur.notes || "") + `\n${fd(datum)}: Mail von ${f.name || von} (${k.pf}): «${subj.slice(0, 120)}»${names.length ? " – Anhang: " + names.slice(0, 4).join(", ") : ""}. Automatisch zugeordnet, bitte lesen.` }).eq("id", v.id);
            out.push(v.title + ": " + subj);
            await push(sb, { title: (!Array.isArray(K) && K.push_titel) || "Antwort zu Vertrag", body: `${String(v.title).slice(0, 60)} – ${f.name || von}: ${subj.slice(0, 120)}${names.length ? " 📎" : ""}`, url: "./#email", tag: "vmail-" + k.pre + m.uid });
          }
        }
      } finally { lock.release(); }
    } catch (e) { console.warn("antworten", k.pf, String((e as Error)?.message ?? e)); }
    finally { await c.logout().catch(() => {}); }
  }
  return out;
}

/* ---------- Server ---------- */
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
  const { data: K } = await sb.from("lp_push_config").select("public_key,private_key").eq("id", 1).single();
  webpush.setVapidDetails("mailto:info@leportier.ch", K.public_key, K.private_key);
  const body = await req.json().catch(() => ({}));
  if (!body.action) {
    if (!(await darf(req, sb))) return new Response(JSON.stringify({ error: "Nicht erlaubt" }), { status: 401, headers: { ...cors, "Content-Type": "application/json" } });
    const res: any = {};
    for (const [n, f] of [["rechnungen", rechnungen], ["eingaenge", eingaenge], ["fristen", fristen], ["antworten", antworten]] as const) {
      try { res[n] = await (f as any)(sb); } catch (e) { res[n] = "Fehler: " + String((e as Error)?.message ?? e); }
    }
    return json(res);
  }
  // Aktionen: nur Admins
  const ua = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") || "" } } });
  const { data: { user } } = await ua.auth.getUser();
  if (!user) return json({ error: "Nicht angemeldet" }, 401);
  const { data: me } = await sb.from("lp_members").select("role,display_name").eq("user_id", user.id).maybeSingle();
  if (me?.role !== "admin") return json({ error: "Nur Administratoren können Rechnungen freigeben" }, 403);
  const name = me.display_name || user.email;
  const { data: rec } = await sb.from("lp_records").select("*").eq("id", body.id).maybeSingle();
  const rf = rec?.details?.rechnung_freigabe;
  if (!rf) return json({ error: "Rechnung nicht gefunden" }, 404);
  const heute = zh().datum;
  const fehlt = () => [!rf.an && "Empfänger-Mail", rf.po_pflicht && !rf.po && "PO-Nummer"].filter(Boolean);
  if (body.action === "vorschau") {
    const { data: s } = await sb.storage.from("lp-dokumente").createSignedUrl(`kundenrechnungen/auto-${rf.nr}.pdf`, 600);
    return json({ pdf: s?.signedUrl, an: rf.an, cc: rf.cc, po: rf.po, po_pflicht: rf.po_pflicht, nr: rf.nr, betrag: rf.posten.betrag, status: rf.status, fehlt: fehlt(), betreff: `Rechnung ${rf.nr} – PrimeVibes GmbH / Le Portier N° 35`, text: mailText(rf, addD(heute, rf.frist_tage || 30)) });
  }
  if (rf.status !== "offen") return json({ error: "Diese Rechnung ist nicht mehr offen (" + rf.status + ")" }, 409);
  if (body.action === "setzen") {
    const n = { ...rf };
    if (body.po != null) n.po = String(body.po).trim().slice(0, 40);
    if (body.an != null) { const a = String(body.an).trim(); if (a && !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(a)) return json({ error: "Mailadresse ungültig" }, 400); n.an = a; }
    if (body.cc != null) n.cc = String(body.cc).split(/[,;\s]+/).filter((x: string) => /@/.test(x));
    await ablegen(sb, rec, n, heute);
    await sb.from("lp_records").update({ details: { ...rec.details, po: n.po || rec.details.po, rechnung_freigabe: n } }).eq("id", rec.id);
    return json({ ok: true, fehlt: [!n.an && "Empfänger-Mail", n.po_pflicht && !n.po && "PO-Nummer"].filter(Boolean) });
  }
  if (body.action === "verwerfen") {
    await sb.from("lp_records").update({ status: "erledigt", title: rec.title.replace("(zur Freigabe)", "(verworfen)"), amount_chf: null, notes: (rec.notes || "") + `\nVerworfen von ${name} am ${fd(heute)} – nicht gesendet. Nummer ${rf.nr} wird nicht verwendet.`, details: { ...rec.details, rechnung_freigabe: { ...rf, status: "verworfen", von: name, am: new Date().toISOString() } } }).eq("id", rec.id);
    return json({ ok: true });
  }
  if (body.action !== "freigeben") return json({ error: "unbekannte Aktion" }, 400);
  if (fehlt().length) return json({ error: "Es fehlt noch: " + fehlt().join(", ") }, 400);
  // sperren gegen doppeltes Senden
  const { data: lk } = await sb.from("lp_records").update({ details: { ...rec.details, rechnung_freigabe: { ...rf, status: "sendet" } } }).eq("id", rec.id).eq("updated_at", rec.updated_at).select("id");
  if (!lk?.length) return json({ error: "Inzwischen geändert, bitte neu laden" }, 409);
  const u = Deno.env.get("HOSTPOINT_USER")!, p = Deno.env.get("HOSTPOINT_PASS")!;
  let raw: Uint8Array, due: string;
  try {
    const a = await ablegen(sb, rec, rf, heute); due = a.due; // Rechnungsdatum = Tag der Freigabe
    const opts = { from: { name: "Le Portier N° 35", address: u }, to: rf.an, cc: rf.cc?.length ? rf.cc : undefined, subject: `Rechnung ${rf.nr} – PrimeVibes GmbH / Le Portier N° 35`, text: mailText(rf, due), date: new Date(), attachments: [{ filename: fname(rf), content: a.bytes, contentType: "application/pdf" }] };
    raw = await new Promise<Uint8Array>((ok, no) => new (MailComposer as any)(opts).compile().build((e: any, b: Uint8Array) => e ? no(e) : ok(b)));
    const tr = nodemailer.createTransport({ host: "asmtp.mail.hostpoint.ch", port: 465, secure: true, auth: { user: u, pass: p } });
    await tr.sendMail({ envelope: { from: u, to: [rf.an, ...(rf.cc || [])] }, raw });
  } catch (e) {
    await sb.from("lp_records").update({ details: { ...rec.details, rechnung_freigabe: { ...rf, status: "offen" } } }).eq("id", rec.id);
    return json({ error: "Nicht gesendet: " + String((e as Error)?.message ?? e).slice(0, 200) }, 502);
  }
  let kopie = false;
  try {
    const c = new ImapFlow({ host: "imap.mail.hostpoint.ch", port: 993, secure: true, auth: { user: u, pass: p }, logger: false });
    await c.connect(); await c.append("Sent", raw, ["\\Seen"]); kopie = true; await c.logout();
  } catch (e) { console.warn("Kopie Gesendet", String(e)); }
  // Gesendet ≠ bezahlt: Status «offen» bis der Eingang auf der Bank gefunden wird
  await sb.from("lp_records").update({ status: "offen", priority: "mittel", due_date: due, title: rec.title.replace(" (zur Freigabe)", ""), evidence: "Rechnung per Mail an " + rf.an,
    notes: (rec.notes || "") + `\nFreigegeben von ${name} am ${fd(heute)} und per Mail an ${rf.an}${rf.cc?.length ? " (Kopie " + rf.cc.join(", ") + ")" : ""} gesendet. Zahlung bis ${fd(due)} erwartet; als bezahlt gilt sie erst, wenn der Eingang auf der Bank erscheint.`,
    details: { ...rec.details, po: rf.po || rec.details.po, rechnung_freigabe: { ...rf, status: "gesendet", von: name, am: new Date().toISOString(), rechnungsdatum: heute, kopie_gesendet: kopie } } }).eq("id", rec.id);
  return json({ ok: true, an: rf.an, kopie, faellig: due });
});
