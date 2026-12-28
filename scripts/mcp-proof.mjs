// Repeats the recorded Telegraph MCP run (docs/mcp/2026-12-27-mcp-run.json) through the official Telegraph MCP server.
// Setup, once:  npm install --no-save @modelcontextprotocol/sdk @telegraphprotocol/telegraph-protocol-mcp@2.4.4
// Run:          node --env-file=<file with TELEGRAPH_API_KEY> scripts/mcp-proof.mjs out.json
// Dry run:      node scripts/mcp-proof.mjs --dry   (connects and lists the tools, asks nothing, spends nothing)
// The server is found in node_modules, or at the path in TELEGRAPH_MCP_ENTRY.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const dry = process.argv.includes('--dry');
const out = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!dry && !out) { console.error('Give a file to write the record to, for example: node scripts/mcp-proof.mjs out.json'); process.exit(1); }
let entry = process.env.TELEGRAPH_MCP_ENTRY;
if (!entry) {
  try { entry = path.join(path.dirname(createRequire(import.meta.url).resolve('@telegraphprotocol/telegraph-protocol-mcp/package.json')), 'dist/index.js'); }
  catch { console.error('The Telegraph MCP server is not installed. Run: npm install --no-save @modelcontextprotocol/sdk @telegraphprotocol/telegraph-protocol-mcp@2.4.4'); process.exit(1); }
}
const t = new StdioClientTransport({ command: process.execPath, args: [entry], env: { ...process.env } });
const c = new Client({ name: 'backcast-mcp-proof', version: '1.0.0' });
await c.connect(t);
if (dry) {
  const { tools } = await c.listTools();
  console.log(`Connected to ${JSON.stringify(c.getServerVersion())}. Tools: ${tools.map((x) => x.name).join(', ')}`);
  await c.close();
  process.exit(0);
}
const log = [];
const call = async (name, args) => { const t0 = Date.now(); const r = await c.callTool({ name, arguments: args }); const text = (r.content||[]).map(x=>x.text||'').join('\n'); log.push({ at: new Date().toISOString(), tool: name, args, ms: Date.now()-t0, isError: !!r.isError, result: text }); console.log('\n##', name, JSON.stringify(args), Date.now()-t0+'ms', r.isError?'ERROR':''); console.log(text.slice(0,900)); };
await call('telegraph_account', {});
await call('telegraph_ask_miner', { miner: 'backcast-asx', question: 'What is the latest share price of BHP on the ASX?' });
await call('telegraph_ask_miner', { miner: 'backcast-cert', question: 'Check the TLS certificate of canva.com: who issued it and when does it expire?' });
await call('telegraph_ask_miner', { miner: 'backcast-dns', question: 'What are the MX records for atlassian.com?' });
await call('telegraph_ask', { question: 'What is the CVSS base score of CVE-2021-44228?', intent: 'CVE_LOOKUP_CVSS' });
await call('telegraph_account', {});
fs.writeFileSync(out, JSON.stringify({ client: 'backcast-mcp-proof 1.0.0 (MCP SDK stdio)', server: c.getServerVersion(), network: 'Telegraph devnode, Ethereum Sepolia', calls: log }, null, 2));
await c.close();
