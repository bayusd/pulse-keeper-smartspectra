// Verification harness: feed a recorded face video into the real SmartSpectra
// SDK via custom input and print the live metrics it produces.
// Usage: SMARTSPECTRA_API_KEY=... node test/verify-video.mjs <video.mp4> [seconds]
// Proves the integration end-to-end without a physical camera: frames are
// decoded with ffmpeg to 640x480 RGB and submitted with sendFrame(), exactly
// like the browser path in server.mjs.
import { spawn } from 'node:child_process';
import { SmartSpectraSDK, breathingMetrics, cardioMetrics, faceMetrics, FrameTransform, PixelFormat, decodeMetrics } from '@smartspectra/node-sdk';

const video = process.argv[2];
const seconds = Number(process.argv[3] || 75);
if (!video) { console.error('usage: node test/verify-video.mjs <video.mp4> [seconds]'); process.exit(2); }
const apiKey = process.env.SMARTSPECTRA_API_KEY;
if (!apiKey) { console.error('SMARTSPECTRA_API_KEY not set'); process.exit(2); }

const W = 640, H = 480, FRAME = W * H * 3;
const sdk = new SmartSpectraSDK({
  apiKey,
  requestedMetrics: [...breathingMetrics, ...cardioMetrics, ...faceMetrics],
  enableTelemetry: false,
});

let metricsEvents = 0, lastPulse = null, lastBreath = null, lastHrv = null, maxPulseConf = 0;
sdk.on('metrics', (buf) => {
  const m = decodeMetrics(buf);
  if (Buffer.isBuffer(m)) return;
  metricsEvents++;
  const p = m?.cardio?.pulseRate?.at(-1);
  const b = m?.breathing?.rate?.at(-1);
  const h = m?.cardio?.hrv?.at(-1);
  if (p?.value) { lastPulse = p.value; maxPulseConf = Math.max(maxPulseConf, p.confidence ?? 0); }
  if (b?.value) lastBreath = b.value;
  if (h?.rmssd != null) lastHrv = h.rmssd;
  if (metricsEvents % 30 === 0) console.log(`metrics#${metricsEvents} pulse=${lastPulse?.toFixed(1)} conf=${maxPulseConf.toFixed(2)} breath=${lastBreath?.toFixed(1)} hrvRmssd=${lastHrv?.toFixed(1)}`);
});
sdk.on('validationStatus', (code, ts, hint) => console.log('validation:', String(code), hint || ''));
sdk.on('processingStatus', (s) => console.log('processing:', String(s)));
sdk.on('error', (code, msg, retryable) => console.error('SDK error:', String(code), String(msg), 'retryable=', retryable));

sdk.useCustomInput(FrameTransform.kNone);
sdk.start();
console.log('SDK started; streaming frames from', video);

const ff = spawn('ffmpeg', ['-re', '-i', video, '-vf', `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=15`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-t', String(seconds), '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
let pending = Buffer.alloc(0), frames = 0;
const t0 = Date.now();
ff.stdout.on('data', (chunk) => {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length >= FRAME) {
    const frame = pending.subarray(0, FRAME);
    pending = pending.subarray(FRAME);
    const tsUs = Math.floor((frames / 15) * 1e6);
    try { sdk.sendFrame(frame, W, H, W * 3, PixelFormat.kRGB, tsUs); } catch (e) { console.error('sendFrame:', e.message); }
    frames++;
  }
});
ff.stderr.on('data', () => {});
await new Promise(r => ff.on('close', r));
console.log(`streamed ${frames} frames in ${((Date.now() - t0) / 1000).toFixed(1)}s; waiting 3s for tail metrics…`);
await new Promise(r => setTimeout(r, 3000));
await sdk.stopAsync().catch(() => {});
await sdk.destroy().catch(() => {});
console.log(JSON.stringify({ metricsEvents, lastPulse, maxPulseConf, lastBreath, lastHrv }, null, 2));
console.log(metricsEvents > 0 && lastPulse ? 'VERIFY PASS: SDK produced live pulse from video frames' : 'VERIFY INCONCLUSIVE: no pulse yet (check lighting/framing/duration)');
