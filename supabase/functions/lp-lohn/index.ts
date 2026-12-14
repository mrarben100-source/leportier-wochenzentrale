import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";
import { PDFDocument, StandardFonts, rgb } from "npm:pdf-lib@1.17.1";

// Monatliche Lohnabrechnungen automatisch (pg_cron täglich; läuft nur am 1.–5. des Monats für den Vormonat, einmal):
// liest die Stempeluhr NUR (GET), rechnet wie die Zentrale (calcLohn in index.html) und legt pro Person das PDF
// im Archiv «Lohnabrechnungen» ab (lohn_JJJJ-MM_<id>). Bestehende Abrechnungen werden NICHT überschrieben.
// Danach Push an die Admins mit Zusammenfassung und Hinweisen (nicht ausgestempelt, Stempelname ohne Stammdaten).
// Es wird nichts ausbezahlt und nichts versendet.
// Manuell (nur Admin): { monat: "JJJJ-MM", ersetzen?: true }.
const cors = { "Access-Control-Allow-Origin": "https://mrarben100-source.github.io", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const SU = "https://kkpuysjkixsddrsxpdrm.supabase.co";
const FALLBACK = "sb_publishable_RGRonhL13HHjANoHSg5wxw_EUg3qRFr"; // öffentlicher Schlüssel der Stempeluhr (bleibt apikey)
// Zugriffsschlüssel der Stempeluhr (Secret STEMPELUHR_KEY) geht als x-admin-key mit.
const suHeaders = (): Record<string, string> => { const k = Deno.env.get("STEMPELUHR_KEY"); return { apikey: FALLBACK, Authorization: `Bearer ${FALLBACK}`, ...(k ? { "x-admin-key": k } : {}) }; };
const MON = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const LOHN = { premium: ["alicia", "tuana"], satzPremium: 20.44, satz: 18.77, ferien: 10.65, feiertag: 2.27, dm: 8.33, ahv: 5.30, alv: 1.10, ktg: 1.13 };
/* Quellensteuer Kanton Bern 2026, Tarif A0N, [Obergrenze CHF, Satz %]. Satzbestimmend: Bruttostundenlohn × 182 h
   (betriebsübliche Arbeitszeit 42 h/Woche = 100 %, TaxInfo BE), angewendet auf den effektiven Monatslohn. Gleiche Tabelle wie index.html. */
const QST: number[][] = [[1700,0.0],[1750,0.22],[1800,0.42],[1850,0.65],[1900,0.84],[1950,1.01],[2000,1.17],[2050,1.38],[2100,1.61],[2150,1.89],[2200,2.1],[2250,2.3],[2300,2.5],[2350,2.69],[2400,2.93],[2450,3.21],[2500,3.51],[2550,3.73],[2600,3.93],[2650,4.13],[2700,4.32],[2750,4.56],[2800,4.74],[2850,4.91],[2900,5.07],[2950,5.23],[3000,5.39],[3050,5.58],[3100,5.73],[3150,5.87],[3200,6.0],[3250,6.22],[3300,6.36],[3350,6.51],[3400,6.75],[3450,6.9],[3500,7.04],[3550,7.17],[3600,7.39],[3650,7.52],[3700,7.64],[3750,7.76],[3800,7.96],[3850,8.07],[3900,8.18],[3950,8.32],[4000,8.47],[4050,8.57],[4100,8.71],[4150,8.8],[4200,8.93],[4250,9.06],[4300,9.15],[4350,9.24],[4400,9.39],[4450,9.48],[4500,9.55],[4550,9.63],[4600,9.74],[4650,9.82],[4700,9.89],[4750,9.96],[4800,10.05],[4850,10.16],[4900,10.24],[4950,10.31],[5000,10.39],[5050,10.48],[5100,10.57],[5150,10.69],[5200,10.77],[5250,10.85],[5300,10.93],[5350,11.01],[5400,11.09],[5450,11.16],[5500,11.27],[5550,11.34],[5600,11.41],[5650,11.48],[5700,11.55],[5750,11.62],[5800,11.68],[5850,11.75],[5900,11.81],[5950,11.87],[6000,11.93],[6050,11.99],[6100,12.05],[6150,12.11],[6200,12.17],[6250,12.23],[6300,12.28],[6350,12.34],[6400,12.39],[6450,12.44],[6500,12.5],[6550,12.55],[6600,12.61],[6650,12.66],[6700,12.71],[6750,12.76],[6800,12.81],[6850,12.86],[6900,12.91],[6950,12.95],[7000,13.0],[7050,13.05],[7100,13.09],[7150,13.11],[7200,13.16],[7250,13.2],[7300,13.24],[7350,13.29],[7400,13.33],[7450,13.38],[7500,13.44],[7550,13.49],[7600,13.54],[7650,13.6],[7700,13.65],[7750,13.7],[7800,13.75],[7850,13.8],[7900,13.85],[7950,13.9],[8000,13.95],[8050,14.0],[8100,14.04],[8150,14.09],[8200,14.14],[8250,14.18],[8300,14.24],[8350,14.3],[8400,14.36],[8450,14.42],[8500,14.47],[8550,14.53],[8600,14.58],[8650,14.64],[8700,14.69],[8750,14.75],[8800,14.8],[8850,14.85],[8900,14.91],[8950,14.96],[9000,15.02],[9050,15.07],[9100,15.12],[9150,15.17],[9200,15.23],[9250,15.28],[9300,15.33],[9350,15.38],[9400,15.43],[9450,15.47],[9500,15.52],[9550,15.57],[9600,15.62],[9650,15.66],[9700,15.71],[9750,15.76],[9800,15.8],[9850,15.85],[9900,15.89],[9950,15.93],[10000,15.98],[10050,16.02],[10100,16.06],[10150,16.12],[10200,16.17],[10250,16.22],[10300,16.27],[10350,16.33],[10400,16.38],[10450,16.43],[10500,16.48],[10550,16.53],[10600,16.58],[10650,16.63],[10700,16.65],[10750,16.7],[10800,16.75],[10850,16.8],[10900,16.84],[10950,16.89],[11000,16.93],[11050,16.98],[11100,17.02],[11150,17.07],[11200,17.13],[11250,17.18],[11300,17.22],[11350,17.26],[11400,17.31],[11450,17.35],[11500,17.41],[11550,17.46],[11600,17.51],[11650,17.56],[11700,17.61],[11750,17.66],[11800,17.72],[11850,17.77],[11900,17.82],[11950,17.86],[12000,17.91],[12050,17.96],[12100,18.02],[12150,18.07],[12200,18.11],[12250,18.16],[12300,18.2],[12350,18.24],[12400,18.3],[12450,18.35],[12500,18.39],[12550,18.45],[12600,18.49],[12650,18.54],[12700,18.58],[12750,18.64],[12800,18.68],[12850,18.72],[12900,18.78],[12950,18.83],[13000,18.87],[13050,18.91],[13100,18.97],[13150,19.01],[13200,19.05],[13250,19.11],[13300,19.15],[13350,19.19],[13400,19.23],[13450,19.28],[13500,19.32],[13550,19.36],[13600,19.42],[13650,19.45],[13700,19.49],[13750,19.54],[13800,19.58],[13850,19.62],[13900,19.65],[13950,19.71],[14000,19.74],[14050,19.78],[14100,19.83],[14150,19.86],[14200,19.9],[14250,19.93],[14300,19.98],[14350,20.02],[14400,20.05],[14450,20.1],[14500,20.13],[14550,20.17],[14600,20.2],[14650,20.25],[14700,20.29],[14750,20.33],[14800,20.38],[14850,20.42],[14900,20.46],[14950,20.51],[15000,20.55],[15050,20.59],[15100,20.62],[15150,20.67],[15200,20.71],[15250,20.75],[15300,20.8],[15350,20.84],[15400,20.87],[15450,20.91],[15500,20.96],[15550,21.0],[15600,21.03],[15650,21.08],[15700,21.12],[15750,21.16],[15800,21.19],[15850,21.24],[15900,21.27],[15950,21.31],[16000,21.36],[16050,21.39],[16100,21.43],[16150,21.47],[16200,21.51],[16250,21.54],[16300,21.57],[16350,21.62],[16400,21.65],[16450,21.68],[16500,21.73],[16550,21.76],[16600,21.79],[16650,21.82],[16700,21.87],[16750,21.9],[16800,21.93],[16850,21.98],[16900,22.01],[16950,22.04],[17000,22.07],[17050,22.11],[17100,22.14],[17150,22.17],[17200,22.21],[17250,22.24],[17300,22.27],[17350,22.31],[17400,22.34],[17450,22.37],[17500,22.4],[17550,22.44],[17600,22.47],[17650,22.49],[17700,22.53],[17750,22.56],[17800,22.59],[17850,22.62],[17900,22.66],[17950,22.69],[18000,22.72],[18050,22.76],[18100,22.78],[18150,22.81],[18200,22.85],[18250,22.88],[18300,22.91],[18350,22.93],[18400,22.97],[18450,23.0],[18500,23.03],[18550,23.07],[18600,23.09],[18650,23.12],[18700,23.14],[18750,23.18],[18800,23.22],[18850,23.25],[18900,23.29],[18950,23.32],[19000,23.35],[19050,23.38],[19100,23.42],[19150,23.45],[19200,23.48],[19250,23.52],[19300,23.55],[19350,23.58],[19400,23.62],[19450,23.65],[19500,23.68],[19550,23.71],[19600,23.75],[19650,23.78],[19700,23.8],[19750,23.84],[19800,23.87],[19850,23.9],[19900,23.93],[19950,23.96],[20000,23.99],[20050,24.02],[20100,24.06],[20150,24.08],[20200,24.11],[20250,24.14],[20300,24.17],[20350,24.2],[20400,24.23],[20450,24.27],[20500,24.29],[20550,24.32],[20600,24.36],[20650,24.38],[20700,24.41],[20750,24.43],[20800,24.47],[20850,24.5],[20900,24.52],[20950,24.56],[21000,24.58],[21050,24.61],[21100,24.64],[21150,24.67],[21200,24.7],[21250,24.72],[21300,24.76],[21350,24.78],[21400,24.8],[21450,24.83],[21500,24.86],[21550,24.89],[21600,24.91],[21650,24.95],[21700,24.97],[21750,24.99],[21800,25.03],[21850,25.05],[21900,25.07],[21950,25.1],[22000,25.13],[22050,25.15],[22100,25.18],[22150,25.21],[22200,25.23],[22250,25.25],[22300,25.28],[22350,25.31],[22400,25.33],[22450,25.35],[22500,25.39],[22550,25.41],[22600,25.43],[22650,25.45],[22700,25.48],[22750,25.5],[22800,25.52],[22850,25.56],[22900,25.58],[22950,25.6],[23000,25.63],[23050,25.65],[23100,25.67],[23150,25.69],[23200,25.72],[23250,25.74],[23300,25.76],[23350,25.79],[23400,25.81],[23450,25.83],[23500,25.85],[23550,25.88],[23600,25.9],[23650,25.92],[23700,25.95],[23750,25.97],[23800,25.99],[23850,26.02],[23900,26.04],[23950,26.06],[24000,26.08],[24050,26.11],[24100,26.13],[24150,26.15],[24200,26.18],[24250,26.2],[24300,26.22],[24350,26.24],[24400,26.27],[24450,26.29],[24500,26.3],[24550,26.33],[24600,26.35],[24650,26.37],[24700,26.39],[24750,26.42],[24800,26.44],[24850,26.46],[24900,26.49],[24950,26.5],[25000,26.52],[26000,26.55],[27000,26.95],[28000,27.33],[29000,27.68],[30000,28.01],[31000,28.31],[32000,28.6],[33000,28.86],[34000,29.12],[35000,29.37],[36000,29.61],[37000,29.83],[38000,30.04],[39000,30.23],[40000,30.42],[41000,30.6],[42000,30.77],[43000,30.93],[44000,31.09],[45000,31.23],[46000,31.37],[47000,31.5],[48000,31.64],[49000,31.77],[50000,31.9],[51000,32.02],[52000,32.13],[53000,32.24],[54000,32.35],[55000,32.46],[56000,32.56],[57000,32.66],[58000,32.74],[59000,32.84],[60000,32.92],[61000,33.01],[62000,33.09],[63000,33.17],[64000,33.24],[65000,33.32],[66000,33.39],[67000,33.46],[68000,33.52],[69000,33.59],[70000,33.65],[71000,33.71],[72000,33.77],[73000,33.83],[74000,33.89],[75000,33.94],[76000,34.0],[77000,34.05],[78000,34.08],[79000,34.11],[80000,34.14],[81000,34.17],[82000,34.2],[83000,34.23],[84000,34.25],[85000,34.28],[86000,34.31],[87000,34.33],[88000,34.36],[89000,34.38],[90000,34.4],[91000,34.43],[92000,34.45],[93000,34.47],[94000,34.49],[95000,34.51],[96000,34.53],[97000,34.55],[98000,34.57],[99000,34.59],[100000,34.61],[101000,34.63],[102000,34.65],[103000,34.67],[104000,34.68],[105000,34.7],[106000,34.72],[107000,34.73],[108000,34.75],[109000,34.76],[110000,34.78],[111000,34.8],[112000,34.81],[113000,34.83],[114000,34.84],[115000,34.85],[116000,34.87],[117000,34.88],[118000,34.9],[119000,34.91],[120000,34.92],[121000,34.93],[122000,34.95],[123000,34.96],[124000,34.97],[125000,34.98],[126000,35.0],[127000,35.01],[128000,35.02],[129000,35.03],[130000,35.04],[131000,35.05],[132000,35.06],[133000,35.07],[134000,35.08],[135000,35.09],[136000,35.1],[137000,35.11],[138000,35.12],[139000,35.13],[140000,35.14],[141000,35.15],[142000,35.16],[143000,35.17],[144000,35.18],[145000,35.19],[146000,35.2],[148000,35.21],[149000,35.22],[150000,35.23],[151000,35.24],[153000,35.25],[154000,35.26],[155000,35.27],[156000,35.28],[158000,35.29],[159000,35.3],[160000,35.31],[162000,35.32],[163000,35.33],[165000,35.34],[166000,35.35],[168000,35.36],[169000,35.37],[171000,35.38],[173000,35.39],[174000,35.4],[176000,35.41],[178000,35.42],[179000,35.43],[181000,35.44],[183000,35.45],[185000,35.46],[186000,35.47],[189000,35.48],[190000,35.49],[192000,35.5],[195000,35.51],[197000,35.52],[199000,35.53],[201000,35.54],[203000,35.55],[205000,35.56],[208000,35.57],[210000,35.58],[212000,35.59],[215000,35.6],[217000,35.61],[220000,35.62],[223000,35.63],[225000,35.64],[228000,35.65],[231000,35.66],[234000,35.67],[237000,35.68],[240000,35.69],[243000,35.7],[247000,35.71],[250000,35.72],[254000,35.73],[257000,35.74],[261000,35.75],[265000,35.76],[268000,35.77],[272000,35.78],[277000,35.79],[281000,35.8],[285000,35.81],[290000,35.82],[294000,35.83],[299000,35.84],[300000,35.85]];
const qstA0N = (b: number) => { const v = Math.floor(b); for (const [hi, r] of QST) if (v <= hi) return r; return QST[QST.length - 1][1]; };
const tMin = (t: string) => { if (!t) return null; const [h, m] = String(t).split(":").map(Number); return h * 60 + m; };
const stBrutto = (a: string, b: string) => { const i = tMin(a), o = tMin(b); if (i === null || o === null) return null; let d = o - i; if (d < 0) d += 1440; return d > 1200 ? null : d; };
const stPause = (b: number, p: number | null) => p != null && p > 0 ? p : b >= 540 ? 60 : b >= 420 ? 30 : b >= 330 ? 15 : 0;
const stName = (s: any, vn: string) => { const n = (s.name || "").toLowerCase().trim(); return n === vn || n === vn.split(/\s+/)[0]; };
// L-GAV: November 2026 kein Abzug (Auftrag Arben 11.12.2026); Dezember 2026 einmalig Jahresbeitrag 2026; ab Januar 2027 monatlich
function lgavAbzug(monat: string, h: number) { if (!monat || !(h > 0) || monat < "2026-12") return 0; const voll = h > 91; return monat === "2026-12" ? (voll ? 99 : 49.5) : (voll ? 8.25 : 4.13); }
function calcLohn(ma: any, stamps: any[], monat: string) {
  const vn = (ma.vorname || "").toLowerCase().trim(), mine = stamps.filter((s) => stName(s, vn)); let min = 0, offen = 0;
  mine.forEach((s) => { const b = stBrutto(s.in_time, s.out_time); if (b && b > 0) min += b - stPause(b, s.pause_min); else offen++; });
  const h = min / 60, satz = LOHN.premium.includes(vn) ? LOHN.satzPremium : LOHN.satz, arb = h * satz, fer = arb * LOHN.ferien / 100, fei = arb * LOHN.feiertag / 100, dm = (arb + fer + fei) * LOHN.dm / 100, brutto = arb + fer + fei + dm;
  const ahv = brutto * LOHN.ahv / 100, alv = brutto * LOHN.alv / 100, ktg = brutto * LOHN.ktg / 100, isB = ma.auslaenderausweis === "B-Ausweis", qs = isB && h > 0 ? qstA0N(brutto / h * 182) : 0, qst = isB ? brutto * qs / 100 : 0, lgav = lgavAbzug(monat, h), abz = ahv + alv + ktg + qst + lgav;
  return { h, satz, arb, fer, fei, dm, brutto, ahv, alv, ktg, isB, qs, qst, lgav, abz, netto: brutto - abz, einsaetze: mine.length, offen };
}
const safe = (n: string) => n.normalize("NFKD").replace(/[^\w.\-]+/g, "_").slice(-90);
const f2 = (v: number) => v.toFixed(2);

async function pdf(ma: any, l: any, monat: string) {
  const [y, mo] = monat.split("-").map(Number), name = ((ma.vorname || "") + " " + (ma.nachname || "")).trim();
  const doc = await PDFDocument.create(), pg = doc.addPage([595.28, 841.89]);
  const F = await doc.embedFont(StandardFonts.Helvetica), B = await doc.embedFont(StandardFonts.HelveticaBold);
  const mm = (v: number) => v * 2.834646; let yy = 22, font = B, size = 14, grey = 0;
  const T = (t: string, x: number, al: "l" | "r" | "c" = "l") => { t = String(t); const w = font.widthOfTextAtSize(t, size); const xx = al === "r" ? mm(x) - w : al === "c" ? mm(x) - w / 2 : mm(x); pg.drawText(t, { x: xx, y: 841.89 - mm(yy), size, font, color: rgb(grey, grey, grey) }); };
  const Bf = (b: any) => { font = b ? B : F; }, L = 18, R = 192;
  const line = () => pg.drawLine({ start: { x: mm(L), y: 841.89 - mm(yy + 2) }, end: { x: mm(R), y: 841.89 - mm(yy + 2) }, thickness: 0.5, color: rgb(0.75, 0.75, 0.75) });
  Bf(1); size = 14; T("Le Portier 35", L); yy += 6; Bf(0); size = 10; T("PrimeVibes GmbH", L); yy += 5; T("Aarbergergasse 35, 3011 Bern", L);
  yy += 14; Bf(1); size = 15; T("Lohnabrechnung " + MON[mo - 1] + " " + y, 105, "c");
  yy += 13; size = 9; Bf(1); T("Mitarbeiter", L); T("AHV-Nr.", 130); Bf(0); T(ma.ahv_nr || "–", R, "r");
  yy += 5; size = 10; Bf(1); T(name, L); size = 9; T("Ausweis", 130); Bf(0); T(ma.auslaenderausweis || "–", R, "r");
  yy += 5; T(ma.strasse || "", L); Bf(1); T("Geburtsdatum", 130); Bf(0); T(ma.geburtsdatum || "–", R, "r");
  yy += 5; T(((ma.plz || "") + " " + (ma.ort || "")).trim(), L);
  yy += 12; Bf(1); T("Bezeichnung", L); T("Satz", 118, "r"); T("Pro Stunde", 155, "r"); T("Pro Monat", R, "r"); line(); Bf(0);
  const row = (a: string, b: string, c: string, e: string, bold = 0) => { yy += 7; Bf(bold); T(a, L); Bf(0); if (b) T(b, 118, "r"); if (c) T(c, 155, "r"); Bf(bold); T(e, R, "r"); Bf(0); };
  row("Arbeitslohn", "CHF " + f2(l.satz) + "/h", "CHF " + f2(l.satz), "CHF " + f2(l.arb));
  row("Ferienentschädigung " + f2(LOHN.ferien) + "%", f2(LOHN.ferien) + "%", "CHF " + f2(l.satz * LOHN.ferien / 100), "CHF " + f2(l.fer));
  row("Feiertagsentschädigung " + f2(LOHN.feiertag) + "%", f2(LOHN.feiertag) + "%", "CHF " + f2(l.satz * LOHN.feiertag / 100), "CHF " + f2(l.fei));
  row("13. Monatslohn " + f2(LOHN.dm) + "% (auf Arb.+Ferien+Feiertag)", f2(LOHN.dm) + "%", "", "CHF " + f2(l.dm)); line();
  row("Bruttolohn (" + f2(l.h) + " h)", "", "", "CHF " + f2(l.brutto), 1);
  yy += 10; Bf(1); T("Abzüge Arbeitnehmer", L); line(); Bf(0);
  row("AHV/IV/EO " + f2(LOHN.ahv) + "%", f2(LOHN.ahv) + "%", "", "-CHF " + f2(l.ahv)); row("ALV " + f2(LOHN.alv) + "%", f2(LOHN.alv) + "%", "", "-CHF " + f2(l.alv)); row("KTG " + f2(LOHN.ktg) + "%", f2(LOHN.ktg) + "%", "", "-CHF " + f2(l.ktg));
  if (l.isB) row("Quellensteuer Tarif A0N (" + f2(l.qs) + "%)", f2(l.qs) + "%", "", "-CHF " + f2(l.qst));
  if (l.lgav) row(monat === "2026-12" ? "L-GAV Vollzugskostenbeitrag Jahr 2026" : "L-GAV Vollzugskostenbeitrag", l.h > 91 ? "CHF 99/Jahr" : "CHF 49.50/Jahr", "", "-CHF " + f2(l.lgav)); line();
  row("Total Abzüge", "", "", "-CHF " + f2(l.abz), 1);
  yy += 10; size = 12; Bf(1); T("Nettolohn", L); T("CHF " + f2(l.netto), R, "r"); size = 9;
  yy += 14; Bf(1); T("Stunden-Übersicht", L); line(); Bf(0); yy += 7; T("Gearbeitete Netto-Stunden", L); T(f2(l.h) + " h", R, "r");
  if (l.isB) { yy += 10; size = 7.5; grey = 0.43; T("Quellensteuer: Tarif A0N Kanton Bern; satzbestimmend CHF " + f2(l.brutto / l.h) + "/h × 182 h = CHF " + f2(l.brutto / l.h * 182) + " (100 %).", L); grey = 0; size = 9; }
  yy = 285; size = 8; grey = 0.43; const zt = new Date(Date.UTC(mo === 12 ? y + 1 : y, mo === 12 ? 0 : mo, 1));
  T("Zahltag " + zt.getUTCDate() + "." + (zt.getUTCMonth() + 1) + "." + zt.getUTCFullYear() + " | Le Portier 35 / PrimeVibes GmbH, Aarbergergasse 35, 3011 Bern", 105, "c");
  return { bytes: await doc.save(), name };
}

async function lauf(sb: any, monat: string, ersetzen: boolean, ohne: number[] = []) {
  const [y, mo] = monat.split("-").map(Number), bis = `${monat}-${String(new Date(y, mo, 0).getDate()).padStart(2, "0")}`;
  const get = async (p: string) => { const r = await fetch(`${SU}/rest/v1/${p}`, { method: "GET", headers: suHeaders() }); if (!r.ok) throw new Error(`Stempeluhr antwortet mit ${r.status}`); return r.json(); };
  const [mitarbeiter, stamps] = await Promise.all([
    get("mitarbeiter?select=id,vorname,nachname,strasse,plz,ort,geburtsdatum,auslaenderausweis,ahv_nr&order=vorname"),
    get(`stamps?datum=gte.${monat}-01&datum=lte.${bis}&select=id,name,datum,in_time,out_time,pause_min&order=datum`),
  ]);
  const ids = (mitarbeiter as any[]).map((m) => "lohn_" + monat + "_" + m.id);
  const { data: vorhanden } = await sb.from("lp_documents").select("library_file_id").in("library_file_id", ids);
  const hat = new Set((vorhanden || []).map((d: any) => d.library_file_id));
  const out: any = { monat, erstellt: [], bestehend: [], offen: [], fremd: [], brutto: 0, netto: 0 };
  for (const ma of mitarbeiter as any[]) {
    const l = calcLohn(ma, stamps as any[], monat);
    if (l.offen) out.offen.push(`${ma.vorname}: ${l.offen} Einsatz ohne Ausstempeln`);
    if (!(l.h > 0)) continue;
    if (ohne.includes(+ma.id)) { out.bestehend.push(ma.vorname + " (ausgenommen)"); continue; }
    const id = "lohn_" + monat + "_" + ma.id;
    if (hat.has(id) && !ersetzen) { out.bestehend.push(ma.vorname); continue; }
    const { bytes, name } = await pdf(ma, l, monat);
    const path = "vertraulich/lohnabrechnungen/" + monat + "_" + ma.id + "_" + safe(name) + ".pdf";
    const up = await sb.storage.from("lp-dokumente").upload(path, bytes, { contentType: "application/pdf", upsert: true }); if (up.error) throw up.error;
    const heute = new Date().toISOString().slice(0, 10);
    const r = await sb.from("lp_documents").upsert({ library_file_id: id, file_name: "Lohnabrechnung_" + MON[mo - 1] + "_" + y + "_" + name.replace(/\s+/g, "_") + ".pdf", category: "Lohnabrechnungen", state: "in_supabase", storage_path: path, doc_date: bis, modified_on: heute, size_bytes: bytes.length, notes: "Automatisch aus Stempeluhr erzeugt am " + heute.split("-").reverse().join(".") + ": " + f2(l.h) + " h, Brutto CHF " + f2(l.brutto) + ", Netto CHF " + f2(l.netto) + (l.isB ? ", Quellensteuer A0N " + f2(l.qs) + " %" : "") + (l.lgav ? ", L-GAV CHF " + f2(l.lgav) : ""), content_text: null, content_at: null }, { onConflict: "library_file_id" });
    if (r.error) throw r.error;
    out.erstellt.push(`${ma.vorname} ${f2(l.h)} h, netto ${f2(l.netto)}`); out.brutto += l.brutto; out.netto += l.netto;
  }
  const known = new Set((mitarbeiter as any[]).flatMap((m) => { const v = (m.vorname || "").toLowerCase().trim(); return [v, v.split(/\s+/)[0]]; }));
  out.fremd = [...new Set((stamps as any[]).map((s) => s.name).filter((n) => !known.has((n || "").toLowerCase().trim())))];
  return out;
}

async function push(sb: any, payload: any) {
  const { data: K } = await sb.from("lp_push_config").select("public_key,private_key").eq("id", 1).single();
  webpush.setVapidDetails("mailto:info@leportier.ch", K.public_key, K.private_key);
  const { data: a } = await sb.from("lp_members").select("user_id").eq("role", "admin");
  const { data: s } = await sb.from("lp_push_subs").select("id,sub").in("user_id", (a || []).map((x: any) => x.user_id));
  let ok = 0;
  for (const x of s || []) {
    try { await webpush.sendNotification(x.sub, JSON.stringify(payload), { TTL: 86400, urgency: "high" }); ok++; }
    catch (e: any) { if (e?.statusCode === 404 || e?.statusCode === 410) await sb.from("lp_push_subs").delete().eq("id", x.id); }
  }
  return ok;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const body = await req.json().catch(() => ({}));
  const cron = req.headers.get("x-cron-secret");
  if (cron) {
    const { data } = await sb.from("lp_push_config").select("cron_secret").eq("id", 1).maybeSingle();
    if (!data?.cron_secret || cron !== data.cron_secret) return json({ error: "Nicht erlaubt" }, 401);
    if (body.probe && /^\d{4}-\d{2}$/.test(String(body.monat || ""))) { // Testansicht: rechnet und liefert ein PDF, speichert nichts
      const [y, mo] = body.monat.split("-").map(Number);
      const g = async (p: string) => (await fetch(`${SU}/rest/v1/${p}`, { method: "GET", headers: suHeaders() })).json();
      const ma = (await g(`mitarbeiter?id=eq.${+body.probe}&select=id,vorname,nachname,strasse,plz,ort,geburtsdatum,auslaenderausweis,ahv_nr`))[0];
      const st = await g(`stamps?datum=gte.${body.monat}-01&datum=lte.${body.monat}-${new Date(y, mo, 0).getDate()}&select=id,name,datum,in_time,out_time,pause_min`);
      const l = calcLohn(ma, st, body.monat), { bytes } = await pdf(ma, l, body.monat);
      return new Response(bytes, { headers: { "Content-Type": "application/pdf", "x-netto": f2(l.netto), "x-qs": f2(l.qs) } });
    }
    if (body.neu && /^\d{4}-\d{2}$/.test(String(body.monat || ""))) { // Monat neu rechnen und Abrechnungen ersetzen (ohne = Mitarbeiter-IDs, die bleiben)
      try { return json(await lauf(sb, body.monat, true, (body.ohne || []).map(Number))); } catch (e) { return json({ error: String((e as Error)?.message ?? e) }, 500); }
    }
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    if (+p.day > 5) return json({ ruhe: "nur am 1.–5. des Monats" });
    const d = new Date(Date.UTC(+p.year, +p.month - 2, 1)), monat = d.toISOString().slice(0, 7);
    const { data: schon } = await sb.from("lp_push_sent").select("key").eq("key", "lohn-" + monat).maybeSingle();
    if (schon) return json({ erledigt: monat });
    const r = await lauf(sb, monat, false);
    await sb.from("lp_push_sent").insert({ key: "lohn-" + monat });
    const [y, mo] = monat.split("-").map(Number);
    const hinweis = [...r.offen, ...r.fremd.map((n: string) => `Stempelname «${n}» ohne Stammdaten`)];
    r.push = await push(sb, { title: `Lohnabrechnungen ${MON[mo - 1]} ${y}`, body: `${r.erstellt.length} erstellt · Brutto CHF ${f2(r.brutto)} · Netto CHF ${f2(r.netto)}` + (hinweis.length ? ` · Prüfen: ${hinweis.join("; ")}` : ""), url: "./#personal", tag: "lohn-" + monat });
    return json(r);
  }
  // Manuell: nur Admin
  const ua = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") || "" } } });
  const { data: { user } } = await ua.auth.getUser();
  if (!user) return json({ error: "Nicht angemeldet" }, 401);
  const { data: me } = await sb.from("lp_members").select("role").eq("user_id", user.id).maybeSingle();
  if (me?.role !== "admin") return json({ error: "Nur Administratoren" }, 403);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(body.monat || ""))) return json({ error: "monat (JJJJ-MM) fehlt" }, 400);
  try { return json(await lauf(sb, body.monat, !!body.ersetzen)); } catch (e) { return json({ error: String((e as Error)?.message ?? e) }, 500); }
});
