import { createClient } from "npm:@supabase/supabase-js@2";
import { decodeBase64 } from "jsr:@std/encoding@1/base64";
// lp-ablage (nur mit Cron-Schlüssel, also nur serverseitig aus der Datenbank aufrufbar):
//  { action: "ma", id, von, bis }  → Stammdaten + Stempel einer Person aus der Stempeluhr (NUR lesen, GET)
//  { action: "upload", path, file_name, category, notes, doc_date, library_file_id, b64, content_type, content_text? }
//  { action: "signupload", path } → einmaliger Upload-Link für eine neue Datei unter vertraulich/personal/
//  { action: "signurl", path } → 5-Minuten-Download-Link für eine Datei unter vertraulich/personal/
//     → Datei ins Archiv (Storage lp-dokumente + lp_documents). Nichts wird gesendet.
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const SU = "https://kkpuysjkixsddrsxpdrm.supabase.co", FB = "sb_publishable_RGRonhL13HHjANoHSg5wxw_EUg3qRFr";
const suH = (): Record<string, string> => { const k = Deno.env.get("STEMPELUHR_KEY"); return { apikey: FB, Authorization: `Bearer ${FB}`, ...(k ? { "x-admin-key": k } : {}) }; };
const g = async (p: string) => { const r = await fetch(`${SU}/rest/v1/${p}`, { method: "GET", headers: suH() }); if (!r.ok) throw new Error("Stempeluhr " + r.status); return r.json(); };
Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const h = req.headers.get("x-cron-secret"), { data: c } = await sb.from("lp_push_config").select("cron_secret").eq("id", 1).maybeSingle();
  if (!h || !c?.cron_secret || h !== c.cron_secret) return json({ error: "forbidden" }, 403);
  const b = await req.json().catch(() => ({}));
  try {
    if (b.action === "ma") {
      const ma = (await g(`mitarbeiter?id=eq.${+b.id}&select=*`))[0];
      if (!ma) return json({ error: "nicht gefunden" }, 404);
      const vn = String(ma.vorname || "").toLowerCase().trim(), alias = (b.alias || []).map((x: string) => String(x).toLowerCase().trim());
      const st = (await g(`stamps?datum=gte.${b.von}&datum=lte.${b.bis}&select=id,name,datum,in_time,out_time,pause_min&order=datum`)) as any[];
      const mine = st.filter((s) => { const n = String(s.name || "").toLowerCase().trim(); return n === vn || n === vn.split(/\s+/)[0] || alias.includes(n); });
      const { data: mb } = await sb.from("lp_ma_bank").select("email").eq("ma_id", ma.id).maybeSingle();
      const { iban: _i, ...rest } = ma;
      return json({ ma: { ...rest, email_zentrale: mb?.email || null, hat_iban: !!_i }, stamps: mine, namen: [...new Set(st.map((s) => s.name))] });
    }
    if (b.action === "signurl") { // kurzlebiger Download-Link (5 Min.) für eine Personal-Datei
      if (!/^vertraulich\/personal\/[^/]+$/.test(String(b.path))) return json({ error: "Pfad nicht erlaubt" }, 400);
      const { data, error } = await sb.storage.from("lp-dokumente").createSignedUrl(b.path, 300);
      if (error) return json({ error: error.message }, 500);
      return json({ url: data.signedUrl });
    }
    if (b.action === "signupload") { // einmaliger Upload-Link für eine NEUE Datei unter vertraulich/personal/ (überschreibt nichts)
      if (!/^vertraulich\/personal\/[\w.\-]+$/.test(String(b.path))) return json({ error: "Pfad nicht erlaubt" }, 400);
      const { data, error } = await sb.storage.from("lp-dokumente").createSignedUploadUrl(b.path);
      if (error) return json({ error: error.message }, 500);
      return json({ url: data.signedUrl });
    }
    if (b.action === "upload") {
      if (!/^vertraulich\/personal\/[\w.\-]+$/.test(String(b.path))) return json({ error: "Pfad nicht erlaubt" }, 400);
      const bytes = decodeBase64(String(b.b64));
      const up = await sb.storage.from("lp-dokumente").upload(b.path, bytes, { upsert: true, contentType: b.content_type || "application/pdf" });
      if (up.error) return json({ error: up.error.message }, 500);
      const r = await sb.from("lp_documents").upsert({ library_file_id: b.library_file_id, file_name: b.file_name, category: b.category || "personal", state: "in_supabase", storage_path: b.path, doc_date: b.doc_date || null, modified_on: new Date().toISOString().slice(0, 10), size_bytes: bytes.length, notes: b.notes || "", content_text: b.content_text || null, content_at: b.content_text ? new Date().toISOString() : null }, { onConflict: "library_file_id" });
      if (r.error) return json({ error: r.error.message }, 500);
      return json({ ok: true, size: bytes.length });
    }
    return json({ error: "unbekannt" }, 400);
  } catch (e) { return json({ error: String((e as Error)?.message ?? e) }, 500); }
});
