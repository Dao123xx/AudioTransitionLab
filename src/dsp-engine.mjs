import { spawn, execFileSync } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { IN_PRESETS, OUT_PRESETS, TRANSITION_PRESETS } from './presets.mjs';

const SR = 48000;
const CH = 2;

export function resolveBin(name) {
  const candidates = [
    path.join(os.homedir(), '.local/bin', name),
    `/opt/homebrew/bin/${name}`,
    `/usr/local/bin/${name}`,
    `/usr/bin/${name}`,
  ];
  for (const p of candidates) {
    if (fsSync.existsSync(p)) return p;
  }
  try {
    const found = execFileSync('which', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (found) return found;
  } catch {}
  return name;
}

const FFMPEG = resolveBin('ffmpeg');
const FFPROBE = resolveBin('ffprobe');

function runFfmpeg(args, inputBuf = null) {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, args, { stdio: [inputBuf ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    const outChunks = [];
    let stderr = '';
    child.stdout.on('data', (c) => outChunks.push(c));
    child.stderr.on('data', (c) => { stderr += c.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(outChunks));
      else reject(new Error(`FFmpeg 失败 (code ${code}): ${stderr.slice(-400)}`));
    });
    if (inputBuf) child.stdin.end(inputBuf);
  });
}

export async function probeAudio(filePath) {
  try {
    const out = execFileSync(FFPROBE, [
      '-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath,
    ], { encoding: 'utf8' });
    const info = JSON.parse(out);
    const a = (info.streams || []).find((s) => s.codec_type === 'audio');
    return {
      durationSec: parseFloat(info.format?.duration || a?.duration || '0') || 0,
      sampleRate: parseInt(a?.sample_rate || '48000', 10) || 48000,
      channels: a?.channels || 2,
    };
  } catch {
    return { durationSec: 0, sampleRate: 48000, channels: 2 };
  }
}

async function decodeToFloat32(filePath, startSec = null, endSec = null) {
  const args = ['-v', 'error'];
  if (startSec !== null && startSec > 0) args.push('-ss', String(startSec));
  args.push('-i', filePath);
  if (endSec !== null && endSec > (startSec || 0)) {
    args.push('-t', String(endSec - (startSec || 0)));
  }
  args.push('-vn', '-ar', String(SR), '-ac', String(CH), '-f', 'f32le', 'pipe:1');
  const raw = await runFfmpeg(args);
  const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  return new Float32Array(ab);
}

async function encodeFromFloat32(samples, outputPath, format = 'mp3') {
  const clamped = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    if (x > 0.94) clamped[i] = 0.94 + 0.05 * Math.tanh((x - 0.94) * 10);
    else if (x < -0.94) clamped[i] = -0.94 + 0.05 * Math.tanh((x + 0.94) * 10);
    else clamped[i] = x;
  }
  const rawBuf = Buffer.from(clamped.buffer, clamped.byteOffset, clamped.byteLength);
  const args = [
    '-y', '-v', 'error',
    '-f', 'f32le', '-ar', String(SR), '-ac', String(CH), '-i', 'pipe:0',
  ];
  if (format === 'wav') args.push('-c:a', 'pcm_s16le');
  else args.push('-c:a', 'libmp3lame', '-b:a', '320k');
  args.push(outputPath);
  await runFfmpeg(args, rawBuf);
}

/**
 * Generate a rich 12-second synth-pop demo track (chords + kick + hihat + arp)
 * so both local and cloud users can test all 100 presets with 1 click!
 */
export async function ensureDemoTrack(targetPath, variant = 'A') {
  if (fsSync.existsSync(targetPath)) return targetPath;
  await fs.mkdir(path.dirname(targetPath), { recursive: true });

  const durSec = 10;
  const totalFrames = durSec * SR;
  const buf = new Float32Array(totalFrames * CH);
  const bpm = variant === 'A' ? 120 : 128;
  const beatSec = 60 / bpm;

  // Chord progression frequencies (Hz)
  const chordsA = [
    [261.63, 329.63, 392.0, 493.88], // Cmaj7
    [220.0, 261.63, 329.63, 392.0],  // Am7
    [174.61, 220.0, 261.63, 329.63], // Fmaj7
    [196.0, 246.94, 293.66, 392.0],  // G6
  ];
  const chordsB = [
    [293.66, 349.23, 440.0, 523.25], // Dm7
    [233.08, 293.66, 349.23, 440.0], // Bbmaj7
    [261.63, 329.63, 392.0, 523.25], // C
    [220.0, 277.18, 329.63, 440.0],  // A
  ];
  const chords = variant === 'A' ? chordsA : chordsB;

  let seed = variant === 'A' ? 4242 : 9876;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed / 1073741823.5) - 1; };

  for (let f = 0; f < totalFrames; f++) {
    const t = f / SR;
    const beatPos = t / beatSec;
    const beatFrac = beatPos - Math.floor(beatPos);
    const barIdx = Math.floor(beatPos / 4) % chords.length;
    const chord = chords[barIdx];

    // Warm saw/sine pad with subtle sidechain pumping on kick
    const sidechain = 0.45 + 0.55 * Math.min(1, beatFrac * 3.2);
    let padL = 0, padR = 0;
    for (let k = 0; k < chord.length; k++) {
      const freq = chord[k];
      const w = 2 * Math.PI * freq * t;
      const sL = Math.sin(w) * 0.65 + Math.sin(w * 2) * 0.2 + Math.sin(w * 3) * 0.08;
      const sR = Math.sin(w * 1.002 + 0.3) * 0.65 + Math.sin(w * 2.002) * 0.2;
      padL += sL;
      padR += sR;
    }
    padL *= 0.11 * sidechain;
    padR *= 0.11 * sidechain;

    // Bright arpeggio pluck every 1/2 beat
    const eighthPos = beatPos * 2;
    const eighthFrac = eighthPos - Math.floor(eighthPos);
    const arpFreq = chord[Math.floor(eighthPos) % chord.length] * 2;
    const arpEnv = Math.exp(-eighthFrac * 7.5);
    const arp = (Math.sin(2 * Math.PI * arpFreq * t) + 0.35 * Math.sin(4 * Math.PI * arpFreq * t)) * arpEnv * 0.14;

    // Punchy electronic kick on every beat
    let kick = 0;
    if (beatFrac < 0.25) {
      const kt = beatFrac * beatSec;
      const kFreq = 135 * Math.exp(-kt * 24) + 46;
      kick = Math.sin(2 * Math.PI * kFreq * kt) * Math.exp(-kt * 13) * 0.42;
    }

    // Crisp off-beat hi-hat
    let hat = 0;
    const hatFrac = (beatPos + 0.5) - Math.floor(beatPos + 0.5);
    if (hatFrac < 0.08) {
      hat = rand() * Math.exp(-hatFrac * 45) * 0.11;
    }

    buf[f * CH] = padL + arp * 0.85 + kick + hat;
    buf[f * CH + 1] = padR + arp * 1.0 + kick + hat * 0.9;
  }

  await encodeFromFloat32(buf, targetPath, 'mp3');
  return targetPath;
}

// ==================== 12 Core DSP Primitives ====================

function makeNoiseGen(seedInit = 1337) {
  let seed = seedInit;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 1073741823.5) - 1;
  };
}

function fadeGain(t, curve = 'qsin', isFadeIn = true) {
  const x = isFadeIn ? t : 1 - t;
  switch (curve) {
    case 'exp':
      return isFadeIn ? Math.pow(t, 2.4) : Math.pow(1 - t, 2.6);
    case 'scurve':
      return x * x * (3 - 2 * x);
    case 'late':
      return isFadeIn ? Math.sqrt(t) : Math.pow(1 - Math.pow(t, 2.2), 0.75);
    case 'qsin':
    default:
      return Math.sin(x * Math.PI * 0.5);
  }
}

function applyFade(buf, startFrame, endFrame, isFadeIn, curve = 'qsin') {
  const s = Math.max(0, startFrame);
  const e = Math.min(Math.floor(buf.length / CH), endFrame);
  const len = e - s;
  if (len <= 0) return;
  for (let f = 0; f < len; f++) {
    const g = fadeGain(f / len, curve, isFadeIn);
    const idx = (s + f) * CH;
    buf[idx] *= g;
    buf[idx + 1] *= g;
  }
}

/**
 * Time-varying 2nd-order biquad filter (lowpass / highpass / bandpass)
 */
function applyBiquadSweep(buf, startFrame, endFrame, {
  mode = 'lowpass',
  fStart = 18000,
  fEnd = 350,
  qStart = 0.85,
  qEnd = 0.85,
  gainStart = 1,
  gainEnd = 1,
}) {
  const s = Math.max(0, startFrame);
  const e = Math.min(Math.floor(buf.length / CH), endFrame);
  const len = e - s;
  if (len <= 0) return;

  const z1 = [0, 0];
  const z2 = [0, 0];
  const logS = Math.log(Math.max(25, Math.min(21000, fStart)));
  const logE = Math.log(Math.max(25, Math.min(21000, fEnd)));

  for (let f = 0; f < len; f++) {
    const t = f / len;
    const ease = t * t * (3 - 2 * t);
    const fc = Math.exp(logS + (logE - logS) * ease);
    const Q = Math.max(0.4, qStart + (qEnd - qStart) * ease);
    const w0 = (2 * Math.PI * fc) / SR;
    const cosw0 = Math.cos(w0);
    const sinw0 = Math.sin(w0);
    const alpha = sinw0 / (2 * Q);

    let b0, b1, b2;
    if (mode === 'highpass') {
      b0 = (1 + cosw0) / 2;
      b1 = -(1 + cosw0);
      b2 = (1 + cosw0) / 2;
    } else if (mode === 'bandpass') {
      b0 = alpha;
      b1 = 0;
      b2 = -alpha;
    } else {
      b0 = (1 - cosw0) / 2;
      b1 = 1 - cosw0;
      b2 = (1 - cosw0) / 2;
    }

    const a0 = 1 + alpha;
    const a1 = -2 * cosw0;
    const a2 = 1 - alpha;
    const nb0 = b0 / a0, nb1 = b1 / a0, nb2 = b2 / a0, na1 = a1 / a0, na2 = a2 / a0;
    const gain = gainStart + (gainEnd - gainStart) * ease;
    const idx = (s + f) * CH;

    for (let c = 0; c < CH; c++) {
      const x = buf[idx + c];
      const y = nb0 * x + z1[c];
      z1[c] = nb1 * x - na1 * y + z2[c];
      z2[c] = nb2 * x - na2 * y;
      buf[idx + c] = y * gain;
    }
  }
}

function renderHallReverb(inputBuf, { tailSec = 2.6, feedback = 0.84, damp = 0.32, wet = 0.9, roomScale = 1.0 } = {}) {
  const inFrames = Math.floor(inputBuf.length / CH);
  const outFrames = inFrames + Math.floor(tailSec * SR);
  const wetBuf = new Float32Array(outFrames * CH);

  const baseL = [1557, 1617, 1491, 1422, 1277, 1356, 1188, 1116];
  const baseR = [1580, 1640, 1514, 1445, 1300, 1379, 1211, 1139];

  for (let k = 0; k < baseL.length; k++) {
    const dL = Math.max(64, Math.round(baseL[k] * roomScale));
    const dR = Math.max(64, Math.round(baseR[k] * roomScale));
    const ringL = new Float32Array(dL);
    const ringR = new Float32Array(dR);
    let idxL = 0, idxR = 0, lpL = 0, lpR = 0;

    for (let f = 0; f < outFrames; f++) {
      const inL = f < inFrames ? inputBuf[f * CH] : 0;
      const inR = f < inFrames ? inputBuf[f * CH + 1] : 0;
      const outL = ringL[idxL];
      const outR = ringR[idxR];
      lpL = outL * (1 - damp) + lpL * damp;
      lpR = outR * (1 - damp) + lpR * damp;
      ringL[idxL] = inL + lpL * feedback;
      ringR[idxR] = inR + lpR * feedback;
      idxL = (idxL + 1) % dL;
      idxR = (idxR + 1) % dR;
      wetBuf[f * CH] += outL * 0.21;
      wetBuf[f * CH + 1] += outR * 0.21;
    }
  }

  applyFade(wetBuf, Math.max(0, outFrames - Math.floor(0.45 * SR)), outFrames, false, 'qsin');
  for (let i = 0; i < wetBuf.length; i++) wetBuf[i] *= wet;
  return wetBuf;
}

function applyTapeSpeed(buf, durSec, mode = 'stop', curve = 1.75, minSpeed = 0.04) {
  const totalFrames = Math.floor(buf.length / CH);
  const fxFrames = Math.min(Math.floor(durSec * SR), Math.floor(totalFrames * 0.78));
  if (fxFrames < 512) return buf;

  const out = new Float32Array(buf.length);
  out.set(buf);
  const startFrame = mode === 'stop' ? totalFrames - fxFrames : 0;
  let readPos = 0;

  for (let f = 0; f < fxFrames; f++) {
    const t = f / fxFrames;
    const speed = mode === 'stop'
      ? Math.max(minSpeed, Math.pow(1 - t, curve))
      : minSpeed + (1 - minSpeed) * Math.pow(t, curve);

    const srcFrame = startFrame + readPos;
    const i0 = Math.min(totalFrames - 2, Math.max(0, Math.floor(srcFrame)));
    const frac = srcFrame - i0;

    let env = 1;
    if (mode === 'stop' && t > 0.88) env = Math.cos(((t - 0.88) / 0.12) * Math.PI * 0.5);
    else if (mode === 'start' && t < 0.06) env = Math.sin((t / 0.06) * Math.PI * 0.5);

    const dst = (startFrame + f) * CH;
    const s0 = i0 * CH;
    const s1 = (i0 + 1) * CH;
    out[dst] = (buf[s0] + (buf[s1] - buf[s0]) * frac) * env;
    out[dst + 1] = (buf[s0 + 1] + (buf[s1 + 1] - buf[s0 + 1]) * frac) * env;
    readPos += speed;
    if (startFrame + readPos >= totalFrames - 2) readPos = totalFrames - 2 - startFrame;
  }
  return out;
}

function synthesizeSfx(kind, durSec = 1.6, gain = 0.7) {
  const frames = Math.floor(durSec * SR);
  const peak = Math.floor(frames * 0.52);
  const buf = new Float32Array(frames * CH);
  const rand = makeNoiseGen(kind.length * 997 + 17);

  if (kind === 'whoosh' || kind === 'whoosh_drop' || kind === 'riser_boom') {
    for (let f = 0; f < frames; f++) {
      const env = f < peak
        ? Math.pow(f / Math.max(1, peak), 2.1) * 0.55
        : Math.pow(1 - (f - peak) / Math.max(1, frames - peak), 2.4) * 0.55;
      buf[f * CH] = rand() * env;
      buf[f * CH + 1] = rand() * env;
    }
    applyBiquadSweep(buf, 0, peak, { mode: 'lowpass', fStart: 260, fEnd: 5600, qStart: 1.3, qEnd: 1.8 });
    applyBiquadSweep(buf, peak, frames, { mode: 'lowpass', fStart: 5600, fEnd: 200, qStart: 1.5, qEnd: 0.9 });
  }

  if (kind === 'whoosh_drop' || kind === 'riser_boom' || kind === 'subdrop' || kind === 'boom') {
    const startF = (kind === 'subdrop' || kind === 'boom') ? Math.floor(frames * 0.12) : peak;
    const dropLen = Math.min(frames - startF, Math.floor(0.95 * SR));
    let ph = 0;
    const f0 = kind === 'boom' ? 92 : 76;
    const f1 = kind === 'boom' ? 28 : 32;
    for (let f = 0; f < dropLen; f++) {
      const t = f / dropLen;
      const freq = f0 * Math.pow(f1 / f0, t);
      ph += (2 * Math.PI * freq) / SR;
      const env = Math.sin(Math.min(1, t * 28) * Math.PI * 0.5) * Math.pow(1 - t, 1.7) * 0.52;
      const v = Math.sin(ph) * env;
      const idx = (startF + f) * CH;
      buf[idx] += v;
      buf[idx + 1] += v;
    }
  }

  if (kind === 'flash') {
    for (let f = 0; f < frames; f++) {
      const env = f < peak
        ? Math.pow(f / Math.max(1, peak), 2.5) * 0.45
        : Math.pow(1 - (f - peak) / Math.max(1, frames - peak), 3.0) * 0.45;
      buf[f * CH] = rand() * env;
      buf[f * CH + 1] = rand() * env;
    }
    applyBiquadSweep(buf, 0, frames, { mode: 'highpass', fStart: 2400, fEnd: 4800, qStart: 1.1, qEnd: 1.1 });
  }

  if (kind === 'static') {
    for (let f = 0; f < frames; f++) {
      const t = f / frames;
      const env = Math.sin(t * Math.PI) * 0.45;
      const burst = Math.sin(t * Math.PI * 19) > -0.2 ? 1 : 0.25;
      buf[f * CH] = rand() * env * burst;
      buf[f * CH + 1] = rand() * env * burst;
    }
    applyBiquadSweep(buf, 0, frames, { mode: 'bandpass', fStart: 1800, fEnd: 2600, qStart: 1.5, qEnd: 1.5 });
  }

  for (let i = 0; i < buf.length; i++) buf[i] *= gain;
  return { buf, peakFrame: (kind === 'subdrop' || kind === 'boom') ? Math.floor(frames * 0.12) : peak };
}

function applyBitcrush(buf, startFrame, endFrame, maxHold, isFadeIn) {
  const s = Math.max(0, startFrame);
  const e = Math.min(Math.floor(buf.length / CH), endFrame);
  const len = e - s;
  if (len <= 0) return;

  let holdL = 0, holdR = 0, counter = 0;
  for (let f = 0; f < len; f++) {
    const t = f / len;
    const amt = isFadeIn ? (1 - t) : t;
    const holdN = Math.max(1, Math.round(1 + amt * amt * maxHold));
    const idx = (s + f) * CH;
    if (counter <= 0) {
      const bits = Math.max(3, 14 - amt * 10);
      const step = Math.pow(2, bits);
      holdL = Math.round(buf[idx] * step) / step;
      holdR = Math.round(buf[idx + 1] * step) / step;
      counter = holdN;
    }
    counter--;
    buf[idx] = holdL;
    buf[idx + 1] = holdR;
  }
}

function applyPanSweep(buf, startFrame, endFrame, startPan, endPan) {
  // pan: -1 (left), 0 (center), +1 (right)
  const s = Math.max(0, startFrame);
  const e = Math.min(Math.floor(buf.length / CH), endFrame);
  const len = e - s;
  if (len <= 0) return;
  for (let f = 0; f < len; f++) {
    const t = f / len;
    const pan = startPan + (endPan - startPan) * (t * t * (3 - 2 * t));
    const angle = ((pan + 1) * 0.5) * Math.PI * 0.5;
    const gL = Math.cos(angle) * 1.414;
    const gR = Math.sin(angle) * 1.414;
    const idx = (s + f) * CH;
    const mono = (buf[idx] + buf[idx + 1]) * 0.5;
    const mix = Math.abs(pan);
    buf[idx] = buf[idx] * (1 - mix) + mono * gL * mix;
    buf[idx + 1] = buf[idx + 1] * (1 - mix) + mono * gR * mix;
  }
}

function applyEchoTail(buf, { delaySec = 0.35, repeats = 4, decay = 0.56, pingPong = false, darken = true } = {}) {
  const totalFrames = Math.floor(buf.length / CH);
  const delayFrames = Math.floor(delaySec * SR);
  const sliceFrames = Math.min(delayFrames, totalFrames);
  const extraFrames = delayFrames * repeats + Math.floor(0.35 * SR);

  const out = new Float32Array((totalFrames + extraFrames) * CH);
  out.set(buf);
  applyFade(out, totalFrames - Math.min(Math.floor(0.1 * SR), totalFrames), totalFrames, false, 'qsin');

  const snippet = buf.slice((totalFrames - sliceFrames) * CH, totalFrames * CH);
  applyFade(snippet, 0, Math.min(Math.floor(0.02 * SR), sliceFrames), true, 'qsin');
  applyFade(snippet, Math.max(0, sliceFrames - Math.floor(0.04 * SR)), sliceFrames, false, 'qsin');

  for (let r = 1; r <= repeats; r++) {
    const copy = new Float32Array(snippet);
    const g = Math.pow(decay, r);
    if (darken) {
      const fc = Math.max(600, 9500 / Math.pow(1.75, r));
      applyBiquadSweep(copy, 0, sliceFrames, { mode: 'lowpass', fStart: fc, fEnd: fc * 0.85, gainStart: g, gainEnd: g });
    } else {
      for (let i = 0; i < copy.length; i++) copy[i] *= g;
    }
    if (pingPong) {
      const pan = r % 2 === 1 ? -0.82 : 0.82;
      applyPanSweep(copy, 0, sliceFrames, pan, pan);
    }
    const start = totalFrames - sliceFrames + r * delayFrames;
    for (let i = 0; i < copy.length; i++) {
      const dst = start * CH + i;
      if (dst < out.length) out[dst] += copy[i];
    }
  }
  return out;
}

function applyReverseSwell(buf, swellSec, { grabSec = 0.55, wet = 0.95, feedback = 0.85 } = {}) {
  const totalFrames = Math.floor(buf.length / CH);
  const grabFrames = Math.min(Math.floor(grabSec * SR), totalFrames);
  const revSlice = new Float32Array(grabFrames * CH);

  for (let f = 0; f < grabFrames; f++) {
    const src = (grabFrames - 1 - f) * CH;
    revSlice[f * CH] = buf[src];
    revSlice[f * CH + 1] = buf[src + 1];
  }
  applyFade(revSlice, 0, Math.floor(0.06 * SR), true, 'qsin');
  applyFade(revSlice, Math.max(0, grabFrames - Math.floor(0.1 * SR)), grabFrames, false, 'qsin');

  const wetRev = renderHallReverb(revSlice, { tailSec: swellSec, feedback, damp: 0.28, wet });
  const wetFrames = Math.floor(wetRev.length / CH);
  const swell = new Float32Array(wetFrames * CH);
  for (let f = 0; f < wetFrames; f++) {
    const src = (wetFrames - 1 - f) * CH;
    swell[f * CH] = wetRev[src];
    swell[f * CH + 1] = wetRev[src + 1];
  }

  const preFrames = Math.min(wetFrames, Math.floor(swellSec * SR));
  const preOffset = Math.max(0, wetFrames - preFrames);
  const out = new Float32Array((preFrames + totalFrames) * CH);
  for (let f = 0; f < preFrames; f++) {
    const src = (preOffset + f) * CH;
    out[f * CH] = swell[src];
    out[f * CH + 1] = swell[src + 1];
  }
  applyFade(out, Math.max(0, preFrames - Math.floor(0.035 * SR)), preFrames, false, 'qsin');
  for (let i = 0; i < buf.length; i++) out[preFrames * CH + i] += buf[i];
  applyFade(out, preFrames, preFrames + Math.floor(0.015 * SR), true, 'qsin');
  return out;
}

// ==================== Execute OUT Preset (50) ====================
function applyOutPreset(samples, preset, durSec, intensity = 1.0) {
  const d = preset?.dsp;
  if (!d || d.type === 'none') return samples;
  const totalFrames = Math.floor(samples.length / CH);
  const effDur = Math.max(0.2, Math.min(6.0, durSec * (d.scaleDur || 1) * (d.durRatio || 1)));
  const fxFrames = Math.min(Math.floor(effDur * SR), Math.floor(totalFrames * 0.85));
  const startF = totalFrames - fxFrames;

  switch (d.type) {
    case 'fade_out': {
      const fFrames = d.fixedSec ? Math.min(Math.floor(d.fixedSec * SR), totalFrames) : fxFrames;
      applyFade(samples, totalFrames - fFrames, totalFrames, false, d.curve || 'qsin');
      return samples;
    }
    case 'reverb_tail': {
      const feedFrames = Math.min(Math.floor((d.feedSec || 0.85) * SR), totalFrames);
      const feedStart = totalFrames - feedFrames;
      const slice = samples.slice(feedStart * CH, totalFrames * CH);
      applyFade(slice, 0, Math.min(Math.floor(0.14 * SR), feedFrames), true, 'qsin');
      const tailSec = Math.max(0.9, (d.tailSec || 2.6) * (0.65 + 0.35 * (durSec / 1.5)) * (0.7 + 0.3 * intensity));
      const wet = renderHallReverb(slice, {
        tailSec,
        feedback: Math.min(0.92, (d.feedback || 0.84) * (0.92 + 0.08 * intensity)),
        damp: d.damp ?? 0.3,
        wet: (d.wet ?? 0.92) * intensity,
        roomScale: d.roomScale || 1.0,
      });
      const wetFrames = Math.floor(wet.length / CH);
      if (d.postLp) applyBiquadSweep(wet, 0, wetFrames, { mode: 'lowpass', fStart: d.postLp * 1.4, fEnd: d.postLp * 0.7 });
      if (d.postHp) applyBiquadSweep(wet, 0, wetFrames, { mode: 'highpass', fStart: d.postHp * 0.7, fEnd: d.postHp * 1.4 });
      const out = new Float32Array((feedStart + wetFrames) * CH);
      out.set(samples);
      applyFade(out, totalFrames - Math.min(Math.floor((d.dryCut || 0.16) * SR), totalFrames), totalFrames, false, 'qsin');
      for (let i = 0; i < wet.length; i++) out[feedStart * CH + i] += wet[i];
      return out;
    }
    case 'reverb_boom': {
      let out = applyOutPreset(samples, { dsp: { type: 'reverb_tail', feedSec: d.feedSec, tailSec: d.tailSec, feedback: d.feedback, wet: 0.9 } }, durSec, intensity);
      const { buf: sfx, peakFrame } = synthesizeSfx('boom', 1.4, (d.subGain || 0.55) * intensity);
      const pos = Math.max(0, totalFrames - peakFrame - Math.floor(0.05 * SR));
      for (let i = 0; i < sfx.length; i++) {
        const dst = pos * CH + i;
        if (dst < out.length) out[dst] += sfx[i];
      }
      return out;
    }
    case 'sfx_cut': {
      const { buf: sfx, peakFrame } = synthesizeSfx(d.sfx, Math.max(1.0, effDur), (d.sfxGain || 0.65) * intensity);
      const extra = Math.max(0, Math.floor(sfx.length / CH) - peakFrame);
      const out = new Float32Array((totalFrames + extra) * CH);
      out.set(samples);
      applyFade(out, totalFrames - Math.min(Math.floor((d.fadeSec || 0.25) * SR), totalFrames), totalFrames, false, 'qsin');
      const pos = Math.max(0, totalFrames - peakFrame);
      for (let i = 0; i < sfx.length; i++) {
        const dst = pos * CH + i;
        if (dst < out.length) out[dst] += sfx[i];
      }
      return out;
    }
    case 'reverb_swell_cut': {
      const slice = samples.slice(startF * CH, totalFrames * CH);
      const wet = renderHallReverb(slice, { tailSec: 0.2, feedback: 0.86, damp: 0.25, wet: (d.wet || 0.95) * intensity });
      for (let f = 0; f < fxFrames; f++) {
        const t = f / fxFrames;
        const idx = (startF + f) * CH;
        samples[idx] = samples[idx] * (1 - t * 0.5) + (wet[f * CH] || 0) * t * 1.1;
        samples[idx + 1] = samples[idx + 1] * (1 - t * 0.5) + (wet[f * CH + 1] || 0) * t * 1.1;
      }
      applyFade(samples, totalFrames - Math.floor(0.04 * SR), totalFrames, false, 'qsin');
      return samples;
    }
    case 'tape_stop':
      return applyTapeSpeed(samples, Math.min(effDur, 2.5), 'stop', d.curve || 1.75, d.minSpeed || 0.04);
    case 'tape_stop_reverb': {
      const stopped = applyTapeSpeed(samples, Math.min(effDur, 1.8), 'stop', d.curve || 1.7, 0.04);
      return applyOutPreset(stopped, { dsp: { type: 'reverb_tail', feedSec: 0.75, tailSec: d.tailSec || 2.2, dryCut: 0.08, feedback: 0.84, wet: 0.9 } }, durSec, intensity);
    }
    case 'tape_stop_muffle': {
      const stopped = applyTapeSpeed(samples, Math.min(effDur, 2.0), 'stop', d.curve || 1.5, 0.04);
      applyBiquadSweep(stopped, startF, totalFrames, { mode: 'lowpass', fStart: 16000, fEnd: d.freqEnd || 420, gainStart: 1, gainEnd: 0.4 });
      return stopped;
    }
    case 'vinyl_scratch_out': {
      // Quick pitch blip up then sharp brake down
      const blipFrames = Math.min(Math.floor(0.18 * SR), Math.floor(fxFrames * 0.3));
      const stopped = applyTapeSpeed(samples, Math.min(effDur * 0.75, 1.1), 'stop', 2.4, 0.02);
      applyBiquadSweep(stopped, totalFrames - blipFrames * 3, totalFrames, { mode: 'bandpass', fStart: 2200, fEnd: 650, qStart: 1.2, qEnd: 2.0 });
      return stopped;
    }
    case 'tape_flutter_out': {
      const stopped = applyTapeSpeed(samples, Math.min(effDur * 1.1, 2.2), 'stop', 1.35, 0.06);
      for (let f = 0; f < fxFrames; f++) {
        const t = f / fxFrames;
        const wob = 0.72 + 0.28 * Math.sin(2 * Math.PI * (7 + t * 4) * (f / SR));
        const idx = (startF + f) * CH;
        stopped[idx] *= wob;
        stopped[idx + 1] *= wob;
      }
      return stopped;
    }
    case 'lp_sweep_out': {
      applyBiquadSweep(samples, startF, totalFrames, {
        mode: 'lowpass', fStart: d.fStart || 18000, fEnd: d.fEnd || 320,
        qStart: d.q || 0.85, qEnd: (d.q || 0.85) * intensity,
        gainStart: 1, gainEnd: d.gainEnd ?? 0.3,
      });
      applyFade(samples, totalFrames - Math.min(Math.floor((d.tailFade || 0.25) * SR), fxFrames), totalFrames, false, 'qsin');
      return samples;
    }
    case 'hp_sweep_out': {
      applyBiquadSweep(samples, startF, totalFrames, {
        mode: 'highpass', fStart: d.fStart || 40, fEnd: d.fEnd || 4000,
        qStart: d.q || 0.9, qEnd: d.q || 0.9, gainStart: 1, gainEnd: d.gainEnd ?? 0.15,
      });
      applyFade(samples, totalFrames - Math.min(Math.floor(0.28 * SR), fxFrames), totalFrames, false, 'qsin');
      return samples;
    }
    case 'hp_reverb_out': {
      applyBiquadSweep(samples, startF, totalFrames, { mode: 'highpass', fStart: 50, fEnd: d.fEnd || 2800 });
      return applyOutPreset(samples, { dsp: { type: 'reverb_tail', feedSec: 0.9, tailSec: d.tailSec || 2.2, dryCut: 0.2, feedback: 0.83, damp: 0.18, wet: 0.88 } }, durSec, intensity);
    }
    case 'bp_sweep_out': {
      applyBiquadSweep(samples, startF, totalFrames, {
        mode: 'bandpass', fStart: 1600, fEnd: d.fCenter || 1100, qStart: 0.6, qEnd: (d.qEnd || 3.2) * intensity, gainStart: 1, gainEnd: 0.35,
      });
      applyFade(samples, totalFrames - Math.min(Math.floor(0.3 * SR), fxFrames), totalFrames, false, 'qsin');
      return samples;
    }
    case 'ear_ring_out': {
      applyBiquadSweep(samples, startF, totalFrames, { mode: 'lowpass', fStart: 16000, fEnd: 260, gainStart: 1, gainEnd: 0.15 });
      const extra = Math.floor(1.4 * SR);
      const out = new Float32Array((totalFrames + extra) * CH);
      out.set(samples);
      applyFade(out, totalFrames - Math.floor(0.25 * SR), totalFrames, false, 'qsin');
      const ringLen = fxFrames + extra;
      for (let f = 0; f < ringLen; f++) {
        const t = f / ringLen;
        const env = Math.sin(Math.min(1, t * 5) * Math.PI * 0.5) * Math.pow(1 - t, 1.8) * 0.09 * intensity;
        const v = Math.sin(2 * Math.PI * 4650 * (f / SR)) * env;
        const idx = (startF + f) * CH;
        if (idx + 1 < out.length) { out[idx] += v; out[idx + 1] += v; }
      }
      return out;
    }
    case 'echo_fade':
      return applyEchoTail(samples, {
        delaySec: d.delaySec || 0.36, repeats: d.repeats || 4,
        decay: (d.decay || 0.56) * (0.85 + 0.15 * intensity), pingPong: d.pingPong, darken: d.darken,
      });
    case 'stutter_out': {
      const sliceF = Math.min(Math.floor((d.sliceSec || 0.14) * SR), Math.floor(totalFrames * 0.25));
      const slices = d.slices || 3;
      const snip = samples.slice((totalFrames - sliceF) * CH, totalFrames * CH);
      applyFade(snip, 0, Math.floor(0.01 * SR), true, 'qsin');
      applyFade(snip, sliceF - Math.floor(0.015 * SR), sliceF, false, 'qsin');
      const out = new Float32Array((totalFrames + sliceF * slices) * CH);
      out.set(samples);
      for (let k = 0; k < slices; k++) {
        const g = Math.pow(0.75, k + 1);
        const dstBase = (totalFrames + k * sliceF) * CH;
        for (let i = 0; i < snip.length; i++) out[dstBase + i] = snip[i] * g;
      }
      return out;
    }
    case 'stutter_accel_out': {
      const steps = [0.18, 0.13, 0.09, 0.06, 0.045];
      let extra = 0;
      for (const s of steps) extra += Math.floor(s * SR);
      const out = new Float32Array((totalFrames + extra) * CH);
      out.set(samples);
      let cursor = totalFrames;
      steps.forEach((sec, idx) => {
        const len = Math.min(Math.floor(sec * SR), totalFrames);
        const g = Math.pow(0.8, idx + 1);
        for (let f = 0; f < len; f++) {
          const src = (totalFrames - len + f) * CH;
          const dst = (cursor + f) * CH;
          out[dst] = samples[src] * g;
          out[dst + 1] = samples[src + 1] * g;
        }
        applyFade(out, cursor + len - Math.floor(0.008 * SR), cursor + len, false, 'qsin');
        cursor += len;
      });
      return out;
    }
    case 'tremolo_out': {
      for (let f = 0; f < fxFrames; f++) {
        const t = f / fxFrames;
        const rate = (d.rateStart || 6) + ((d.rateEnd || 10) - (d.rateStart || 6)) * t;
        const lfo = Math.sin(2 * Math.PI * rate * (f / SR));
        const mod = d.hardGate ? (lfo > 0 ? 1 : 0.05) : (0.5 + 0.5 * lfo);
        const env = (1 - t) * (1 - intensity * 0.85 + intensity * 0.85 * mod);
        const idx = (startF + f) * CH;
        samples[idx] *= env;
        samples[idx + 1] *= env;
      }
      return samples;
    }
    case 'telephone_out': {
      applyBiquadSweep(samples, startF, totalFrames, { mode: 'bandpass', fStart: 1400, fEnd: 1200, qStart: 2.2, qEnd: 2.8, gainStart: 1.0, gainEnd: 0.7 });
      applyFade(samples, totalFrames - Math.floor(0.03 * SR), totalFrames, false, 'qsin');
      return samples;
    }
    case 'radio_static_out': {
      const rand = makeNoiseGen(8811);
      applyBiquadSweep(samples, startF, totalFrames, { mode: 'bandpass', fStart: 1800, fEnd: 1350, qStart: 1.4, qEnd: 2.4 });
      for (let f = 0; f < fxFrames; f++) {
        const t = f / fxFrames;
        const n = rand() * Math.pow(t, 1.5) * 0.22 * intensity * (1 - Math.max(0, (t - 0.8) / 0.2));
        const idx = (startF + f) * CH;
        samples[idx] = samples[idx] * (1 - t * 0.85) + n;
        samples[idx + 1] = samples[idx + 1] * (1 - t * 0.85) + n;
      }
      applyFade(samples, totalFrames - Math.floor(0.08 * SR), totalFrames, false, 'qsin');
      return samples;
    }
    case 'bitcrush_out': {
      applyBitcrush(samples, startF, totalFrames, Math.round((d.maxHold || 18) * intensity), false);
      applyFade(samples, totalFrames - Math.floor(0.25 * SR), totalFrames, false, 'qsin');
      return samples;
    }
    case 'dropout_out': {
      const segments = 9;
      for (let f = 0; f < fxFrames; f++) {
        const t = f / fxFrames;
        const seg = Math.floor(t * segments);
        const on = (seg % 2 === 0) ? 1 : (1 - t * 0.95);
        const idx = (startF + f) * CH;
        samples[idx] *= on * (1 - t * 0.7);
        samples[idx + 1] *= on * (1 - t * 0.7);
      }
      applyFade(samples, totalFrames - Math.floor(0.08 * SR), totalFrames, false, 'qsin');
      return samples;
    }
    case 'pan_out': {
      applyPanSweep(samples, startF, totalFrames, 0, (d.dir || 1) * 0.95);
      applyFade(samples, startF, totalFrames, false, 'qsin');
      return samples;
    }
    case 'mono_collapse_out': {
      for (let f = 0; f < fxFrames; f++) {
        const t = f / fxFrames;
        const idx = (startF + f) * CH;
        const mid = (samples[idx] + samples[idx + 1]) * 0.5;
        const env = Math.cos(t * Math.PI * 0.5);
        samples[idx] = (samples[idx] * (1 - t) + mid * t) * env;
        samples[idx + 1] = (samples[idx + 1] * (1 - t) + mid * t) * env;
      }
      return samples;
    }
    default:
      return samples;
  }
}

// ==================== Execute IN Preset (25) ====================
function applyInPreset(samples, preset, durSec, intensity = 1.0) {
  const d = preset?.dsp;
  if (!d || d.type === 'none') return samples;
  const totalFrames = Math.floor(samples.length / CH);
  const effDur = Math.max(0.15, Math.min(5.0, durSec * (d.durRatio || 1)));
  const fxFrames = Math.min(Math.floor(effDur * SR), Math.floor(totalFrames * 0.8));

  switch (d.type) {
    case 'fade_in': {
      const fFrames = d.fixedSec ? Math.min(Math.floor(d.fixedSec * SR), totalFrames) : fxFrames;
      applyFade(samples, 0, fFrames, true, d.curve || 'scurve');
      return samples;
    }
    case 'reverse_swell':
      return applyReverseSwell(samples, Math.max(0.7, Math.min(2.6, effDur)), {
        grabSec: d.grabSec || 0.55, wet: (d.wet || 0.95) * intensity, feedback: d.feedback || 0.85,
      });
    case 'sfx_in': {
      const { buf: sfx, peakFrame } = synthesizeSfx(d.sfx, Math.max(1.0, effDur), (d.sfxGain || 0.6) * intensity);
      const out = new Float32Array((peakFrame + totalFrames) * CH);
      for (let i = 0; i < samples.length; i++) out[peakFrame * CH + i] = samples[i];
      applyFade(out, peakFrame, peakFrame + Math.floor(0.05 * SR), true, 'qsin');
      for (let i = 0; i < sfx.length; i++) {
        if (i < out.length) out[i] += sfx[i];
      }
      return out;
    }
    case 'reverb_in': {
      const slice = samples.slice(0, fxFrames * CH);
      const wet = renderHallReverb(slice, { tailSec: 0.2, feedback: d.feedback || 0.82, damp: 0.3, wet: 0.9 * intensity });
      for (let f = 0; f < fxFrames; f++) {
        const t = f / fxFrames;
        const idx = f * CH;
        samples[idx] = samples[idx] * t + (wet[idx] || 0) * (1 - t * 0.7) * Math.sin(t * Math.PI * 0.5);
        samples[idx + 1] = samples[idx + 1] * t + (wet[idx + 1] || 0) * (1 - t * 0.7) * Math.sin(t * Math.PI * 0.5);
      }
      return samples;
    }
    case 'lp_sweep_in': {
      applyBiquadSweep(samples, 0, fxFrames, {
        mode: 'lowpass', fStart: d.fStart || 320, fEnd: d.fEnd || 18000,
        qStart: (d.q || 0.9) * intensity, qEnd: 0.8, gainStart: d.gainStart ?? 0.5, gainEnd: 1.0,
      });
      applyFade(samples, 0, Math.min(Math.floor(0.08 * SR), fxFrames), true, 'qsin');
      return samples;
    }
    case 'hp_sweep_in': {
      applyBiquadSweep(samples, 0, fxFrames, {
        mode: 'highpass', fStart: d.fStart || 3200, fEnd: d.fEnd || 35, qStart: d.q || 0.95, qEnd: 0.75,
      });
      applyFade(samples, 0, Math.min(Math.floor(0.08 * SR), fxFrames), true, 'qsin');
      return samples;
    }
    case 'bp_sweep_in': {
      applyBiquadSweep(samples, 0, fxFrames, {
        mode: 'bandpass', fStart: d.fCenter || 1100, fEnd: 1600, qStart: (d.qStart || 3.4) * intensity, qEnd: 0.5, gainStart: 0.55, gainEnd: 1.0,
      });
      applyFade(samples, 0, Math.min(Math.floor(0.1 * SR), fxFrames), true, 'qsin');
      return samples;
    }
    case 'tape_start':
      return applyTapeSpeed(samples, Math.min(effDur, 2.0), 'start', d.curve || 1.45, d.minSpeed || 0.14);
    case 'vinyl_start_crackle': {
      const started = applyTapeSpeed(samples, Math.min(effDur, 1.6), 'start', 1.5, 0.16);
      const rand = makeNoiseGen(5521);
      for (let f = 0; f < fxFrames; f++) {
        const t = f / fxFrames;
        const crack = (Math.abs(rand()) > 0.992 ? rand() * 0.25 : rand() * 0.015) * (1 - t) * intensity;
        started[f * CH] += crack;
        started[f * CH + 1] += crack;
      }
      return started;
    }
    case 'radio_tune_in': {
      const rand = makeNoiseGen(3319);
      applyBiquadSweep(samples, 0, fxFrames, { mode: 'bandpass', fStart: 1300, fEnd: 1800, qStart: 2.5, qEnd: 0.5 });
      for (let f = 0; f < fxFrames; f++) {
        const t = f / fxFrames;
        const n = rand() * Math.pow(1 - t, 1.5) * 0.22 * intensity;
        samples[f * CH] = samples[f * CH] * (0.25 + 0.75 * t) + n;
        samples[f * CH + 1] = samples[f * CH + 1] * (0.25 + 0.75 * t) + n;
      }
      return samples;
    }
    case 'bitcrush_in': {
      applyBitcrush(samples, 0, fxFrames, Math.round((d.maxHold || 16) * intensity), true);
      applyFade(samples, 0, Math.floor(0.06 * SR), true, 'qsin');
      return samples;
    }
    case 'stutter_in': {
      const sliceF = Math.min(Math.floor((d.sliceSec || 0.13) * SR), Math.floor(totalFrames * 0.25));
      const slices = d.slices || 3;
      const snip = samples.slice(0, sliceF * CH);
      applyFade(snip, 0, Math.floor(0.01 * SR), true, 'qsin');
      applyFade(snip, sliceF - Math.floor(0.012 * SR), sliceF, false, 'qsin');
      const pre = sliceF * slices;
      const out = new Float32Array((pre + totalFrames) * CH);
      for (let k = 0; k < slices; k++) {
        const g = 0.55 + 0.45 * ((k + 1) / slices);
        for (let i = 0; i < snip.length; i++) out[k * sliceF * CH + i] = snip[i] * g;
      }
      out.set(samples, pre * CH);
      return out;
    }
    case 'tremolo_in': {
      for (let f = 0; f < fxFrames; f++) {
        const t = f / fxFrames;
        const mod = 0.5 + 0.5 * Math.sin(2 * Math.PI * (d.rate || 8) * (f / SR));
        const env = t * (1 - (1 - t) * 0.8 * intensity * (1 - mod));
        samples[f * CH] *= env;
        samples[f * CH + 1] *= env;
      }
      return samples;
    }
    case 'pan_in': {
      applyPanSweep(samples, 0, fxFrames, (d.dir || -1) * 0.95, 0);
      applyFade(samples, 0, Math.floor(fxFrames * 0.4), true, 'qsin');
      return samples;
    }
    default:
      return samples;
  }
}

// ==================== High-Level Pipelines ====================

export async function processSingleClip({
  inputPath,
  outputDir,
  originalName = 'clip.mp3',
  startSec = null,
  endSec = null,
  inPreset = 'in_none',
  inDuration = 1.2,
  outPreset = 'out_cinema_hall',
  outDuration = 1.5,
  intensity = 1.0,
  outputFormat = 'mp3',
}) {
  await fs.mkdir(outputDir, { recursive: true });
  let samples = await decodeToFloat32(inputPath, startSec, endSec);
  const outObj = OUT_PRESETS.find((p) => p.id === outPreset) || OUT_PRESETS[0];
  const inObj = IN_PRESETS.find((p) => p.id === inPreset) || IN_PRESETS[IN_PRESETS.length - 1];
  const clampedInt = Math.max(0.4, Math.min(1.5, Number(intensity) || 1.0));

  samples = applyOutPreset(samples, outObj, Number(outDuration) || 1.5, clampedInt);
  samples = applyInPreset(samples, inObj, Number(inDuration) || 1.2, clampedInt);

  const base = path.basename(originalName, path.extname(originalName)).replace(/[<>:"/\\|?*]/g, '_').slice(0, 32);
  const id = crypto.randomBytes(3).toString('hex');
  const fileName = `${base}_${inObj.id}_${outObj.id}_${id}.${outputFormat}`;
  const outputPath = path.join(outputDir, fileName);

  await encodeFromFloat32(samples, outputPath, outputFormat);
  const stat = await fs.stat(outputPath);

  return {
    outputPath,
    fileName,
    durationSec: Number((samples.length / CH / SR).toFixed(2)),
    sizeBytes: stat.size,
    inPreset: inObj.id,
    outPreset: outObj.id,
    inName: inObj.name,
    outName: outObj.name,
  };
}

export async function processTransition({
  inputPathA,
  inputPathB,
  outputDir,
  nameA = 'A.mp3',
  nameB = 'B.mp3',
  transitionPreset = 'tr_eq_crossfade',
  transitionDuration = 2.0,
  intensity = 1.0,
  outputFormat = 'mp3',
}) {
  await fs.mkdir(outputDir, { recursive: true });
  const preset = TRANSITION_PRESETS.find((p) => p.id === transitionPreset) || TRANSITION_PRESETS[0];
  const d = preset.dsp;
  const clampedInt = Math.max(0.4, Math.min(1.5, Number(intensity) || 1.0));

  let aCopy = await decodeToFloat32(inputPathA);
  let bCopy = await decodeToFloat32(inputPathB);
  const framesA = Math.floor(aCopy.length / CH);
  const framesB = Math.floor(bCopy.length / CH);

  const dur = Math.max(0.35, Math.min(5.0, Number(transitionDuration) || 2.0));
  const overlapFrames = Math.min(
    Math.floor(dur * (d.tightRatio || 1) * SR),
    Math.floor(framesA * 0.55),
    Math.floor(framesB * 0.55)
  );
  const cutStart = framesA - overlapFrames;
  let out;

  if (d.type === 'crossfade') {
    if (d.curve === 'dip') {
      applyFade(aCopy, cutStart, framesA, false, 'exp');
      applyFade(bCopy, 0, overlapFrames, true, 'exp');
    } else {
      applyFade(aCopy, cutStart, framesA, false, d.curve || 'qsin');
      applyFade(bCopy, 0, overlapFrames, true, d.curve || 'qsin');
    }
    out = mixOverlap(aCopy, bCopy, cutStart);
  } else if (d.type === 'pan_crossfade') {
    applyPanSweep(aCopy, cutStart, framesA, 0, -0.92);
    applyFade(aCopy, cutStart, framesA, false, 'qsin');
    applyPanSweep(bCopy, 0, overlapFrames, 0.92, 0);
    applyFade(bCopy, 0, overlapFrames, true, 'qsin');
    out = mixOverlap(aCopy, bCopy, cutStart);
  } else if (d.type === 'dj_lp') {
    applyBiquadSweep(aCopy, cutStart, framesA, { mode: 'lowpass', fStart: 18000, fEnd: d.fLow || 360, qStart: d.q || 0.9, qEnd: (d.q || 0.9) * clampedInt, gainStart: 1, gainEnd: 0.2 });
    applyFade(aCopy, framesA - Math.floor(overlapFrames * 0.45), framesA, false, 'qsin');
    applyBiquadSweep(bCopy, 0, overlapFrames, { mode: 'lowpass', fStart: d.fLow || 360, fEnd: 18000, qStart: (d.q || 0.9) * clampedInt, qEnd: 0.85, gainStart: 0.35, gainEnd: 1 });
    applyFade(bCopy, 0, Math.floor(overlapFrames * 0.4), true, 'qsin');
    out = mixOverlap(aCopy, bCopy, cutStart);
  } else if (d.type === 'dj_hp') {
    applyBiquadSweep(aCopy, cutStart, framesA, { mode: 'highpass', fStart: 40, fEnd: d.fHigh || 2600, qStart: d.q || 0.95, qEnd: d.q || 0.95, gainStart: 1, gainEnd: 0.25 });
    applyFade(aCopy, framesA - Math.floor(overlapFrames * 0.4), framesA, false, 'qsin');
    applyFade(bCopy, 0, Math.floor(overlapFrames * 0.45), true, 'qsin');
    out = mixOverlap(aCopy, bCopy, cutStart);
  } else if (d.type === 'dj_lp_to_hp') {
    applyBiquadSweep(aCopy, cutStart, framesA, { mode: 'lowpass', fStart: 16000, fEnd: 320, gainStart: 1, gainEnd: 0.2 });
    applyFade(aCopy, framesA - Math.floor(overlapFrames * 0.4), framesA, false, 'qsin');
    applyBiquadSweep(bCopy, 0, overlapFrames, { mode: 'highpass', fStart: 2800, fEnd: 40, gainStart: 0.3, gainEnd: 1 });
    out = mixOverlap(aCopy, bCopy, cutStart);
  } else if (d.type === 'bp_bridge') {
    applyBiquadSweep(aCopy, cutStart, framesA, { mode: 'bandpass', fStart: 1800, fEnd: d.fCenter || 1100, qStart: 0.6, qEnd: 2.8, gainStart: 1, gainEnd: 0.35 });
    applyFade(aCopy, framesA - Math.floor(overlapFrames * 0.4), framesA, false, 'qsin');
    applyBiquadSweep(bCopy, 0, overlapFrames, { mode: 'bandpass', fStart: d.fCenter || 1100, fEnd: 1800, qStart: 2.8, qEnd: 0.6, gainStart: 0.4, gainEnd: 1 });
    applyFade(bCopy, 0, Math.floor(overlapFrames * 0.35), true, 'qsin');
    out = mixOverlap(aCopy, bCopy, cutStart);
  } else if (d.type === 'reverb_wash') {
    const washSlice = aCopy.slice(cutStart * CH, framesA * CH);
    applyFade(washSlice, 0, Math.floor(overlapFrames * 0.35), true, 'qsin');
    const wet = renderHallReverb(washSlice, { tailSec: Math.max(1.5, dur * 0.9), feedback: d.feedback || 0.85, damp: d.damp || 0.3, wet: (d.wet || 0.85) * clampedInt });
    applyFade(aCopy, cutStart, framesA, false, 'qsin');
    applyFade(bCopy, 0, overlapFrames, true, 'qsin');
    out = mixOverlap(aCopy, bCopy, cutStart);
    for (let i = 0; i < wet.length; i++) {
      const dst = cutStart * CH + i;
      if (dst < out.length) out[dst] += wet[i] * 0.72;
    }
  } else if (d.type === 'reverb_reverse_bridge') {
    const aTail = applyOutPreset(aCopy, OUT_PRESETS[0], dur * 0.7, clampedInt);
    const bSwell = applyReverseSwell(bCopy, Math.min(1.4, dur * 0.65), { grabSec: 0.5, wet: 0.92 * clampedInt });
    const joinPos = Math.max(0, framesA - Math.floor(Math.min(1.4, dur * 0.65) * SR));
    out = mixOverlap(aTail, bSwell, joinPos);
  } else if (d.type === 'echo_bridge') {
    const aEcho = applyEchoTail(aCopy, { delaySec: d.delaySec || 0.32, repeats: 3, decay: 0.55, pingPong: d.pingPong, darken: true });
    applyFade(bCopy, 0, Math.floor(overlapFrames * 0.35), true, 'qsin');
    out = mixOverlap(aEcho, bCopy, framesA - Math.floor(0.12 * SR));
  } else if (d.type === 'sfx_mask') {
    applyFade(aCopy, cutStart, framesA, false, 'qsin');
    applyFade(bCopy, 0, overlapFrames, true, 'qsin');
    out = mixOverlap(aCopy, bCopy, cutStart);
    const { buf: sfx, peakFrame } = synthesizeSfx(d.sfx, Math.max(1.2, dur), (d.gain || 0.78) * clampedInt);
    const center = cutStart + Math.floor(overlapFrames * 0.5);
    const pos = Math.max(0, center - peakFrame);
    for (let i = 0; i < sfx.length; i++) {
      const dst = pos * CH + i;
      if (dst < out.length) out[dst] += sfx[i];
    }
  } else if (d.type === 'tapestop_cut') {
    const aStop = applyTapeSpeed(aCopy, Math.min(dur * 0.55, 1.0), 'stop', 1.9, 0.03);
    const gap = Math.floor((d.gapSec || 0.14) * SR);
    applyFade(bCopy, 0, Math.floor(0.02 * SR), true, 'qsin');
    out = concatWithGap(aStop, bCopy, gap);
  } else if (d.type === 'tapestop_spinup') {
    const aStop = applyTapeSpeed(aCopy, Math.min(dur * 0.5, 0.9), 'stop', 1.8, 0.04);
    const bStart = applyTapeSpeed(bCopy, Math.min(dur * 0.5, 0.9), 'start', 1.5, 0.14);
    out = concatWithGap(aStop, bStart, Math.floor(0.06 * SR));
  } else if (d.type === 'stutter_cut') {
    const aStut = applyOutPreset(aCopy, { dsp: { type: 'stutter_out', slices: 3, sliceSec: 0.13 } }, dur, clampedInt);
    applyFade(bCopy, 0, Math.floor(0.02 * SR), true, 'qsin');
    out = concatWithGap(aStut, bCopy, 0);
  } else if (d.type === 'bitcrush_swap') {
    applyBitcrush(aCopy, cutStart, framesA, Math.round(16 * clampedInt), false);
    applyFade(aCopy, cutStart, framesA, false, 'qsin');
    applyBitcrush(bCopy, 0, overlapFrames, Math.round(16 * clampedInt), true);
    applyFade(bCopy, 0, overlapFrames, true, 'qsin');
    out = mixOverlap(aCopy, bCopy, cutStart);
  } else {
    // gap_cut
    applyFade(aCopy, framesA - Math.floor(0.08 * SR), framesA, false, 'qsin');
    applyFade(bCopy, 0, Math.floor(0.015 * SR), true, 'qsin');
    out = concatWithGap(aCopy, bCopy, Math.floor((d.gapSec || 0.25) * SR));
  }

  const baseA = path.basename(nameA, path.extname(nameA)).replace(/[<>:"/\\|?*]/g, '_').slice(0, 18);
  const baseB = path.basename(nameB, path.extname(nameB)).replace(/[<>:"/\\|?*]/g, '_').slice(0, 18);
  const id = crypto.randomBytes(3).toString('hex');
  const fileName = `${baseA}_x_${baseB}_${preset.id}_${id}.${outputFormat}`;
  const outputPath = path.join(outputDir, fileName);

  await encodeFromFloat32(out, outputPath, outputFormat);
  const stat = await fs.stat(outputPath);

  return {
    outputPath,
    fileName,
    durationSec: Number((out.length / CH / SR).toFixed(2)),
    sizeBytes: stat.size,
    transitionPreset: preset.id,
    transitionName: preset.name,
  };
}

function mixOverlap(a, b, offsetFrames) {
  const fA = Math.floor(a.length / CH);
  const fB = Math.floor(b.length / CH);
  const total = Math.max(fA, offsetFrames + fB);
  const out = new Float32Array(total * CH);
  out.set(a);
  for (let i = 0; i < b.length; i++) {
    out[offsetFrames * CH + i] += b[i];
  }
  return out;
}

function concatWithGap(a, b, gapFrames) {
  const fA = Math.floor(a.length / CH);
  const fB = Math.floor(b.length / CH);
  const out = new Float32Array((fA + gapFrames + fB) * CH);
  out.set(a);
  out.set(b, (fA + gapFrames) * CH);
  return out;
}
