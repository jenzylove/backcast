// Turns what a visitor typed into a bare domain, or says plainly why it is not one.
// Accepts a link, an email address, upper case, a trailing dot. Returns { domain } or { error: 'one plain sentence' }.
const NOT_A_DOMAIN = 'That does not look like a web address, so try one such as bhp.com.';

export function cleanDomain(input) {
  let s = String(input === undefined || input === null ? '' : input).trim().toLowerCase();
  if (!s) return { error: 'Type a web address first, such as bhp.com.' };
  if (s.length > 300) return { error: NOT_A_DOMAIN };
  if (s.includes('@')) s = s.slice(s.lastIndexOf('@') + 1); // an email address: keep the part after the @
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(s)) { try { s = new URL(s).hostname; } catch (e) { return { error: NOT_A_DOMAIN }; } }
  else s = s.split(/[/?#]/)[0];
  s = s.replace(/:\d+$/, '').replace(/\.+$/, '').replace(/^www\./, '');
  if (s.length < 3 || s.length > 253 || /\s/.test(s)) return { error: NOT_A_DOMAIN };
  const labels = s.split('.');
  if (labels.length < 2) return { error: NOT_A_DOMAIN };
  if (!labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return { error: NOT_A_DOMAIN };
  if (!/^[a-z]{2,}$/.test(labels[labels.length - 1]) && !/^xn--[a-z0-9-]+$/.test(labels[labels.length - 1])) return { error: NOT_A_DOMAIN };
  return { domain: s };
}
