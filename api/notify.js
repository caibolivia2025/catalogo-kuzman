// Alerts for Mr. Kuzman's audio catalog (Vercel Function, no dependencies).
//
// The page posts three kinds of event to /api/notify:
//   open     the client opened the catalog (at most once every 30 min per client)
//   summary  what the client looked at, sent when they leave the page
//   quote    the client sent a quote by WhatsApp or email
// Every event carries the client's details from the welcome screen (name, company, country, WhatsApp, email);
// they show as a contact card on top of each alert, and a reply goes straight to the client's email.
// Each one becomes an email. WhatsApp alerts will come through JoeyBot (WhatsApp Cloud API) once its number is live.
//
// Email goes out through the first sender that is configured (no domain / DNS needed for Gmail):
//   Gmail (Google Workspace):  SMTP_USER = the account, SMTP_PASS = its app password (SMTP_HOST optional)
//   Resend:                    RESEND_API_KEY (needs a verified sending domain)
// Without either, alerts are skipped and the site keeps working.
//
// Other environment variables (Vercel → Project → Settings → Environment Variables):
//   ALERT_TO           recipients, comma separated            (default: kuzman@hotpty.com)
//   ALERT_CC           optional copy, comma separated
//   ALERT_FROM         sender name/address for Resend         (default: Catálogo de Audio <alertas@audio.hotpty.com>)

const CATALOG = require('./_catalog.json'); // { SKU: { b: 'wh' | 'rca', name, bc?, mc? } }
const QUOTE = require('./_quote.js');       // printable quote PDF, attached to the quote alert

const TZ = 'America/Panama';
const LIMIT = 16 * 1024;
const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
const TO = list(process.env.ALERT_TO || 'kuzman@hotpty.com');
const CC = list(process.env.ALERT_CC);
const FROM = process.env.ALERT_FROM || 'Catálogo de Audio <alertas@audio.hotpty.com>';

const BRAND = { wh: 'Westinghouse', rca: 'RCA', all: 'Inicio (aún no elige marca)' };
const BRAND_COLOR = { wh: '#0b3c8c', rca: '#ba0c2f' };
const LANG = { en: 'English', fr: 'Français', nl: 'Nederlands' };
const REGION = new Intl.DisplayNames(['es'], { type: 'region' });

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clip = (s, n = 120) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const known = (sku) => Object.prototype.hasOwnProperty.call(CATALOG, sku);
const MAIL_RX = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;
const phone = (s) => clip(String(s ?? '').replace(/[^\d+()\-.\s]/g, ''), 30);
const mail = (s) => { const v = clip(s, 120); return MAIL_RX.test(v) ? v : ''; };

// the client's details: from the catalog's welcome screen (ev.who), updated by the quote form (ev.form)
function contactOf(ev) {
  const w = ev.who && typeof ev.who === 'object' ? ev.who : {};
  const f = ev.form && typeof ev.form === 'object' ? ev.form : {};
  const c = {
    name: clip(f.name || w.name, 80), company: clip(f.company || w.company, 80), country: clip(f.country || w.country, 60),
    whatsapp: phone(f.whatsapp || w.whatsapp), email: mail(f.email || w.email),
  };
  c.waDigits = c.whatsapp.replace(/\D/g, '');
  return c;
}

function when(d = new Date()) {
  return d.toLocaleString('es-PA', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function device(ua = '') {
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android (celular)' : 'Android (tablet)';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Linux/.test(ua)) return 'Linux';
  return '';
}

function place(h) {
  const city = h['x-vercel-ip-city'] ? decodeURIComponent(h['x-vercel-ip-city']) : '';
  let country = '';
  try { country = h['x-vercel-ip-country'] ? REGION.of(h['x-vercel-ip-country']) : ''; } catch (e) { /* unknown code */ }
  return [city, country].filter(Boolean).join(', ');
}

function minutes(secs) {
  const s = Math.max(0, Math.round(+secs || 0));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

function sameOrigin(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
  const src = req.headers.origin || req.headers.referer || '';
  if (!host || !src) return false;
  try { return new URL(src).host.toLowerCase() === host; } catch (e) { return false; }
}

async function readJson(req) {
  let b = req.body;
  if (b && typeof b === 'object' && !Buffer.isBuffer(b)) return b;
  if (Buffer.isBuffer(b)) b = b.toString('utf8');
  if (typeof b !== 'string') {
    b = '';
    for await (const chunk of req) { b += chunk; if (b.length > LIMIT) break; }
  }
  if (!b || b.length > LIMIT) return null;
  try { return JSON.parse(b); } catch (e) { return null; }
}

/* ---------- email layout ---------- */

function pill(b) {
  if (!BRAND_COLOR[b]) return esc(BRAND[b] || '');
  return `<span style="display:inline-block;background:${BRAND_COLOR[b]};color:#fff;font-size:11px;font-weight:700;letter-spacing:.04em;padding:3px 8px;border-radius:3px">${esc(BRAND[b])}</span>`;
}

function rows(pairs) {
  return pairs.filter(([, v]) => v).map(([k, v]) =>
    `<tr><td style="padding:7px 0;color:#6b7280;font-size:13px;width:120px;vertical-align:top">${esc(k)}</td><td style="padding:7px 0;color:#111827;font-size:14px">${v}</td></tr>`).join('');
}

function models(items, base) {
  // items: [{ sku, note }]
  return items.map(({ sku, note }) => {
    const p = CATALOG[sku];
    return `<tr>
<td style="padding:8px 12px 8px 0;width:56px;vertical-align:middle"><img src="${base}/thumbs/${encodeURIComponent(sku)}.jpg" width="56" height="56" alt="" style="display:block;border-radius:4px;border:1px solid #e5e7eb"></td>
<td style="padding:8px 0;vertical-align:middle"><div style="font-size:14px;font-weight:700;color:#111827">${esc(sku)}</div><div style="font-size:12px;color:#6b7280">${esc(p.name)} · ${esc(BRAND[p.b])}</div></td>
<td style="padding:8px 0;vertical-align:middle;text-align:right;font-size:13px;color:#111827;white-space:nowrap">${note}</td></tr>`;
  }).join('');
}

function page({ eyebrow, title, body, tip }) {
  return `<!doctype html><html><body style="margin:0;padding:24px 12px;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border-radius:8px;border:1px solid #e5e7eb">
<tr><td style="padding:26px 28px 8px">
<div style="font-size:11px;font-weight:700;letter-spacing:.12em;color:#6b7280;text-transform:uppercase">${esc(eyebrow)}</div>
<div style="margin-top:8px;font-size:22px;line-height:1.25;font-weight:700;color:#111827">${title}</div>
</td></tr>
<tr><td style="padding:10px 28px 8px">${body}</td></tr>
${tip ? `<tr><td style="padding:6px 28px 24px"><div style="background:#f9fafb;border-left:3px solid #111827;padding:10px 12px;font-size:13px;color:#374151">${tip}</div></td></tr>` : '<tr><td style="padding:0 0 18px"></td></tr>'}
</table>
<div style="max-width:560px;padding:12px 4px;font-size:11px;color:#9ca3af">Aviso automático del catálogo de audio · Latin Trading</div>
</td></tr></table></body></html>`;
}

function contactCard(c) {
  if (!c.name && !c.company && !c.whatsapp && !c.email) return '';
  const sub = [c.company, c.country].filter(Boolean).map(esc).join(' · ');
  const btn = (href, label, bg) => `<a href="${esc(href)}" style="display:inline-block;margin:12px 8px 0 0;background:${bg};color:#ffffff;text-decoration:none;font-size:13px;font-weight:700;padding:9px 14px;border-radius:6px">${label}</a>`;
  const lines = [c.whatsapp ? `WhatsApp: <b>${esc(c.whatsapp)}</b>` : '', c.email ? `Correo: <a href="mailto:${esc(c.email)}" style="color:#111827">${esc(c.email)}</a>` : ''].filter(Boolean);
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:2px 0 14px;background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px"><tr><td style="padding:14px 16px">
<div style="font-size:11px;font-weight:700;letter-spacing:.1em;color:#6b7280;text-transform:uppercase">Cliente</div>
<div style="margin-top:4px;font-size:16px;font-weight:700;color:#111827">${esc(c.name || c.company)}</div>
${sub ? `<div style="font-size:13px;color:#374151;margin-top:2px">${sub}</div>` : ''}
${lines.length ? `<div style="font-size:13px;color:#374151;margin-top:8px;line-height:1.6">${lines.join('<br>')}</div>` : ''}
${c.waDigits.length >= 7 ? btn(`https://wa.me/${c.waDigits}`, 'Escribirle por WhatsApp', '#1c8c4c') : ''}${c.email ? btn(`mailto:${c.email}`, 'Responder por correo', '#111827') : ''}
</td></tr></table>`;
}

function contactText(c) {
  return [
    [c.name, c.company, c.country].filter(Boolean).join(' · '),
    c.whatsapp ? `WhatsApp: ${c.whatsapp}` : '', c.email ? `Correo: ${c.email}` : '',
  ].filter(Boolean).join('\n');
}

/* ---------- the three alerts ---------- */

function build(ev, ctx) {
  const c = contactOf(ev);
  const name = c.name || ev.client || 'Alguien con el link general';
  const who = c.name && c.company ? `${c.name} (${c.company})` : name;
  const whoHtml = `<b>${esc(name)}</b>`;
  const card = contactCard(c);
  const ctext = contactText(c);
  const at = when();

  if (ev.type === 'open') {
    const b = ev.brand in BRAND ? ev.brand : 'all';
    return {
      subject: `👀 ${who} abrió el catálogo`,
      html: page({
        eyebrow: 'Catálogo abierto',
        title: `${whoHtml} abrió el catálogo`,
        body: `${card}<table role="presentation" width="100%" cellspacing="0" cellpadding="0">${rows([
          ['Entró a', b === 'all' ? esc(BRAND.all) : pill(b)],
          ['Cuándo', esc(at)],
          ['Desde', esc([ctx.place, ctx.device].filter(Boolean).join(' · '))],
          ['Idioma', esc(LANG[ev.lang] || ev.lang || '')],
        ])}</table>`,
        tip: 'Cuando cierre el catálogo te llega otro aviso con los modelos que vio.',
      }),
      text: `${who} abrió el catálogo (${BRAND[b]}).\n${ctext ? ctext + '\n' : ''}Cuándo: ${at}\nDesde: ${[ctx.place, ctx.device].filter(Boolean).join(' · ')}`,
      wa: `👀 ${who} abrió el catálogo (${b === 'all' ? 'inicio' : BRAND[b]})${ctx.place ? ' · ' + ctx.place : ''}`,
    };
  }

  if (ev.type === 'summary') {
    const views = Object.entries(ev.views && typeof ev.views === 'object' ? ev.views : {})
      .filter(([s]) => known(s)).map(([s, n]) => [s, Math.max(1, Math.min(99, Math.round(+n) || 1))])
      .sort((a, b) => b[1] - a[1]).slice(0, 40);
    const likes = (Array.isArray(ev.likes) ? ev.likes : []).filter(known).slice(0, 40);
    const seen = new Set(views.map(([s]) => s));
    const items = views.map(([s, n]) => ({ sku: s, n }))
      .concat(likes.filter((s) => !seen.has(s)).map((s) => ({ sku: s, n: 0 })));
    if (!items.length) return null;
    const brands = [...new Set(items.map((i) => CATALOG[i.sku].b))];
    const nv = views.length;
    const head = nv ? `vio ${nv} ${nv === 1 ? 'modelo' : 'modelos'}` : `marcó ${likes.length} ${likes.length === 1 ? 'favorito' : 'favoritos'}`;
    return {
      subject: `📋 ${who} ${head}${nv && likes.length ? ` · ♥ ${likes.length}` : ''}`,
      html: page({
        eyebrow: 'Resumen de la visita',
        title: `${whoHtml} ${esc(head)}`,
        body: `${card}<table role="presentation" width="100%" cellspacing="0" cellpadding="0">${models(items.map(({ sku, n }) => ({
          sku,
          note: [n > 1 ? `${n} veces` : n === 1 ? '1 vez' : '', likes.includes(sku) ? '<span style="color:#ba0c2f">♥ favorito</span>' : ''].filter(Boolean).join(' · '),
        })), ctx.base)}</table>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:10px;border-top:1px solid #e5e7eb">${rows([
          ['Marcas', brands.map(pill).join(' ')],
          ['Tiempo', esc(minutes(ev.secs))],
          ['Cuándo', esc(at)],
        ])}</table>`,
        tip: likes.length ? 'Los favoritos son los modelos que más le interesaron: buen punto de partida para escribirle.' : '',
      }),
      text: `${who} ${head}:\n${ctext ? ctext + '\n\n' : ''}` + items.map(({ sku, n }) => `• ${sku} — ${CATALOG[sku].name}${n > 1 ? ` (${n} veces)` : ''}${likes.includes(sku) ? ' ♥' : ''}`).join('\n') + `\nTiempo: ${minutes(ev.secs)}`,
      wa: `📋 ${who} ${head}: ${items.slice(0, 8).map((i) => i.sku + (likes.includes(i.sku) ? ' ♥' : '')).join(', ')}${items.length > 8 ? '…' : ''}`,
    };
  }

  if (ev.type === 'quote') {
    const b = ev.brand === 'wh' || ev.brand === 'rca' ? ev.brand : '';
    const items = Object.entries(ev.items && typeof ev.items === 'object' ? ev.items : {})
      .filter(([s]) => known(s)).map(([s, q]) => [s, Math.max(1, Math.min(99999, Math.round(+q) || 1))]).slice(0, 60);
    if (!items.length) return null;
    const f = ev.form && typeof ev.form === 'object' ? ev.form : {};
    const company = clip(f.company) || who;
    const units = items.reduce((a, [, q]) => a + q, 0);
    const via = ev.via === 'email' ? 'email' : 'whatsapp';
    return {
      subject: `🧾 Cotización de ${company}${b ? ` · ${BRAND[b]}` : ''} · ${units} ${units === 1 ? 'unidad' : 'unidades'}`,
      html: page({
        eyebrow: 'Pedido de cotización',
        title: `<b>${esc(company)}</b> pidió cotización`,
        body: `${card}<table role="presentation" width="100%" cellspacing="0" cellpadding="0">${models(items.map(([sku, q]) => {
          const mc = CATALOG[sku].mc > 1 ? CATALOG[sku].mc : 0;
          return { sku, note: `<b>${q}</b> ${q === 1 ? 'unidad' : 'unidades'}` + (mc ? `<br><span style="color:#6b7280;font-size:12px">${Math.ceil(q / mc)} ${Math.ceil(q / mc) === 1 ? 'caja' : 'cajas'} × ${mc}</span>` : '') };
        }), ctx.base)}
<tr><td></td><td style="padding:10px 0;border-top:1px solid #e5e7eb;font-size:13px;color:#6b7280">${items.length} ${items.length === 1 ? 'modelo' : 'modelos'}</td><td style="padding:10px 0;border-top:1px solid #e5e7eb;text-align:right;font-size:14px;color:#111827"><b>${units}</b> en total</td></tr></table>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:6px">${rows([
          ['Marca', b ? pill(b) : ''],
          ['Notas', esc(clip(f.notes, 500))],
          ['Enviada por', via === 'email' ? 'Correo (la copió para enviártela)' : 'WhatsApp'],
          ['Cuándo', esc(at)],
          ['PDF', ctx.pdfUrl ? `<a href="${esc(ctx.pdfUrl)}" style="color:#111827;font-weight:700">Abrir para imprimir</a> · también va adjunto` : ''],
        ])}</table>`,
        tip: via === 'email'
          ? 'El cliente copió la cotización para mandártela por correo. Si no te llega pronto, escríbele.'
          : 'El cliente te la mandó por WhatsApp desde su teléfono: búscala en tus chats. El PDF adjunto está listo para imprimir.',
      }),
      text: `Cotización de ${company}${b ? ` (${BRAND[b]})` : ''}:\n` + items.map(([s, q]) => `• ${q} × ${s} — ${CATALOG[s].name}`).join('\n') +
        `\n\n${ctext}` + (f.notes ? `\nNotas: ${clip(f.notes, 500)}` : ''),
      wa: `🧾 Cotización de ${company}${b ? ` (${BRAND[b]})` : ''}: ${items.map(([s, q]) => `${q}× ${s}`).join(', ')}`,
    };
  }
  return null;
}

/* ---------- senders ---------- */

async function email(msg) {
  if (process.env.SMTP_USER && process.env.SMTP_PASS) return gmail(msg);
  const key = process.env.RESEND_API_KEY;
  if (!key) return 'off';
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM, to: TO, ...(CC.length ? { cc: CC } : {}), ...(msg.replyTo ? { reply_to: msg.replyTo } : {}), subject: msg.subject, html: msg.html, text: msg.text,
      ...(msg.attachments ? { attachments: msg.attachments } : {}) }),
    signal: AbortSignal.timeout(8000),
  });
  return r.ok ? 'ok' : `error ${r.status} ${(await r.text()).slice(0, 200)}`;
}

// Gmail / Google Workspace over SMTP: the alert comes from that account, no DNS changes needed
async function gmail(msg) {
  const nodemailer = require('nodemailer');
  const user = (process.env.SMTP_USER || '').trim();
  const t = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com', port: 465, secure: true,
    // Google shows the app password as 4 groups of 4 letters; accept it pasted with spaces
    auth: { user, pass: (process.env.SMTP_PASS || '').replace(/\s+/g, '') },
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 10000,
  });
  await t.sendMail({
    from: { name: 'Catálogo de Audio', address: user }, to: TO, ...(CC.length ? { cc: CC } : {}), ...(msg.replyTo ? { replyTo: msg.replyTo } : {}),
    subject: msg.subject, html: msg.html, text: msg.text,
    attachments: (msg.attachments || []).map((a) => ({ filename: a.filename, content: a.content, encoding: 'base64', contentType: 'application/pdf' })),
  });
  return 'ok (gmail)';
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).end(); }
  if (!sameOrigin(req)) return res.status(403).end();
  const ev = await readJson(req);
  if (!ev || !['open', 'summary', 'quote'].includes(ev.type)) return res.status(204).end();
  ev.client = clip(ev.client, 80);

  const h = req.headers;
  const host = String(h['x-forwarded-host'] || h.host || '').split(',')[0].trim();
  const proto = String(h['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const base = `${proto}://${host}`;
  const q = ev.type === 'quote' ? QUOTE.normalize(ev) : null;
  const msg = build(ev, { place: place(h), device: device(h['user-agent']), base, pdfUrl: q ? `${base}/quote.pdf?d=${QUOTE.encode(q)}` : '' });
  if (!msg) return res.status(204).end();
  const replyTo = contactOf(ev).email;
  if (replyTo) msg.replyTo = replyTo;
  if (q) {
    try { msg.attachments = [{ filename: QUOTE.fileName(q), content: Buffer.from(await QUOTE.buildPdf(q)).toString('base64') }]; }
    catch (e) { console.log(JSON.stringify({ pdf: 'error', message: e.message })); }
  }

  const mail = await email(msg).catch((e) => `error ${e.message}`);
  console.log(JSON.stringify({ type: ev.type, client: ev.client || '-', mail }));
  if (process.env.ALERT_DEBUG === '1') return res.status(200).json({ mail, ...msg });
  return res.status(204).end();
};
