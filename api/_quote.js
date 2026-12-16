// Printable quote PDF (pdf-lib only). Used by /quote.pdf (api/quote.js) and attached to the quote alert (api/notify.js).
// The quote travels inside the link itself (?d=base64url JSON), so nothing is stored anywhere.
//   { v:1, b:'wh'|'rca', i:[[SKU, qty], ...], n:name, c:company, k:country, w:WhatsApp, e:email, o:notes, t:link name, l:lang, d:ISO date }
// Barcode and master-carton columns appear only when _catalog.json carries `bc` / `mc` for the models in the quote.

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const CATALOG = require('./_catalog.json');
const ASSETS = require('./_assets.js');

const TZ = 'America/Panama';
const BRAND = { wh: 'Westinghouse', rca: 'RCA' };
const ACCENT = { wh: rgb(11 / 255, 60 / 255, 140 / 255), rca: rgb(186 / 255, 12 / 255, 47 / 255) };
const INK = rgb(17 / 255, 24 / 255, 39 / 255);
const MUTED = rgb(107 / 255, 114 / 255, 128 / 255);
const LINE = rgb(229 / 255, 231 / 255, 235 / 255);
const REP = { name: 'Mr. Kuzman', wa: 'WhatsApp +507 6070-0844', email: 'kuzman@hotpty.com' };

const clip = (s, n = 120) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
// own copy of the bytes: small Buffers live inside Node's shared pool, and pdf-lib ignores their byteOffset
const bytes = (b64) => Uint8Array.from(Buffer.from(b64, 'base64'));
const phone = (s) => clip(String(s ?? '').replace(/[^\d+()\-.\s]/g, ''), 30);
const mail = (s) => { const v = clip(s, 120); return /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/.test(v) ? v : ''; };

/* ---------- the link payload ---------- */

function encode(q) {
  const o = { v: 1, b: q.b, i: q.items, n: q.name, c: q.company, k: q.country, w: q.whatsapp, e: q.email, o: q.notes, t: q.client, l: q.lang, d: q.at };
  return Buffer.from(JSON.stringify(o), 'utf8').toString('base64url');
}

function decode(d) {
  if (!d || typeof d !== 'string' || d.length > 12000) return null;
  try { return JSON.parse(Buffer.from(d, 'base64url').toString('utf8')); } catch (e) { return null; }
}

// raw: link payload ({b,i,n,c,...}) or alert event ({brand,items:{sku:qty},form,...}); returns null when unusable
function normalize(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw.b || raw.brand;
  if (!BRAND[b]) return null;
  const list = Array.isArray(raw.i) ? raw.i : Object.entries(raw.items && typeof raw.items === 'object' ? raw.items : {});
  const items = [];
  for (const row of list.slice(0, 60)) {
    if (!Array.isArray(row)) continue;
    const [sku, q] = row;
    const p = CATALOG[sku];
    if (!p || p.b !== b) continue;            // the brands never mix
    items.push([sku, Math.max(1, Math.min(99999, Math.round(+q) || 1))]);
  }
  if (!items.length) return null;
  const f = raw.form && typeof raw.form === 'object' ? raw.form : {};
  const who = raw.who && typeof raw.who === 'object' ? raw.who : {};
  const at = new Date(raw.d || raw.at || Date.now());
  return {
    b, items,
    name: clip(raw.n ?? f.name), company: clip(raw.c ?? f.company), country: clip(raw.k ?? f.country, 60),
    whatsapp: phone(raw.w ?? (f.whatsapp || who.whatsapp)), email: mail(raw.e ?? (f.email || who.email)),
    notes: clip(raw.o ?? f.notes, 600), client: clip(raw.t ?? raw.client, 80), lang: clip(raw.l ?? raw.lang, 5),
    at: isNaN(at) ? new Date().toISOString() : at.toISOString(),
  };
}

function parts(iso) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { ymd: `${p.year}${p.month}${p.day}`, hm: `${p.hour === '24' ? '00' : p.hour}${p.minute}` };
}

function fileName(q) {
  const who = (q.company || q.name || 'client').normalize('NFD').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'client';
  return `Quote-${BRAND[q.b]}-${who}-${parts(q.at).ymd}.pdf`;
}

/* ---------- EAN-13 / UPC-A ---------- */

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const R = L.map((p) => p.replace(/./g, (c) => (c === '0' ? '1' : '0')));
const G = R.map((p) => p.split('').reverse().join(''));
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

function eanBits(code) {
  let s = String(code || '').replace(/\D/g, '');
  if (s.length === 12) s = '0' + s;                       // UPC-A is EAN-13 with a leading 0
  if (s.length !== 13) return null;
  const d = s.split('').map(Number);
  const sum = d.slice(0, 12).reduce((a, x, i) => a + x * (i % 2 ? 3 : 1), 0);
  if ((10 - (sum % 10)) % 10 !== d[12]) return null;      // wrong check digit: print the number only
  const par = PARITY[d[0]];
  let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (par[i - 1] === 'L' ? L : G)[d[i]];
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += R[d[i]];
  return bits + '101';
}

/* ---------- PDF ---------- */

async function buildPdf(q) {
  const pdf = await PDFDocument.create();
  const title = `Quote request · ${q.company || q.name || 'Client'} · ${BRAND[q.b]}`;
  pdf.setTitle(title);
  pdf.setAuthor(q.company || q.name || '');
  pdf.setSubject(`${BRAND[q.b]} audio — prices and availability on request`);
  pdf.setCreator(`${BRAND[q.b]} audio catalog`);
  pdf.setProducer('pdf-lib');
  pdf.setCreationDate(new Date(q.at));

  const F = await pdf.embedFont(StandardFonts.Helvetica);
  const FB = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ok = new Set(F.getCharacterSet());
  const safe = (s) => [...String(s ?? '')].filter((ch) => ok.has(ch.codePointAt(0))).join('');
  const width = (s, size, font = F) => font.widthOfTextAtSize(safe(s), size);
  const logo = await pdf.embedPng(bytes(ASSETS.logo[q.b]));
  const thumbs = {};
  const thumb = async (sku) => {
    if (!(sku in thumbs)) thumbs[sku] = ASSETS.thumbs[sku] ? await pdf.embedJpg(bytes(ASSETS.thumbs[sku])) : null;
    return thumbs[sku];
  };

  const W = 612, H = 792, M = 42;
  const accent = ACCENT[q.b];
  const when = new Date(q.at);
  const dateTxt = when.toLocaleDateString('en-US', { timeZone: TZ, month: 'long', day: 'numeric', year: 'numeric' });
  const { ymd, hm } = parts(q.at);
  const ref = `Ref. ${q.b.toUpperCase()}-${ymd}-${hm}`;

  const hasBC = q.items.some(([s]) => CATALOG[s].bc);
  const hasMC = q.items.some(([s]) => CATALOG[s].mc > 1);
  // columns (right edges for numbers)
  const colQty = W - M - (hasMC ? 62 : 0);
  const colCtn = W - M;
  const colPcs = colQty - 66;
  const colBC = (hasMC ? colPcs - 60 : colQty - 76) - 98;

  const text = (page, s, x, y, size, font = F, color = INK) => page.drawText(safe(s), { x, y, size, font, color });
  const right = (page, s, x, y, size, font = F, color = INK) => text(page, s, x - width(s, size, font), y, size, font, color);
  const wrap = (s, size, max) => {
    const out = []; let line = '';
    for (const w of safe(s).split(' ')) {
      const t = line ? line + ' ' + w : w;
      if (width(t, size) > max && line) { out.push(line); line = w; } else line = t;
    }
    if (line) out.push(line);
    return out;
  };

  const pages = [];
  const newPage = (first) => {
    const page = pdf.addPage([W, H]);
    pages.push(page);
    let y = H - M;
    if (q.b === 'wh') {
      const h = first ? 22 : 15, w = (logo.width / logo.height) * h;
      page.drawImage(logo, { x: M, y: y - h, width: w, height: h });
    } else {
      const s = first ? 36 : 24;
      page.drawImage(logo, { x: M, y: y - s, width: s, height: s });
    }
    if (first) {
      right(page, 'QUOTE REQUEST', W - M, y - 14, 15, FB);
      right(page, dateTxt, W - M, y - 29, 9.5, F, MUTED);
      right(page, ref, W - M, y - 41, 8.5, F, MUTED);
      y -= 54;
    } else {
      right(page, `Quote request · ${q.company || q.name || ''} (continued)`, W - M, y - 14, 9, F, MUTED);
      y -= 34;
    }
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1.5, color: accent });
    return { page, y: y - 22 };
  };

  let { page, y } = newPage(true);

  // who asks, who answers
  text(page, 'FROM', M, y, 7.5, FB, MUTED);
  text(page, 'TO', W / 2 + 24, y, 7.5, FB, MUTED);
  y -= 16;
  text(page, q.company || q.name || '—', M, y, 13, FB);
  text(page, REP.name, W / 2 + 24, y, 11, FB);
  y -= 14;
  const left = [q.company && q.name ? q.name : '', q.country, q.whatsapp ? `WhatsApp ${q.whatsapp}` : '', q.email].filter(Boolean);
  const rightCol = [REP.wa, REP.email];
  for (let k = 0; k < Math.max(left.length, rightCol.length); k++) {
    if (left[k]) text(page, left[k], M, y, 10, F, INK);
    if (rightCol[k]) text(page, rightCol[k], W / 2 + 24, y, 9.5, F, MUTED);
    y -= 13;
  }
  if (q.notes) {
    y -= 8;
    text(page, 'NOTES', M, y, 7.5, FB, MUTED);
    y -= 13;
    for (const ln of wrap(q.notes, 9.5, W - 2 * M).slice(0, 6)) { text(page, ln, M, y, 9.5, F, INK); y -= 12.5; }
  }
  y -= 16;

  const header = () => {
    text(page, 'MODEL', M + 48, y, 7.5, FB, MUTED);
    if (hasBC) text(page, 'BARCODE', colBC, y, 7.5, FB, MUTED);
    if (hasMC) right(page, 'PCS / CTN', colPcs, y, 7.5, FB, MUTED);
    right(page, 'QTY (PCS)', colQty, y, 7.5, FB, MUTED);
    if (hasMC) right(page, 'CARTONS', colCtn, y, 7.5, FB, MUTED);
    y -= 7;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.8, color: INK });
    y -= 6;
  };
  header();

  let units = 0, cartons = 0;
  const ROW = 48;
  for (const [sku, qty] of q.items) {
    if (y - ROW < M + 70) { ({ page, y } = newPage(false)); header(); }
    const p = CATALOG[sku];
    const top = y, mid = top - ROW / 2;
    const img = await thumb(sku);
    if (img) {
      page.drawImage(img, { x: M, y: mid - 19, width: 38, height: 38 });
      page.drawRectangle({ x: M, y: mid - 19, width: 38, height: 38, borderColor: LINE, borderWidth: 0.6 });
    }
    text(page, sku, M + 48, mid + 3, 10.5, FB);
    const desc = wrap(p.name, 8.5, (hasBC ? colBC : colPcs - 60) - (M + 48) - 8)[0] || '';
    text(page, desc, M + 48, mid - 9, 8.5, F, MUTED);
    if (hasBC && p.bc) {
      const bits = eanBits(p.bc);
      if (bits) {
        const mw = 0.95, bh = 20;
        let x = colBC;
        for (let k = 0; k < bits.length; k++) if (bits[k] === '1') page.drawRectangle({ x: x + k * mw, y: mid - 5, width: mw, height: bh, color: INK });
      }
      text(page, String(p.bc), colBC, mid - 13, 7.5, F, bits ? INK : MUTED);
    }
    const mc = p.mc > 1 ? p.mc : 1;
    if (hasMC) right(page, mc > 1 ? String(mc) : '1', colPcs, mid - 3, 10, F, MUTED);
    right(page, qty.toLocaleString('en-US'), colQty, mid - 3, 11, FB);
    const ctn = Math.ceil(qty / mc);
    if (hasMC) right(page, ctn.toLocaleString('en-US'), colCtn, mid - 3, 10, F, INK);
    units += qty; cartons += ctn;
    y = top - ROW;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.6, color: LINE });
  }

  if (y - 40 < M + 50) ({ page, y } = newPage(false));
  y -= 18;
  text(page, 'Total', M + 48, y, 10.5, FB);
  text(page, `${q.items.length} ${q.items.length === 1 ? 'model' : 'models'}`, M + 90, y, 9, F, MUTED);
  right(page, units.toLocaleString('en-US'), colQty, y, 11, FB);
  if (hasMC) right(page, cartons.toLocaleString('en-US'), colCtn, y, 10.5, FB);

  // footer on every page
  pages.forEach((pg, k) => {
    pg.drawLine({ start: { x: M, y: M + 18 }, end: { x: W - M, y: M + 18 }, thickness: 0.6, color: LINE });
    text(pg, `Prices and availability on request. This is a quote request, not an invoice. · ${BRAND[q.b]} audio catalog`, M, M + 5, 7.5, F, MUTED);
    right(pg, `Page ${k + 1} of ${pages.length}`, W - M, M + 5, 7.5, F, MUTED);
  });

  return pdf.save();
}

module.exports = { encode, decode, normalize, buildPdf, fileName, eanBits };
