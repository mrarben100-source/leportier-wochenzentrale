import { createClient } from "npm:@supabase/supabase-js@2";
import { ImapFlow } from "npm:imapflow@1.0.171";
import { Buffer } from "node:buffer";
// lp-bankmail: Valiant-Benachrichtigungen aus contact@ (noreply@valiant.ch) übernehmen.
//   «Gutschrift/Belastung von CHF x auf dem Konto <Name>. Neuer Saldo CHF y.»
//   → lp_bank_avis (eine Zeile pro Mail) und aktueller Kontostand in lp_bank_balance.
// Die Meldungen nennen keine Gegenpartei; die echten Buchungen kommen weiter aus dem PDF-Auszug.
// Sicherheit: nur mit Cron-Schlüssel, Postfach nur lesend (nichts gelesen markiert/gelöscht), Rückgabe nur Zähler.
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const strip = (s: string) => s.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/\s+/g, " ").trim();
const num = (s: string) => parseFloat(s.replace(/['’\s]/g, "").replace(/,(\d{2})$/, ".$1"));
const zhDate = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Zurich" }).format(d);
const RE = /(Gutschrift|Belastung) von CHF\s*(-?[\d'’.,]+) auf dem Konto (.+?)\.\s*Neuer Saldo CHF\s*(-?[\d'’.,]+)/i;
function textPart(node: any, want: string): string | null {
  if (!node) return null;
  if (node.type === want && node.disposition !== "attachment") return node.part || "1";
  for (const c of node.childNodes || []) { const p = textPart(c, want); if (p) return p; }
  return null;
}
Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const h = req.headers.get("x-cron-secret");
  const { data: cfg } = await sb.from("lp_push_config").select("cron_secret").eq("id", 1).maybeSingle();
  if (!h || !cfg?.cron_secret || h !== cfg.cron_secret) return json({ error: "forbidden" }, 403);
  const u = Deno.env.get("CONTACT_USER"), p = Deno.env.get("CONTACT_PASS");
  if (!u || !p) return json({ error: "contact@ nicht eingerichtet" });
  const { data: last } = await sb.from("lp_bank_avis").select("received_at").order("received_at", { ascending: false }).limit(1);
  const seit = last?.[0] ? new Date(Date.parse(last[0].received_at) - 3 * 864e5) : new Date("2026-12-15T00:00:00Z");
  const c = new ImapFlow({ host: "imap.mail.hostpoint.ch", port: 993, secure: true, auth: { user: u.trim(), pass: p }, logger: false });
  let neu = 0, fremd = 0; const fehler: string[] = [];
  await c.connect();
  const lock = await c.getMailboxLock("INBOX", { readOnly: true });
  try {
    const uv = String((c.mailbox as any).uidValidity ?? "");
    const uids: number[] = (await c.search({ from: "noreply@valiant.ch", since: seit }, { uid: true })) || [];
    const keys = uids.map((x) => `contact:${uv}:${x}`);
    const { data: da } = keys.length ? await sb.from("lp_bank_avis").select("mail_key").in("mail_key", keys) : { data: [] };
    const hat = new Set((da || []).map((r: any) => r.mail_key));
    for (const uid of uids) {
      const key = `contact:${uv}:${uid}`;
      if (hat.has(key)) continue;
      const m: any = await c.fetchOne(String(uid), { envelope: true, bodyStructure: true, internalDate: true }, { uid: true });
      const pl = textPart(m.bodyStructure, "text/plain"), ht = pl ? null : textPart(m.bodyStructure, "text/html");
      if (!pl && !ht) continue;
      const { content } = await c.download(String(uid), (pl || ht)!, { uid: true, maxBytes: 20000 });
      const ch: Uint8Array[] = []; for await (const x of content) ch.push(x as Uint8Array);
      const t = strip(Buffer.concat(ch).toString("utf-8"));
      const r = RE.exec(t);
      if (!r) { fremd++; continue; } // z. B. «Neues E-Dokument»
      const d: Date = m.envelope?.date || m.internalDate || new Date();
      const betrag = num(r[2]), saldo = num(r[4]);
      if (!isFinite(betrag) || !isFinite(saldo)) { fehler.push("unlesbar uid " + uid); continue; }
      const { error } = await sb.from("lp_bank_avis").insert({ mail_key: key, received_at: new Date(d).toISOString(), as_of: zhDate(new Date(d)), art: /gutschrift/i.test(r[1]) ? "gutschrift" : "belastung", amount_chf: /gutschrift/i.test(r[1]) ? betrag : -betrag, saldo_chf: saldo, konto: r[3].trim() });
      if (error) { if (!/duplicate/i.test(error.message)) fehler.push(error.message); } else neu++;
    }
  } finally { lock.release(); await c.logout().catch(() => {}); }
  // aktueller Kontostand je Konto: jüngste Meldung → lp_bank_balance (AG-Konten mit Präfix «[AG]»)
  let saldi = 0;
  const { data: av } = await sb.from("lp_bank_avis").select("konto,as_of,saldo_chf,received_at").not("saldo_chf", "is", null).order("received_at", { ascending: false }).limit(200);
  const jung = new Map<string, any>(); for (const a of av || []) if (!jung.has(a.konto)) jung.set(a.konto, a);
  for (const [konto, a] of jung) {
    const ag = /\bAG\b/.test(konto) && !/GmbH/i.test(konto), pre = ag ? "[AG] " : "";
    const { data: bl } = await sb.from("lp_bank_balance").select("as_of,amount_chf,source").order("as_of", { ascending: false }).order("created_at", { ascending: false }).limit(30);
    const b = (bl || []).find((x: any) => String(x.source).startsWith("[AG]") === ag);
    if (b && (b.as_of > a.as_of || (b.as_of === a.as_of && +b.amount_chf === +a.saldo_chf))) continue;
    const { error } = await sb.from("lp_bank_balance").insert({ as_of: a.as_of, amount_chf: a.saldo_chf, source: `${pre}Valiant-Mail (Konto ${konto}), ${new Date(a.received_at).toLocaleString("de-CH", { timeZone: "Europe/Zurich" })}` });
    if (error) fehler.push(error.message); else saldi++;
  }
  return json({ neu, ohne_betrag: fremd, saldi, fehler });
});
