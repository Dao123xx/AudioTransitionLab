import readline from 'node:readline';
import path from 'node:path';
import { IN_PRESETS, OUT_PRESETS, TRANSITION_PRESETS } from './presets.mjs';
import { processSingleClip, processTransition } from './dsp-engine.mjs';

const TOOLS = [
  {
    name: 'audiolab_list_presets',
    description: '列出音频转场实验室内置的 100 个一键音频预设（50 出场 + 25 入场 + 25 双轨衔接），支持按类型或关键词筛选。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['out', 'in', 'transition', 'all'], description: '预设大类' },
        keyword: { type: 'string', description: '可选：按中文场景词搜索，如 混响 / 黑胶 / 水下 / 口播' },
      },
    },
  },
  {
    name: 'audiolab_single_fx',
    description: '给单个音频或视频音轨一键施加专业入场/出场效果（如电影感混响断尾、黑胶骤停、潜入水下、电影倒放吸气等）。',
    inputSchema: {
      type: 'object',
      properties: {
        inputPath: { type: 'string', description: '本地音视频文件绝对路径' },
        outputDir: { type: 'string', description: '可选：输出目录' },
        inPreset: { type: 'string', description: '入场预设 ID，默认 in_none' },
        outPreset: { type: 'string', description: '出场预设 ID，默认 out_cinema_hall' },
        inDuration: { type: 'number', description: '入场时长（秒），默认 1.2' },
        outDuration: { type: 'number', description: '出场时长（秒），默认 1.5' },
        intensity: { type: 'number', description: '效果强度 0.4~1.5，默认 1.0' },
        outputFormat: { type: 'string', enum: ['mp3', 'wav'], description: '输出格式，默认 mp3' },
      },
      required: ['inputPath'],
    },
  },
  {
    name: 'audiolab_transition',
    description: '将两段本地音频 A 和 B 在剪辑点无缝衔接（支持等功率叠化、DJ 滤波桥接、混响冲刷、气浪冲击掩蔽、黑胶急刹切歌等 25 种预设）。',
    inputSchema: {
      type: 'object',
      properties: {
        inputPathA: { type: 'string', description: '前段音频 A 绝对路径' },
        inputPathB: { type: 'string', description: '后段音频 B 绝对路径' },
        outputDir: { type: 'string', description: '可选：输出目录' },
        transitionPreset: { type: 'string', description: '转场预设 ID，默认 tr_eq_crossfade' },
        transitionDuration: { type: 'number', description: '转场重叠时长（秒），默认 2.0' },
        intensity: { type: 'number', description: '效果强度 0.4~1.5，默认 1.0' },
        outputFormat: { type: 'string', enum: ['mp3', 'wav'], description: '输出格式，默认 mp3' },
      },
      required: ['inputPathA', 'inputPathB'],
    },
  },
];

function writeMsg(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

export function startMcpServer() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let req;
    try { req = JSON.parse(line); } catch { return; }
    const { id, method, params } = req;

    try {
      if (method === 'initialize') {
        writeMsg({
          jsonrpc: '2.0', id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'audiotransitionlab', version: '1.0.0' },
          },
        });
      } else if (method === 'notifications/initialized') {
        // no-op
      } else if (method === 'tools/list') {
        writeMsg({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      } else if (method === 'tools/call') {
        const name = params?.name;
        const args = params?.arguments || {};

        if (name === 'audiolab_list_presets') {
          const kind = args.kind || 'all';
          const kw = (args.keyword || '').trim().toLowerCase();
          const filter = (arr) =>
            arr
              .filter((p) => !kw || `${p.name} ${p.desc} ${p.tag} ${p.keywords}`.toLowerCase().includes(kw))
              .map(({ id: pid, name: pname, desc, cat, tag }) => ({ id: pid, name: pname, desc, cat, tag }));
          const out = {};
          if (kind === 'all' || kind === 'out') out.out = filter(OUT_PRESETS);
          if (kind === 'all' || kind === 'in') out.in = filter(IN_PRESETS);
          if (kind === 'all' || kind === 'transition') out.transition = filter(TRANSITION_PRESETS);
          writeMsg({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] } });
        } else if (name === 'audiolab_single_fx') {
          const abs = path.resolve(args.inputPath);
          const outDir = args.outputDir ? path.resolve(args.outputDir) : path.join(path.dirname(abs), 'output');
          const res = await processSingleClip({
            inputPath: abs, outputDir: outDir, originalName: path.basename(abs),
            inPreset: args.inPreset || 'in_none', outPreset: args.outPreset || 'out_cinema_hall',
            inDuration: args.inDuration || 1.2, outDuration: args.outDuration || 1.5,
            intensity: args.intensity || 1.0, outputFormat: args.outputFormat || 'mp3',
          });
          writeMsg({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] } });
        } else if (name === 'audiolab_transition') {
          const absA = path.resolve(args.inputPathA);
          const absB = path.resolve(args.inputPathB);
          const outDir = args.outputDir ? path.resolve(args.outputDir) : path.join(path.dirname(absA), 'output');
          const res = await processTransition({
            inputPathA: absA, inputPathB: absB, outputDir: outDir,
            nameA: path.basename(absA), nameB: path.basename(absB),
            transitionPreset: args.transitionPreset || 'tr_eq_crossfade',
            transitionDuration: args.transitionDuration || 2.0,
            intensity: args.intensity || 1.0, outputFormat: args.outputFormat || 'mp3',
          });
          writeMsg({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] } });
        } else {
          writeMsg({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${name}` } });
        }
      } else if (id !== undefined) {
        writeMsg({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
      }
    } catch (err) {
      if (id !== undefined) {
        writeMsg({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: err.message }] } });
      }
    }
  });
}
