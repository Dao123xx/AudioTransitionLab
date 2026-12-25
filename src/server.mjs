import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CATEGORIES, IN_PRESETS, OUT_PRESETS, TRANSITION_PRESETS } from './presets.mjs';
import {
  ensureDemoTrack,
  probeAudio,
  processSingleClip,
  processTransition,
} from './dsp-engine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
};

function sendJson(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

async function streamFile(req, res, filePath, download = false, downloadName = '') {
  try {
    const stat = await fsp.stat(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME[ext] || 'application/octet-stream';

    if (download) {
      const enc = encodeURIComponent(downloadName || path.basename(filePath));
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': stat.size,
        'Content-Disposition': `attachment; filename="audio${ext}"; filename*=UTF-8''${enc}`,
      });
      fs.createReadStream(filePath).pipe(res);
      return;
    }

    const range = req.headers.range;
    if (range) {
      const [s, e] = range.replace(/bytes=/, '').split('-');
      const start = parseInt(s, 10) || 0;
      const end = e ? parseInt(e, 10) : stat.size - 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Content-Type': contentType,
      });
      fs.createReadStream(filePath, { start, end }).pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': stat.size,
        'Accept-Ranges': 'bytes',
      });
      fs.createReadStream(filePath).pipe(res);
    }
  } catch {
    sendJson(res, 404, { error: '文件不存在或已过期清理' });
  }
}

export async function startWebServer({
  port = parseInt(process.env.PORT || '4322', 10),
  host = process.env.HOST || (process.env.AUDIOLAB_CLOUD === '1' ? '0.0.0.0' : '127.0.0.1'),
  openBrowser = false,
} = {}) {
  const isCloud = process.env.AUDIOLAB_CLOUD === '1';
  const outputDir = isCloud
    ? path.join(os.tmpdir(), 'audiolab-cloud-output')
    : path.join(PROJECT_ROOT, 'output');
  const uploadDir = path.join(os.tmpdir(), 'audiolab-uploads');
  const demoDir = path.join(os.tmpdir(), 'audiolab-demos');

  await fsp.mkdir(outputDir, { recursive: true });
  await fsp.mkdir(uploadDir, { recursive: true });
  await fsp.mkdir(demoDir, { recursive: true });

  // Prepare built-in demo tracks (A & B) so online/local users can 1-click audition all 100 presets
  const demoPathA = path.join(demoDir, 'Demo_A_SynthPop_120BPM.mp3');
  const demoPathB = path.join(demoDir, 'Demo_B_Electro_128BPM.mp3');
  ensureDemoTrack(demoPathA, 'A').catch(() => {});
  ensureDemoTrack(demoPathB, 'B').catch(() => {});

  const uploads = new Map();
  const renders = new Map();

  // Auto-cleanup in cloud mode every 5 minutes
  if (isCloud) {
    setInterval(() => {
      const cutoff = Date.now() - 30 * 60 * 1000;
      for (const [id, rec] of renders.entries()) {
        if ((rec.createdAt || 0) < cutoff) {
          if (rec.outputPath) fsp.unlink(rec.outputPath).catch(() => {});
          renders.delete(id);
        }
      }
      for (const [id, rec] of uploads.entries()) {
        if (!rec.isDemo && (rec.createdAt || 0) < cutoff) {
          if (rec.filePath) fsp.unlink(rec.filePath).catch(() => {});
          uploads.delete(id);
        }
      }
    }, 5 * 60 * 1000).unref();
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const p = url.pathname;

    if (req.method === 'GET' && p === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        service: 'audiotransitionlab',
        isCloud,
        presetsTotal: OUT_PRESETS.length + IN_PRESETS.length + TRANSITION_PRESETS.length,
      });
    }

    if (req.method === 'GET' && p === '/api/presets') {
      return sendJson(res, 200, {
        isCloud,
        outputDir: isCloud ? '云端临时空间（30 分钟自动清理）' : outputDir,
        categories: CATEGORIES,
        outPresets: OUT_PRESETS,
        inPresets: IN_PRESETS,
        transitionPresets: TRANSITION_PRESETS,
        counts: {
          out: OUT_PRESETS.length,
          in: IN_PRESETS.length,
          transition: TRANSITION_PRESETS.length,
          total: OUT_PRESETS.length + IN_PRESETS.length + TRANSITION_PRESETS.length,
        },
      });
    }

    if (req.method === 'POST' && p === '/api/load-demo') {
      const which = url.searchParams.get('which') || 'A';
      const target = which === 'B' ? demoPathB : demoPathA;
      await ensureDemoTrack(target, which === 'B' ? 'B' : 'A');
      const stat = await fsp.stat(target);
      const info = await probeAudio(target);
      const id = `demo_${which}_${crypto.randomBytes(3).toString('hex')}`;
      const rec = {
        id,
        name: which === 'B' ? '演示曲 B · 动感电音 (128 BPM).mp3' : '演示曲 A · 氛围合成器 (120 BPM).mp3',
        filePath: target,
        durationSec: Number(info.durationSec.toFixed(2)),
        sizeBytes: stat.size,
        isDemo: true,
        createdAt: Date.now(),
      };
      uploads.set(id, rec);
      return sendJson(res, 200, { upload: rec });
    }

    if (req.method === 'POST' && p === '/api/upload') {
      const name = req.headers['x-filename']
        ? decodeURIComponent(String(req.headers['x-filename']))
        : `audio_${Date.now()}.mp3`;
      const id = crypto.randomBytes(6).toString('hex');
      const ext = path.extname(name) || '.mp3';
      const filePath = path.join(uploadDir, `${id}${ext}`);

      const ws = fs.createWriteStream(filePath);
      let bytes = 0;
      req.on('data', (c) => { bytes += c.length; });
      await new Promise((resolve, reject) => {
        req.pipe(ws);
        ws.on('finish', resolve);
        ws.on('error', reject);
        req.on('error', reject);
      });

      if (bytes === 0) {
        await fsp.unlink(filePath).catch(() => {});
        return sendJson(res, 400, { error: '上传文件为空' });
      }

      const info = await probeAudio(filePath);
      const rec = {
        id,
        name,
        filePath,
        durationSec: Number(info.durationSec.toFixed(2)),
        sizeBytes: bytes,
        createdAt: Date.now(),
      };
      uploads.set(id, rec);
      return sendJson(res, 200, { upload: rec });
    }

    const upStream = p.match(/^\/api\/uploads\/([a-zA-Z0-9_]+)\/stream$/);
    if (req.method === 'GET' && upStream) {
      const rec = uploads.get(upStream[1]);
      if (!rec) return sendJson(res, 404, { error: '源文件不存在' });
      return streamFile(req, res, rec.filePath, false);
    }

    if (req.method === 'POST' && p === '/api/render/single') {
      try {
        const body = await readJsonBody(req);
        const src = uploads.get(body.uploadId);
        if (!src) return sendJson(res, 400, { error: '请先上传音频或点击「一键加载演示曲」' });

        const t0 = Date.now();
        const result = await processSingleClip({
          inputPath: src.filePath,
          outputDir,
          originalName: src.name,
          startSec: body.startSec !== '' && body.startSec !== null && body.startSec !== undefined ? Number(body.startSec) : null,
          endSec: body.endSec !== '' && body.endSec !== null && body.endSec !== undefined ? Number(body.endSec) : null,
          inPreset: body.inPreset || 'in_none',
          inDuration: Number(body.inDuration) || 1.2,
          outPreset: body.outPreset || 'out_cinema_hall',
          outDuration: Number(body.outDuration) || 1.5,
          intensity: Number(body.intensity) || 1.0,
          outputFormat: body.outputFormat || 'mp3',
        });

        const id = crypto.randomBytes(6).toString('hex');
        const rec = { id, ...result, elapsedMs: Date.now() - t0, createdAt: Date.now() };
        renders.set(id, rec);
        return sendJson(res, 200, { render: rec });
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    if (req.method === 'POST' && p === '/api/render/transition') {
      try {
        const body = await readJsonBody(req);
        const srcA = uploads.get(body.uploadIdA);
        const srcB = uploads.get(body.uploadIdB);
        if (!srcA || !srcB) return sendJson(res, 400, { error: '请先上传音频 A 和音频 B（或点击加载演示双轨）' });

        const t0 = Date.now();
        const result = await processTransition({
          inputPathA: srcA.filePath,
          inputPathB: srcB.filePath,
          outputDir,
          nameA: srcA.name,
          nameB: srcB.name,
          transitionPreset: body.transitionPreset || 'tr_eq_crossfade',
          transitionDuration: Number(body.transitionDuration) || 2.0,
          intensity: Number(body.intensity) || 1.0,
          outputFormat: body.outputFormat || 'mp3',
        });

        const id = crypto.randomBytes(6).toString('hex');
        const rec = { id, ...result, elapsedMs: Date.now() - t0, createdAt: Date.now() };
        renders.set(id, rec);
        return sendJson(res, 200, { render: rec });
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    const rndStream = p.match(/^\/api\/renders\/([a-f0-9]+)\/(stream|download)$/);
    if (req.method === 'GET' && rndStream) {
      const rec = renders.get(rndStream[1]);
      if (!rec) return sendJson(res, 404, { error: '渲染结果不存在' });
      return streamFile(req, res, rec.outputPath, rndStream[2] === 'download', rec.fileName);
    }

    if (req.method === 'POST' && p === '/api/open-output') {
      if (isCloud) return sendJson(res, 400, { error: '云端模式不支持打开本地目录' });
      const renderId = url.searchParams.get('id');
      const rec = renderId ? renders.get(renderId) : null;
      execFile('open', rec?.outputPath ? ['-R', rec.outputPath] : [outputDir], () => {});
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'GET') {
      const rel = p === '/' ? '/index.html' : p;
      const fp = path.join(PUBLIC_DIR, path.normalize(rel));
      if (fp.startsWith(PUBLIC_DIR) && fs.existsSync(fp) && fs.statSync(fp).isFile()) {
        const ext = path.extname(fp).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        fs.createReadStream(fp).pipe(res);
        return;
      }
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  server.listen(port, host, () => {
    const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
    const addr = `http://${displayHost}:${port}`;
    console.log(`\n  🎛️  丝滑一下 · 音频转场实验室 (AudioTransitionLab) 已启动`);
    console.log(`  ➜  访问地址: ${addr} (${isCloud ? '云端模式' : '本地模式'})`);
    console.log(`  ➜  内置预设: 50 出场 + 25 入场 + 25 衔接 = 100 个\n`);
    if (openBrowser && !isCloud) {
      execFile('open', [addr], () => {});
    }
  });

  return server;
}
