// Local server for the Backcast app. Serves site/ and mounts every api/<name>.mjs at /api/<name>,
// with the same (req, res) shape the functions get on the host: req.query, res.status(n).json(x).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const site = path.join(root, 'site');
const port = Number(process.env.PORT || 4310);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.glb': 'model/gltf-binary', '.mp4': 'video/mp4', '.webm': 'video/webm', '.txt': 'text/plain; charset=utf-8' };

function wrap(res) {
  res.status = (n) => { res.statusCode = n; return res; };
  res.json = (x) => { if (!res.getHeader('content-type')) res.setHeader('content-type', 'application/json; charset=utf-8'); res.end(JSON.stringify(x)); return res; };
  res.send = (x) => { res.end(typeof x === 'string' || Buffer.isBuffer(x) ? x : JSON.stringify(x)); return res; };
  return res;
}

async function api(name, req, res, url) {
  const file = path.join(root, 'api', name + '.mjs');
  if (!/^[a-z0-9-]+$/.test(name) || !fs.existsSync(file)) return wrap(res).status(404).json({ error: 'No such route.' });
  req.query = Object.fromEntries(url.searchParams.entries());
  try {
    // A fresh import on every call while developing, so an edited route is picked up without a restart.
    const mod = await import(pathToFileURL(file).href + '?t=' + fs.statSync(file).mtimeMs);
    await mod.default(req, wrap(res));
  } catch (e) {
    console.error('api', name, e);
    if (!res.headersSent) wrap(res).status(500).json({ error: 'Something went wrong on our side. Please try again.' });
  }
}

function statics(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p.includes('..')) { res.statusCode = 400; return res.end('Bad path.'); }
  let file = path.join(site, p);
  // Clean links, as on the host: /app -> /app.html or /app/index.html
  const tries = [file, file + '.html', path.join(file, 'index.html')];
  file = tries.find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
  if (!file) { res.statusCode = 404; res.setHeader('content-type', 'text/html; charset=utf-8'); const nf = path.join(site, '404.html'); return res.end(fs.existsSync(nf) ? fs.readFileSync(nf) : 'Page not found.'); }
  res.setHeader('content-type', TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream');
  res.setHeader('cache-control', 'no-store');
  fs.createReadStream(file).pipe(res);
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) return api(url.pathname.slice(5).replace(/\/$/, ''), req, res, url);
  return statics(req, res, url);
}).listen(port, () => console.log(`Backcast app on http://localhost:${port} (pid ${process.pid})`));
