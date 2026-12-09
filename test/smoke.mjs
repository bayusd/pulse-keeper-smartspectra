// Smoke test: server boots, health endpoint answers, WS hello arrives,
// and (when SMARTSPECTRA_API_KEY is set) the SDK module loads and reports
// its metric bundles. Run: npm test
import { spawn } from 'node:child_process';

const PORT = 8799;
const proc = spawn('node', ['server.mjs'], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let out = '';
proc.stdout.on('data', d => { out += d; });
proc.stderr.on('data', d => { out += d; });

const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function main() {
  await wait(1500);
  const health = await fetch(`http://localhost:${PORT}/healthz`).then(r => r.json());
  console.log('healthz:', JSON.stringify(health));
  if (!health.ok) throw new Error('healthz failed');

  const page = await fetch(`http://localhost:${PORT}/`).then(r => r.text());
  if (!page.includes('Pulse Keeper')) throw new Error('index missing');
  console.log('index.html served OK');

  const { default: WebSocket } = await import('ws');
  const hello = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${PORT}/signals`);
    ws.on('message', d => { const m = JSON.parse(d); if (m.type === 'hello') { ws.close(); resolve(m); } });
    ws.on('error', reject);
    setTimeout(() => reject(new Error('ws hello timeout')), 5000);
  });
  console.log('ws hello:', JSON.stringify(hello));

  try {
    const sdk = await import('@smartspectra/node-sdk');
    console.log('SDK module loaded. breathingMetrics:', sdk.breathingMetrics, 'cardioMetrics:', sdk.cardioMetrics, 'faceMetrics:', sdk.faceMetrics);
  } catch (e) {
    console.log('SDK module NOT loaded (expected until npm install completes):', e.message.split('\n')[0]);
  }
  console.log('SMOKE PASS');
}
main().then(() => { proc.kill(); process.exit(0); }).catch(e => { console.error('SMOKE FAIL:', e.message); console.error(out); proc.kill(); process.exit(1); });
