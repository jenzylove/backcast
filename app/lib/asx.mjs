// Reads app/data/asx.json once and answers the questions every route asks of it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'asx.json');
let cache = null;
export function asx() {
  if (!cache) {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    d.byProvider = new Map(d.providers.map((p) => [p.id, p]));
    d.bySymbol = new Map(d.companies.map((c) => [c.symbol, c]));
    d.byDomain = new Map(d.companies.filter((c) => c.domain).map((c) => [c.domain, c]));
    cache = d;
  }
  return cache;
}
export const ROLES = ['front', 'dns', 'mail'];
export const onProvider = (c, id, role = 'any') => (role === 'any' ? ROLES.some((r) => c.on[r].includes(id)) : c.on[role].includes(id));
export function exposure(id) {
  const d = asx();
  const cs = d.companies.filter((c) => onProvider(c, id));
  return { companies: cs.length, market_cap_aud: cs.reduce((a, c) => a + c.market_cap_aud, 0) };
}
