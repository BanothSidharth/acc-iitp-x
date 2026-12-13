export default function handler(req, res) {
  res.status(200).json({ ok: true, runtime: process.version, url: req.url });
}
