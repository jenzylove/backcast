# DNS record engine: sources

Source: DNS over HTTPS JSON, read through `src/lib/doh.mjs`.

- Cloudflare first: `https://cloudflare-dns.com/dns-query?name=<name>&type=<TYPE>` (header `accept: application/dns-json`).
- Google second, used when Cloudflare does not answer: `https://dns.google/resolve?name=<name>&type=<TYPE>`.
- The `source_url` in the body is always the Google link, because it opens in any browser and shows the same lookup. The `resolver` field says which one actually answered.
- Fresh: live at the time of the request. The shared client remembers a reply for 30 seconds.

What was checked by hand: A, AAAA, CNAME, MX (including the null MX of example.com), NS, TXT, SOA, CAA, SRV and PTR (IPv4 and IPv6) against the second resolver, and NXDOMAIN against both. Underscore names such as `_dmarc.google.com` answer through both resolvers. A CNAME on the way to an A record shows up in the answer section, and the A records follow it. For types other than A and AAAA the resolver also follows an alias (SOA at `www.github.com` returns the target's SOA), and the engine reports that as true with `alias_of` set.

Convention: has_record is true when the answer section holds at least one record of the type asked, false for NXDOMAIN, for a name with no record of the type, and for SERVFAIL or REFUSED (with a limitation saying the zone's servers failed). The answer sentence starts with Yes or No, as the best scoring public miners do, and the label field is `verdict`.

Not covered: DNSSEC validation, the records as seen from one network or country, zone transfers, record types outside the ten in the contract (DS, DNSKEY, HTTPS, SVCB, TLSA, NAPTR and SPF are looked up but returned as raw `data`). A SERVFAIL is not retried on the second resolver, because the shared client only falls over when a resolver does not answer at all.
