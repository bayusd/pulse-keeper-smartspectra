// Pulse Keeper — server
// Browser captures camera frames (after explicit in-page consent) and streams
// raw RGB frames over a WebSocket. This server feeds them into the Presage
// SmartSpectra Node SDK (custom input) and relays decoded vitals back.
// Frames are processed in memory and discarded — nothing is stored.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PORT = process.env.PORT || 8787;
const API_KEY = process.env.SMARTSPECTRA_API_KEY || '';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.md': 'text/markdown; charset=utf-8',
};

const server = http.createServer(async (req, res) => {
  try {
    let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path === '/') path = '/index.html';
    if (path === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, sdkKeyConfigured: Boolean(API_KEY) }));
    }
    const file = normalize(join(ROOT, 'public', path));
    if (!file.startsWith(join(ROOT, 'public'))) throw new Error('bad path');
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  }
});

const wss = new WebSocketServer({ server, path: '/signals' });

// Lazy-load the SDK so the static site + simulator still run without a key.
let sdkModule = null;
async function loadSdk() {
  if (!sdkModule) sdkModule = await import('@smartspectra/node-sdk');
  return sdkModule;
}

function latest(samples) {
  if (!Array.isArray(samples) || samples.length === 0) return null;
  return samples[samples.length - 1];
}

function shapeMetrics(m) {
  const pulse = latest(m?.cardio?.pulseRate);
  const pressure = latest(m?.cardio?.arterialPressureTrace);
  const hrv = latest(m?.cardio?.hrv);
  const breathRate = latest(m?.breathing?.rate);
  const chest = latest(m?.breathing?.upperTrace);
  const abdomen = latest(m?.breathing?.lowerTrace);
  const blink = latest(m?.face?.blinking);
  const talking = latest(m?.face?.talking);
  const expression = latest(m?.face?.expression);
  return {
    type: 'metrics',
    pulse: pulse ? { value: pulse.value, confidence: pulse.confidence ?? null, stable: pulse.stable ?? null } : null,
    pressureTrace: pressure ? { value: pressure.value } : null,
    hrv: hrv ? { rmssd: hrv.rmssd ?? null, sdnn: hrv.sdnn ?? null, meanNn: hrv.meanNn ?? null } : null,
    breathingRate: breathRate ? { value: breathRate.value, confidence: breathRate.confidence ?? null } : null,
    chestTrace: chest ? { value: chest.value } : null,
    abdomenTrace: abdomen ? { value: abdomen.value } : null,
    blinking: blink ? Boolean(blink.detected) : null,
    talking: talking ? Boolean(talking.detected) : null,
    expression: expression
      ? {
          anger: expression.anger ?? null, contempt: expression.contempt ?? null,
          disgust: expression.disgust ?? null, fear: expression.fear ?? null,
          happiness: expression.happiness ?? null, sadness: expression.sadness ?? null,
          surprise: expression.surprise ?? null, neutral: expression.neutral ?? null,
        }
      : null,
  };
}

wss.on('connection', async (ws) => {
  let sdk = null;
  let started = false;
  const send = (obj) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj)); };

  send({ type: 'hello', sdkKeyConfigured: Boolean(API_KEY) });

  ws.on('message', async (data, isBinary) => {
    try {
      if (!isBinary) {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'start') {
          if (!API_KEY) return send({ type: 'error', code: 'NO_API_KEY', message: 'Server has no SMARTSPECTRA_API_KEY configured. Use Simulator mode, or set the key and restart.' });
          const { SmartSpectraSDK, breathingMetrics, cardioMetrics, faceMetrics, FrameTransform, decodeMetrics } = await loadSdk();
          sdk = new SmartSpectraSDK({
            apiKey: API_KEY,
            requestedMetrics: [...breathingMetrics, ...cardioMetrics, ...faceMetrics],
            enableTelemetry: false,
          });
          sdk.on('metrics', (buf) => {
            const m = decodeMetrics(buf);
            if (Buffer.isBuffer(m)) return;
            send(shapeMetrics(m));
          });
          sdk.on('validationStatus', (code, ts, hint) => send({ type: 'validation', code: String(code), hint: hint || '' }));
          sdk.on('processingStatus', (status) => send({ type: 'processing', status: String(status) }));
          sdk.on('error', (code, message, retryable) => send({ type: 'error', code: String(code), message: String(message), retryable: Boolean(retryable) }));
          sdk.useCustomInput(FrameTransform.kNone);
          sdk.start();
          started = true;
          send({ type: 'started' });
        } else if (msg.type === 'stop' && sdk) {
          await sdk.stopAsync().catch(() => {});
          await sdk.destroy().catch(() => {});
          sdk = null; started = false;
          send({ type: 'stopped' });
        }
        return;
      }
      // Binary frame: [uint16 width][uint16 height][uint32 tsUsLo][rgb bytes]
      if (!sdk || !started) return;
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      const width = buf.readUInt16LE(0);
      const height = buf.readUInt16LE(2);
      const tsUs = buf.readUInt32LE(4);
      const rgb = buf.subarray(8);
      const { PixelFormat } = await loadSdk();
      sdk.sendFrame(rgb, width, height, width * 3, PixelFormat.kRGB, tsUs);
    } catch (err) {
      send({ type: 'error', code: 'SERVER', message: String(err?.message || err) });
    }
  });

  ws.on('close', async () => {
    if (sdk) { await sdk.stopAsync().catch(() => {}); await sdk.destroy().catch(() => {}); sdk = null; }
  });
});

server.listen(PORT, () => {
  console.log(`Pulse Keeper listening on http://localhost:${PORT} (SDK key ${API_KEY ? 'configured' : 'NOT configured — simulator only'})`);
});
