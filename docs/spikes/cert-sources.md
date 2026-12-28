# TLS certificate engine, sources

## Source
One source only: a real TLS handshake made by our own server (`node:tls`, port 443 unless a port from 443, 8443, 993, 995, 465, 636, 853 is given). No third party service, no key, no cache of other people's data. Fresh to the second, kept 60 seconds per host and port.

## Rule
`certificate_valid` is true only when Node's trust store accepts the chain for the exact name (SNI and name check both use the name asked) AND now is inside the leaf certificate dates. Trust store is the Mozilla list that ships with Node 24.

## Verified by hand
google.com, github.com, cloudflare.com, wikipedia.org, mozilla.org, amazon.com: valid, and a second strict handshake to the same address agrees on valid_to and issuer (test/cert-replay.mjs). The four badssl.com hosts (expired, self-signed, wrong.host, untrusted-root) fail with CERT_HAS_EXPIRED, DEPTH_ZERO_SELF_SIGNED_CERT, ERR_TLS_CERT_ALTNAME_INVALID, SELF_SIGNED_CERT_IN_CHAIN and give false with a plain reason.

## Not covered
Revocation (no OCSP or CRL). Client certificate hosts. Hosts that need a protocol before TLS (STARTTLS on port 25 or 587). One vantage point only. Hosts that do not exist (404) or do not answer inside 4 seconds (503) are refused, never called invalid.

## Safety
Private, loopback, link local, shared, multicast, reserved ranges (v4, v6, v4 mapped, NAT64, 6to4, Teredo, documentation) and names that are single label or end in local, localhost, internal, lan, home.arpa and similar are refused. A name is resolved first and every address must be public; the handshake then goes to the checked address. Hard limit 4 seconds for the whole check.

## Flakiness seen
badssl.com sits on one cloud address that drops about half of new connections from this PC. The engine starts a second handshake after 450 ms (hedged tries) and keeps a labelled earlier read (up to 6 hours) if the host will not answer at all.
