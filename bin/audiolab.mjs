#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { startWebServer } from '../src/server.mjs';
import { startMcpServer } from '../src/mcp.mjs';
import { resolveBin } from '../src/dsp-engine.mjs';
import { IN_PRESETS, OUT_PRESETS, TRANSITION_PRESETS } from '../src/presets.mjs';

const args = process.argv.slice(2);
const cmd = args[0] || 'ui';

if (cmd === 'doctor') {
  const ff = resolveBin('ffmpeg');
  let ok = false;
  try { execFileSync(ff, ['-version'], { stdio: 'ignore' }); ok = true; } catch {}
  console.log('🎛️  丝滑一下 · 音频转场实验室 (AudioTransitionLab) 环境体检：');
  console.log(`  Node.js : ✅ ${process.version}`);
  console.log(`  ffmpeg  : ${ok ? `✅ ${ff}` : '❌ 未安装'}`);
  console.log(`  预设库  : ✅ ${OUT_PRESETS.length} 出场 + ${IN_PRESETS.length} 入场 + ${TRANSITION_PRESETS.length} 衔接 = ${OUT_PRESETS.length + IN_PRESETS.length + TRANSITION_PRESETS.length} 个`);
} else if (cmd === 'mcp') {
  startMcpServer();
} else if (cmd === 'ui') {
  let port;
  const idx = args.indexOf('--port');
  if (idx !== -1 && args[idx + 1]) port = Number(args[idx + 1]) || undefined;
  const noOpen = args.includes('--no-open');
  await startWebServer({ port, openBrowser: !noOpen });
} else {
  console.log('用法: audiolab ui [--port 4322] [--no-open] | audiolab mcp | audiolab doctor');
}
