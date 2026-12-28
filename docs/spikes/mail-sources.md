# Mail records engine: sources

Topic EMAIL_SECURITY_GENERAL. Handler `mailSecurity` in `src/engines/mail/service.mjs`. Every lookup goes through `src/lib/doh.mjs`.

## Sources

| Source | URL pattern | Fresh |
| --- | --- | --- |
| Cloudflare DNS over HTTPS (first route) | `https://cloudflare-dns.com/dns-query?name=<name>&type=<type>` with `accept: application/dns-json` | live, each call (30 second memo in doh.mjs) |
| Google Public DNS over HTTPS (second route, and the link we show) | `https://dns.google/resolve?name=<name>&type=<type>` | live |

No key, no account. The Cloudflare URL needs the accept header, so a browser cannot open it; `source_url` is the same lookup on dns.google, which a person can open.

## What one call reads

- The scored lookup: the name and type asked, mapped as below. Timeout 2.5 s per resolver.
- The mail picture of the domain, in parallel: MX at the domain, TXT at the domain (SPF), TXT at `_dmarc.<domain>`. When DKIM is asked with no selector, also TXT at `<s>._domainkey.<domain>` for s in default, google, selector1, selector2, k1, s1. These wait at most 950 ms from the start of the call; a late part is left out with a limitation line.

## Mapping of mail words

- DMARC: TXT at `_dmarc.<domain>`; not added twice when the name already starts with `_dmarc.`.
- SPF: TXT at the domain (type 99 is retired; the status is the same either way).
- DKIM: TXT at `<selector>._domainkey.<domain>` when a selector is given or the name already holds `._domainkey.`; otherwise TXT at the domain itself.
- MTA-STS: TXT at `_mta-sts.<domain>`. TLSRPT: TXT at `_smtp._tls.<domain>`. BIMI: TXT at `default._bimi.<domain>`.
- Any DNS type by name (MX, TXT, A, AAAA, NS, CAA, SOA, SRV, PTR, CNAME, HINFO, ...) or by number (TYPE257).

## Checked by hand (25 Dec 2026)

- `gmail.com MX`: NOERROR, 5 hosts, first gmail-smtp-in.l.google.com priority 5. Same on dns.google.
- `_dmarc.gmail.com TXT`: NOERROR, `v=DMARC1; p=none; sp=quarantine; ...`.
- `_dmarc.info.cern.ch TXT`: NXDOMAIN on both resolvers, so a DMARC lookup there is `lookup_ok: false`.
- `_dmarc.usm.ac.id TXT`: NOERROR with no record, so `lookup_ok: true` and the answer says no DMARC record.
- `neverssl.com MX`: NOERROR, no records (a domain with no mail at all).
- `example.com MX`: NOERROR, null MX `0 .` (the domain accepts no mail).
- `no-such-domain-bc7731qz.com MX`: NXDOMAIN.
- `20230601._domainkey.gmail.com TXT`: NOERROR, a DKIM key; `google._domainkey.gmail.com` is NXDOMAIN.
- `gmail.com ANY`: Cloudflare answers NOTIMP (4), so `lookup_ok: false`.
- `gmail.com SPF` (type 99): NOERROR with no records.

## Not covered

- DKIM keys under a selector that is not given and not in the common list.
- SPF include chains are listed, not followed.
- ANY and some rare types depend on what the resolver supports; the status the resolver gives is reported as is.
