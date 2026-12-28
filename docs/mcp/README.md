# Telegraph MCP use

Backcast asks the Telegraph network through the official Telegraph MCP server, `@telegraphprotocol/telegraph-protocol-mcp` 2.4.4, on the Telegraph devnode (Ethereum Sepolia), with an Anjoman API key.

- Claude Code client: the server is set up as the `telegraph` MCP server in Claude Code.
- Recorded run: `2026-12-27-mcp-run.json` holds every call made through the MCP on 27 Dec 2026 with its full result: the account read, three asks to named Backcast miners (ASX price, TLS certificate, DNS records) and one ask the network routed by itself (CVE score). Each paid ask carries its receipt hash and signal hash, 0.01 test USDC each.
- Script: `scripts/mcp-proof.mjs` repeats the run with the MCP SDK over stdio.

  1. Install the client and the server once: `npm install --no-save @modelcontextprotocol/sdk @telegraphprotocol/telegraph-protocol-mcp@2.4.4`

  2. Check the connection, free: `node scripts/mcp-proof.mjs --dry` lists the eight Telegraph tools.

  3. Repeat the paid run: `node --env-file=<file with TELEGRAPH_API_KEY> scripts/mcp-proof.mjs out.json`. Four asks at 0.01 test USDC each.
