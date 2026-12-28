import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ok, fail } from '../lib/http.mjs';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'hwl.json');
let cache = null;

export default async function handler(req, res) {
  const id = String((req.query && req.query.case) || 'hwl').toLowerCase();
  if (id !== 'hwl') return fail(res, 404, 'We have no replay by that name.');
  if (!cache) cache = JSON.parse(fs.readFileSync(file, 'utf8'));
  const { method, read_at, ...body } = cache;
  ok(res, body, 'public, s-maxage=3600, stale-while-revalidate=86400');
}
