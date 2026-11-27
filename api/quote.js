// GET /quote.pdf?d=...  →  the client's quote as a printable PDF (the data travels in the link).
const { decode, normalize, buildPdf, fileName } = require('./_quote.js');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.setHeader('Allow', 'GET'); return res.status(405).end(); }
  const d = (req.query && req.query.d) || new URL(req.url, 'http://local').searchParams.get('d');
  const q = normalize(decode(d));
  if (!q) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(400).end('This quote link is incomplete. Please ask the client to send it again.');
  }
  const pdf = Buffer.from(await buildPdf(q));
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${fileName(q)}"`);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('X-Robots-Tag', 'noindex');
  return res.status(200).end(req.method === 'HEAD' ? undefined : pdf);
};
