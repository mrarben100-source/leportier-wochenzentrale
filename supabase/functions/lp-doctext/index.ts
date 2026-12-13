import { createClient } from "npm:@supabase/supabase-js@2";
import { extractText, getDocumentProxy } from "npm:unpdf@0.12.1";
import * as XLSX from "npm:xlsx@0.18.5";

// Liest den Text noch nicht gelesener Dokumente im Archiv (PDF, Excel, CSV) serverseitig aus und
// speichert ihn in lp_documents.content_text, damit Abgleiche ohne geöffneten Browser funktionieren.
// Sicherheit: nimmt keine Eingaben an und gibt keine Inhalte zurück – nur Zähler. Wird alle 5 Minuten
// von pg_cron aufgerufen; ein zusätzlicher Aufruf kann nichts anderes tun, als dieselbe Arbeit zu erledigen.
const MAX = 600000, BATCH = 15, MAXBYTES = 15 * 1024 * 1024;

function kind(b: Uint8Array, name: string) {
  const h = String.fromCharCode(...b.slice(0, 5));
  if (h.startsWith("%PDF")) return "pdf";
  if (h.startsWith("PK")) return /\.docx$/i.test(name) ? "other" : "xlsx";
  if (b[0] === 0xff && b[1] === 0xd8 || h.startsWith("\x89PNG")) return "image";
  if (/\.(csv|txt)$/i.test(name)) return "text";
  const sample = b.slice(0, 2000); let bad = 0; for (const c of sample) if (c < 9 || (c > 13 && c < 32)) bad++;
  return bad < sample.length * 0.02 ? "text" : "other";
}

// BF-POS-Tagesabschluss (PDF «Tagesabschluss · alle Terminals») erkennen und in Kassenwerte umsetzen
const MON: Record<string, string> = { januar: "01", februar: "02", "märz": "03", april: "04", mai: "05", juni: "06", juli: "07", august: "08", september: "09", oktober: "10", november: "11", dezember: "12" };
const amt = (s: string) => parseFloat(s.replace(/['’\s]/g, "").replace(",", "."));
function parsePos(t: string) {
  if (!/Tagesabschluss/i.test(t) || !/Umsatz \(Netto\)/i.test(t)) return null;
  // Einzelterminal-PDF: «Zeitraum: 12.12.2026, 05:00:00 – 13.12.2026, 05:00:00» → Geschäftstag = Ende − 12 h
  const zt = t.match(/Zeitraum:?\s*(\d{1,2})\.(\d{1,2})\.(\d{4}),?\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*[–-]\s*(\d{1,2})\.(\d{1,2})\.(\d{4}),?\s*(\d{1,2}):(\d{2})/i);
  const termNr = t.match(/Terminal\s+([A-Z0-9-]{6,})/)?.[1], abNr = t.match(/Abschluss\s*#\s*(\d+)/i)?.[1];
  if (zt && termNr && abNr) {
    const g = new Date(Date.UTC(+zt[8], +zt[7] - 1, +zt[6], +zt[9], +zt[10]) - 12 * 3600e3).toISOString().slice(0, 10);
    const K = parseSumme(t);
    if (!K) return null;
    return { ...K, quelle: "bfpos-pdf", datum: g, terminal: "nexgo N6 (" + termNr + ")", abschluss: +abNr,
      zeitraum: `${zt[1]}.${zt[2]}. ${zt[4]}:${zt[5]} – ${zt[6]}.${zt[7]}. ${zt[9]}:${zt[10]}` };
  }
  const dm = t.match(/(\d{1,2})\.\s*(Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)\s+(\d{4})/i);
  if (!dm) return null;
  let datum = `${dm[3]}-${MON[dm[2].toLowerCase()]}-${dm[1].padStart(2, "0")}`;
  // Geschäftstag: Die Abrechnung kommt meist um ca. 05:00 am Morgen nach dem Event. Ist sie am selben Tag
  // vor 12:00 erstellt, gehört sie zum Vorabend (Freitagnacht bis Samstagmorgen = Freitag).
  const er = t.match(/Erstellt:?\s*(\d{1,2})\.(\d{1,2})\.(\d{4}),?\s*(\d{1,2}):(\d{2})/i);
  if (er && `${er[3]}-${er[2].padStart(2, "0")}-${er[1].padStart(2, "0")}` === datum && +er[4] < 12) {
    const v = new Date(datum + "T12:00:00Z"); v.setUTCDate(v.getUTCDate() - 1); datum = v.toISOString().slice(0, 10);
  }
  const S = parseSumme(t);
  if (!S) return null;
  const zr = t.match(/(\d{1,2}:\d{2})\s*[–-]\s*(\d{1,2}:\d{2})/);
  return { ...S, quelle: "bfpos-pdf", datum, terminal: "alle Terminals (PDF)", abschluss: datum.slice(8) + "." + datum.slice(5, 7) + ".", zeitraum: zr ? zr[1] + "–" + zr[2] : null };
}
function parseSumme(t: string) {
  const val = (label: RegExp) => { const m = t.match(new RegExp(label.source + "\\s*\\n?\\s*CHF\\s*([\\d'’.,]+)", "i")); return m ? amt(m[1]) : null; };
  let netto = val(/Umsatz \(Netto\)/), tg = val(/Trinkgeld/), brutto = val(/Total \(Brutto\)/);
  // Foto-Layout: Überschriften in einer Zeile, Werte in der nächsten («CHF 876.00 CHF 12.50 CHF 888.50 61»)
  const row = t.match(/Umsatz \(Netto\)[^\n]*Total \(Brutto\)[^\n]*\n\s*CHF\s*([\d'’.,]+)\s+CHF\s*([\d'’.,]+)\s+CHF\s*([\d'’.,]+)(?:\s+(\d+))?/i);
  if (row) { netto = amt(row[1]); tg = amt(row[2]); brutto = amt(row[3]); }
  if (netto == null) return null;
  // Zahlungsmethoden: «CARD 106 CHF 1698.00 CHF 34.75 CHF 1732.75»
  const sec = t.split(/Nach Zahlungsmethode|Zahlungsmethoden/i)[1]?.split(/Nach Mitarbeiter|Top Produkte|Total \d/i)[0] ?? "";
  let bar = 0, unbar = 0, sonst = 0;
  for (const m of sec.matchAll(/([A-ZÄÖÜa-zäöü_ ]+?)\s+(\d+)\s+CHF\s*([\d'’.,]+)\s+CHF\s*([\d'’.,]+)\s+CHF\s*([\d'’.,]+)/g)) {
    const meth = m[1].trim().toUpperCase(), u = amt(m[3]);
    if (/^(BAR|CASH)/.test(meth)) bar += u; else if (/CARD|KARTE|DEBIT|CREDIT|MAESTRO|VISA|MASTER/.test(meth)) unbar += u; else sonst += u;
  }
  if (Math.abs(bar + unbar + sonst - netto) > 0.05) { unbar = netto - bar - sonst; }
  const belege = row?.[4] ? +row[4] : +(t.match(/Belege\s*\n?\s*(\d+)/i)?.[1] ?? 0);
  return { bar: Math.round(bar * 100) / 100, unbar: Math.round(unbar * 100) / 100, sonstige: Math.round(sonst * 100) / 100, netto, trinkgeld: tg ?? 0, brutto: brutto ?? netto + (tg ?? 0), belege, produkte: [] as any[], methoden: [] as any[], mwst: [] as any[], ok: true };
}
async function posToEvent(sb: any, d: any, t: string) {
  const K = parsePos(t);
  if (!K) {
    // Kein bekanntes Tagesabschluss-Format: bei Event-Belegen einen Hinweis mit dem erkannten Text hinterlassen
    if (!d.record_id || d.category !== "Eventabrechnungen") return null;
    const { data: ev } = await sb.from("lp_records").select("id,category,notes").eq("id", d.record_id).maybeSingle();
    if (ev?.category !== "event" || (ev.notes || "").includes("«" + d.file_name + "»")) return null;
    const auszug = t.replace(/\s+/g, " ").trim().slice(0, 400);
    await sb.from("lp_records").update({ notes: (ev.notes || "") + `\nBELEG ${new Date().toISOString().slice(0, 10)} «${d.file_name}»: gelesen, aber kein Tagesabschluss-Format erkannt – Beträge bitte prüfen. Erkannter Text: ${auszug}` }).eq("id", ev.id);
    return "Hinweis im Event";
  }
  let ev: any = null;
  if (d.record_id) { const { data } = await sb.from("lp_records").select("id,category,title,details,notes,due_date").eq("id", d.record_id).maybeSingle(); if (data?.category === "event") ev = data; }
  if (!ev) { const { data } = await sb.from("lp_records").select("id,category,title,details,notes,due_date").eq("category", "event").eq("due_date", K.datum); 
    // mehrere Events am Tag: das Abend-/Nacht-Event (späteste Uhrzeit im Titel) nehmen
    const evT = (r: any) => { const m = (r.title || "").match(/(\d{1,2}):(\d{2})/); if (!m) return 20; const h = +m[1]; return h < 6 ? h + 24 : h; };
    const L = (data ?? []).sort((x: any, y: any) => evT(y) - evT(x));
    if (!L.length) return "kein Event am " + K.datum; ev = L[0]; }
  const sameDay = (await sb.from("lp_records").select("id", { count: "exact", head: true }).eq("category", "event").eq("due_date", K.datum)).count ?? 1;
  const det = { ...(ev.details || {}) }, alt: any[] = det.kassen || [];
  if (typeof K.abschluss === "number" && alt.some((k) => +k.abschluss === K.abschluss && k.doc !== d.library_file_id)) return "Abschluss #" + K.abschluss + " schon erfasst";
  // Werte aus genau diesem Dokument ersetzen, andere Kassenabschlüsse bleiben
  const rest = alt.filter((k) => k.doc !== d.library_file_id && !(k.quelle === "bfpos-pdf" && k.datum === K.datum && !k.doc && k.terminal === K.terminal));
  det.kassen = [...rest, { ...K, doc: d.library_file_id }];
  const hinweis = `\nKASSE ${new Date().toISOString().slice(0, 10)} (automatisch aus «${d.file_name}»): Tagesabschluss ${K.abschluss}: Umsatz netto CHF ${K.netto.toFixed(2)} (Bar ${K.bar.toFixed(2)}, Karte ${K.unbar.toFixed(2)}, TWINT/Sonstige ${K.sonstige.toFixed(2)}), Trinkgeld ${K.trinkgeld.toFixed(2)}${K.zeitraum ? ", Zeitraum " + K.zeitraum : ""}.` +
    (sameDay > 1 && !K.zeitraum ? ` Achtung: An diesem Tag gibt es ${sameDay} Events; der Abschluss deckt den ganzen Tag ab – Aufteilung prüfen.` : "");
  const altNotiz = (ev.notes || "").split("\n").filter((l: string) => !(l.startsWith("BELEG ") && l.includes("«" + d.file_name + "»"))).join("\n");
  await sb.from("lp_records").update({ details: det, notes: altNotiz + hinweis }).eq("id", ev.id);
  if (!d.record_id) await sb.from("lp_documents").update({ record_id: ev.id }).eq("library_file_id", d.library_file_id);
  return "Event «" + ev.title + "»";
}

const cors = { "Access-Control-Allow-Origin": "https://mrarben100-source.github.io", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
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
  if (!(await darf(req, sb))) return new Response(JSON.stringify({ error: "Nicht erlaubt" }), { status: 401, headers: { ...cors, "Content-Type": "application/json" } });
  // eigene Uploads zuerst, danach Bexio-Belege
  const q = () => sb.from("lp_documents").select("library_file_id,file_name,storage_path,size_bytes,record_id,category,content_text")
    .is("content_at", null).not("storage_path", "is", null).order("created_at", { ascending: false }).limit(BATCH);
  const a = await q().not("library_file_id", "like", "bexio_%");
  if (a.error) return new Response(JSON.stringify({ error: a.error.message }), { status: 500, headers: cors });
  let docs = a.data ?? [];
  if (docs.length < BATCH) { const b = await q().like("library_file_id", "bexio_%"); docs = [...docs, ...(b.data ?? [])].slice(0, BATCH); }
  const res = { gelesen: 0, leer: 0, fehler: 0, kasse: 0 };
  const seen = new Set<string>();
  for (const d of docs ?? []) {
    if (seen.has(d.storage_path)) continue; seen.add(d.storage_path);
    let t = "";
    try {
      if (+(d.size_bytes ?? 0) > MAXBYTES) throw new Error("Datei zu gross");
      const dl = await sb.storage.from("lp-dokumente").download(d.storage_path);
      if (dl.error) throw dl.error;
      const b = new Uint8Array(await dl.data.arrayBuffer()), k = kind(b, d.file_name);
      if (k === "pdf") { const pdf = await getDocumentProxy(b); const r = await extractText(pdf, { mergePages: false }); t = (r.text as string[]).join("\n"); }
      else if (k === "xlsx") { const wb = XLSX.read(b, { type: "array", cellDates: true }); t = wb.SheetNames.map((n) => "### Blatt: " + n + "\n" + XLSX.utils.sheet_to_csv(wb.Sheets[n], { FS: ";", blankrows: false })).join("\n\n"); }
      else if (k === "image") { t = d.content_text ?? ""; } // Text kommt aus der Foto-Erkennung im Browser
      else if (k === "text") { t = new TextDecoder("utf-8").decode(b); if (t.includes("\ufffd")) t = new TextDecoder("windows-1252").decode(b); }
      t = t.replace(/\u0000/g, "");
      if (t.length > MAX) t = t.slice(0, MAX) + "\n[… gekürzt, Original hat " + t.length + " Zeichen]";
      t.trim() ? res.gelesen++ : res.leer++;
    } catch (e) {
      res.fehler++; t = ""; console.warn("lp-doctext", d.file_name, String((e as Error)?.message ?? e));
    }
    await sb.from("lp_documents").update({ content_text: t, content_at: new Date().toISOString() }).eq("storage_path", d.storage_path);
    if (t) { try { const z = await posToEvent(sb, d, t); if (z) { res.kasse++; console.log("lp-doctext kasse", d.file_name, "→", z); } } catch (e) { console.warn("lp-doctext kasse", d.file_name, String((e as Error)?.message ?? e)); } }
  }
  return new Response(JSON.stringify(res), { headers: { ...cors, "Content-Type": "application/json" } });
});
