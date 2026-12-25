const FAV_KEY = 'audiolab_favorites_v2';

const state = {
  mode: 'out', // 'out' | 'in' | 'transition'
  category: { out: 'hot', in: 'hot', transition: 'hot' },
  search: '',
  isCloud: false,
  autoPreview: true,
  categories: {},
  presets: { out: [], in: [], transition: [] },
  selectedOut: 'out_cinema_hall',
  selectedIn: 'in_none',
  selectedTrans: 'tr_reverb_wash',
  singleUpload: null,
  uploadA: null,
  uploadB: null,
  currentRender: null,
  abMode: 'fx', // 'fx' | 'orig'
  history: [],
  wavePeaks: null,
  rendering: false,
  favorites: new Set(JSON.parse(localStorage.getItem(FAV_KEY) || '[]')),
};

const $ = (id) => document.getElementById(id);
const audioEl = $('audioEl');
const canvas = $('waveCanvas');
const ctx = canvas.getContext('2d');
let audioCtx = null;

function saveFavorites() {
  localStorage.setItem(FAV_KEY, JSON.stringify([...state.favorites]));
}

function getPresetById(kind, id) {
  return (state.presets[kind] || []).find((p) => p.id === id);
}

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '00:00.0';
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return `${String(m).padStart(2, '0')}:${s}`;
}

// ==================== Waveform Renderer ====================
async function loadWaveformFromUrl(url) {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const resp = await fetch(url);
    const arr = await resp.arrayBuffer();
    const decoded = await audioCtx.decodeAudioData(arr);
    const ch0 = decoded.getChannelData(0);
    const bars = 160;
    const step = Math.max(1, Math.floor(ch0.length / bars));
    const peaks = new Float32Array(bars);
    let maxVal = 0.01;
    for (let i = 0; i < bars; i++) {
      let sum = 0;
      const start = i * step;
      for (let j = 0; j < step; j += 4) {
        const v = Math.abs(ch0[start + j] || 0);
        if (v > sum) sum = v;
      }
      peaks[i] = sum;
      if (sum > maxVal) maxVal = sum;
    }
    for (let i = 0; i < bars; i++) peaks[i] /= maxVal;
    state.wavePeaks = peaks;
    drawWaveform();
  } catch {
    state.wavePeaks = null;
    drawWaveform();
  }
}

function drawWaveform() {
  const rect = canvas.parentElement.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(200, Math.floor(rect.width));
  const h = Math.max(60, Math.floor(rect.height));
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const dur = audioEl.duration || state.currentRender?.durationSec || 1;
  const cur = audioEl.currentTime || 0;
  const progress = Math.max(0, Math.min(1, cur / dur));

  // Highlight FX active region on waveform
  const region = state.abMode === 'fx' ? state.currentRender?.fxRegion : null;
  if (region && dur > 0) {
    const rx1 = Math.max(0, Math.min(1, region.start / dur)) * w;
    const rx2 = Math.max(0, Math.min(1, region.end / dur)) * w;
    ctx.fillStyle = 'rgba(240, 100, 56, 0.12)';
    ctx.fillRect(rx1, 0, Math.max(2, rx2 - rx1), h);
    ctx.fillStyle = 'rgba(240, 100, 56, 0.45)';
    ctx.fillRect(rx1, 0, 1, h);
  }

  // Center baseline
  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  ctx.fillRect(0, h / 2, w, 1);

  const peaks = state.wavePeaks;
  if (peaks) {
    const n = peaks.length;
    const slot = w / n;
    const barW = Math.max(1.5, slot * 0.56);
    for (let i = 0; i < n; i++) {
      const x = i * slot + (slot - barW) * 0.5;
      const barH = Math.max(3, peaks[i] * (h * 0.78));
      const y = (h - barH) * 0.5;
      const barFrac = i / n;
      const inFx = region && dur > 0 && barFrac >= region.start / dur && barFrac <= region.end / dur;
      if (barFrac <= progress) {
        ctx.fillStyle = '#f06438';
      } else if (inFx) {
        ctx.fillStyle = 'rgba(240, 100, 56, 0.52)';
      } else {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.24)';
      }
      ctx.fillRect(x, y, barW, barH);
    }
  } else {
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.font = '12px -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('点击下方预设卡片，即可实时生成波形并试听', w / 2, h / 2 + 4);
  }

  // Playhead line
  if (state.wavePeaks) {
    const px = progress * w;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(px, 0, 1.5, h);
  }
}

$('waveBox').addEventListener('click', (e) => {
  if (!audioEl.duration) return;
  const rect = canvas.getBoundingClientRect();
  const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  audioEl.currentTime = frac * audioEl.duration;
  if (audioEl.paused) audioEl.play().catch(() => {});
  drawWaveform();
});

function tickPlayback() {
  if (!audioEl.paused) {
    $('timeReadout').textContent = `${fmtTime(audioEl.currentTime)} / ${fmtTime(audioEl.duration || 0)}`;
    drawWaveform();
    requestAnimationFrame(tickPlayback);
  }
}

audioEl.addEventListener('play', () => {
  $('playPauseBtn').textContent = '❚❚ 暂停';
  requestAnimationFrame(tickPlayback);
});
audioEl.addEventListener('pause', () => {
  $('playPauseBtn').textContent = '▶ 播放';
  drawWaveform();
});
audioEl.addEventListener('ended', () => {
  $('playPauseBtn').textContent = '▶ 播放';
  drawWaveform();
});
audioEl.addEventListener('loadedmetadata', () => {
  $('timeReadout').textContent = `${fmtTime(audioEl.currentTime)} / ${fmtTime(audioEl.duration || 0)}`;
  drawWaveform();
});

$('playPauseBtn').addEventListener('click', () => {
  if (!audioEl.src) return;
  if (audioEl.paused) audioEl.play().catch(() => {});
  else audioEl.pause();
});

$('replayCueBtn').addEventListener('click', () => {
  if (!audioEl.src) return;
  const cue = state.abMode === 'fx' ? (state.currentRender?.focusSec || 0) : 0;
  audioEl.currentTime = Math.min(cue, Math.max(0, (audioEl.duration || 1) - 0.5));
  audioEl.play().catch(() => {});
});

// Keyboard shortcuts: Space (play/pause), R (replay cue)
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.code === 'Space' && audioEl.src) {
    e.preventDefault();
    if (audioEl.paused) audioEl.play().catch(() => {});
    else audioEl.pause();
  } else if ((e.key === 'r' || e.key === 'R') && audioEl.src) {
    e.preventDefault();
    $('replayCueBtn').click();
  }
});

// A / B Instant Compare
$('abSwitch').addEventListener('click', (e) => {
  const btn = e.target.closest('.ab-btn');
  if (!btn || btn.disabled || !state.currentRender) return;
  const next = btn.dataset.ab;
  if (next === state.abMode) return;
  state.abMode = next;
  $('abSwitch').querySelectorAll('.ab-btn').forEach((b) => b.classList.toggle('active', b === btn));

  const url =
    next === 'fx'
      ? `/api/renders/${state.currentRender.id}/stream`
      : `/api/uploads/${state.singleUpload.id}/stream`;
  const wasPlaying = !audioEl.paused;
  audioEl.src = url;
  loadWaveformFromUrl(url);
  audioEl.oncanplay = () => {
    audioEl.oncanplay = null;
    if (next === 'fx') audioEl.currentTime = state.currentRender.focusSec || 0;
    if (wasPlaying) audioEl.play().catch(() => {});
  };
});

// ==================== Sources & Uploads ====================
async function uploadFile(file) {
  const res = await fetch('/api/upload', {
    method: 'POST',
    headers: { 'x-filename': encodeURIComponent(file.name), 'Content-Type': 'application/octet-stream' },
    body: file,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '上传失败');
  return data.upload;
}

function setSingleUpload(u) {
  state.singleUpload = u;
  $('singleTrackName').textContent = u.name;
  $('singleTrackDur').textContent = `${u.durationSec}s`;
  $('startSec').value = '0';
  $('endSec').value = u.durationSec > 12 ? '10' : '';
}

async function loadRandomSingle(autoRender = false) {
  const exclude = state.singleUpload?.name || '';
  $('shuffleSingleBtn').textContent = '切换中...';
  try {
    const res = await fetch(`/api/load-demo?exclude=${encodeURIComponent(exclude)}`, { method: 'POST' });
    const data = await res.json();
    if (data.upload) {
      setSingleUpload(data.upload);
      if (autoRender) await runRender();
    }
  } finally {
    $('shuffleSingleBtn').textContent = '🎲 随机换歌';
  }
}

async function loadRandomDual(autoRender = false) {
  $('shuffleDualBtn').textContent = '抽取中...';
  try {
    const res = await fetch('/api/load-demo-pair', { method: 'POST' });
    const data = await res.json();
    if (data.uploadA && data.uploadB) {
      state.uploadA = data.uploadA;
      state.uploadB = data.uploadB;
      $('textA').textContent = `${data.uploadA.name} (${data.uploadA.durationSec}s)`;
      $('textB').textContent = `${data.uploadB.name} (${data.uploadB.durationSec}s)`;
      if (autoRender) await runRender();
    }
  } finally {
    $('shuffleDualBtn').textContent = '🎲 随机双曲';
  }
}

function wireDrop(elId, inputId, onFile) {
  const el = $(elId);
  const input = $(inputId);
  el.addEventListener('click', () => input.click());
  input.addEventListener('change', async () => {
    if (input.files?.[0]) await onFile(input.files[0]);
    input.value = '';
  });
  ['dragenter', 'dragover'].forEach((ev) =>
    el.addEventListener(ev, (e) => { e.preventDefault(); el.classList.add('dragover'); })
  );
  ['dragleave', 'drop'].forEach((ev) =>
    el.addEventListener(ev, (e) => { e.preventDefault(); el.classList.remove('dragover'); })
  );
  el.addEventListener('drop', async (e) => {
    const f = e.dataTransfer?.files?.[0];
    if (f) await onFile(f);
  });
}

wireDrop('singleDrop', 'singleFile', async (file) => {
  $('singleTrackName').textContent = '上传分析中...';
  setSingleUpload(await uploadFile(file));
  if (state.autoPreview) await runRender();
});
$('uploadSingleBtn').addEventListener('click', () => $('singleFile').click());
$('shuffleSingleBtn').addEventListener('click', () => loadRandomSingle(state.autoPreview));
$('trimToggleBtn').addEventListener('click', () => $('trimDrawer').classList.toggle('hidden'));
$('fullLenBtn').addEventListener('click', () => { $('startSec').value = '0'; $('endSec').value = ''; });

wireDrop('dropA', 'fileA', async (file) => {
  $('textA').textContent = '上传中...';
  state.uploadA = await uploadFile(file);
  $('textA').textContent = `${state.uploadA.name} (${state.uploadA.durationSec}s)`;
});
wireDrop('dropB', 'fileB', async (file) => {
  $('textB').textContent = '上传中...';
  state.uploadB = await uploadFile(file);
  $('textB').textContent = `${state.uploadB.name} (${state.uploadB.durationSec}s)`;
});
$('shuffleDualBtn').addEventListener('click', () => loadRandomDual(state.autoPreview));

// ==================== Tabs, Filters, Presets ====================
$('autoPreviewCheck').addEventListener('change', (e) => {
  state.autoPreview = e.target.checked;
});

$('primaryTabs').addEventListener('click', async (e) => {
  const btn = e.target.closest('.mode-tab');
  if (!btn) return;
  state.mode = btn.dataset.mode;
  state.search = '';
  $('searchInput').value = '';

  document.querySelectorAll('.mode-tab').forEach((b) => b.classList.toggle('active', b === btn));
  const isTrans = state.mode === 'transition';
  $('singleSourceBar').classList.toggle('hidden', isTrans);
  $('trimDrawer').classList.add('hidden');
  $('dualSourceBar').classList.toggle('hidden', !isTrans);

  renderCategoryPills();
  renderPresetGrid();
  renderDock();

  if (isTrans && (!state.uploadA || !state.uploadB)) {
    await loadRandomDual(false);
  }
});

$('searchInput').addEventListener('input', (e) => {
  state.search = e.target.value.trim().toLowerCase();
  renderPresetGrid();
});

$('durSlider').addEventListener('input', (e) => { $('durVal').textContent = `${e.target.value}s`; });
$('intSlider').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  $('intVal').textContent = v <= 0.7 ? '轻柔' : v >= 1.2 ? '浓郁' : '标准';
});

$('openOutBtn').addEventListener('click', () => fetch('/api/open-output', { method: 'POST' }));
$('revealBtn').addEventListener('click', () => {
  if (state.currentRender) fetch(`/api/open-output?id=${state.currentRender.id}`, { method: 'POST' });
});

function renderCategoryPills() {
  const mode = state.mode;
  const list = [...(state.categories[mode] || [])];
  const favCount = (state.presets[mode] || []).filter((p) => state.favorites.has(p.id)).length;
  const allIdx = list.findIndex((c) => c.id === 'all');
  const favPill = { id: 'fav', name: `⭐ 收藏 (${favCount})` };
  if (allIdx >= 0) list.splice(allIdx, 0, favPill);
  else list.push(favPill);

  const activeCat = state.category[mode];
  $('categoryPills').innerHTML = list
    .map((c) => `<button type="button" class="cat-pill ${c.id === activeCat ? 'active' : ''}" data-cat="${c.id}">${c.name}</button>`)
    .join('');

  $('categoryPills').onclick = (e) => {
    const btn = e.target.closest('.cat-pill');
    if (!btn) return;
    state.category[mode] = btn.dataset.cat;
    state.search = '';
    $('searchInput').value = '';
    renderCategoryPills();
    renderPresetGrid();
  };
}

function renderPresetGrid() {
  const mode = state.mode;
  const all = state.presets[mode] || [];
  const cat = state.category[mode];
  const kw = state.search;

  let filtered = all;
  if (kw) {
    filtered = all.filter((p) => `${p.name} ${p.desc} ${p.tag || ''} ${p.keywords || ''}`.toLowerCase().includes(kw));
    $('filterHint').textContent = `搜索 "${kw}" · 命中 ${filtered.length} 个预设`;
  } else if (cat === 'hot') {
    filtered = all.filter((p) => p.hot);
    $('filterHint').textContent = `热门精选 Top ${filtered.length} · 点击上方场景胶囊或搜索探索全部 ${all.length} 个`;
  } else if (cat === 'fav') {
    filtered = all.filter((p) => state.favorites.has(p.id));
    $('filterHint').textContent = `我的收藏 · 共 ${filtered.length} 个`;
  } else if (cat === 'all') {
    $('filterHint').textContent = `全部预设 · 共 ${filtered.length} 个`;
  } else {
    filtered = all.filter((p) => p.cat === cat);
    const catObj = (state.categories[mode] || []).find((c) => c.id === cat);
    $('filterHint').textContent = `${catObj?.name || cat} · 共 ${filtered.length} 个`;
  }

  const activeId = mode === 'out' ? state.selectedOut : mode === 'in' ? state.selectedIn : state.selectedTrans;

  if (filtered.length === 0) {
    $('presetGrid').innerHTML = `<div class="empty-grid">没有匹配的预设，试试换个关键词或点击「全部」浏览。</div>`;
    return;
  }

  $('presetGrid').innerHTML = filtered
    .map((p) => {
      const isStar = state.favorites.has(p.id);
      return `
        <div class="preset-card ${p.id === activeId ? 'active' : ''}" data-id="${p.id}" role="button" tabindex="0">
          <div class="pcard-top">
            <span class="pcard-tag">${p.tag || '预设'}</span>
            <button type="button" class="fav-btn ${isStar ? 'starred' : ''}" data-fav="${p.id}" title="收藏">${isStar ? '★' : '☆'}</button>
          </div>
          <div class="pcard-name">${p.name}</div>
          <div class="pcard-desc">${p.desc}</div>
        </div>
      `;
    })
    .join('');

  $('presetGrid').onclick = async (e) => {
    const favBtn = e.target.closest('.fav-btn');
    if (favBtn) {
      e.stopPropagation();
      const fid = favBtn.dataset.fav;
      if (state.favorites.has(fid)) state.favorites.delete(fid);
      else state.favorites.add(fid);
      saveFavorites();
      renderCategoryPills();
      renderPresetGrid();
      return;
    }

    const card = e.target.closest('.preset-card');
    if (!card) return;
    const pid = card.dataset.id;
    if (mode === 'out') state.selectedOut = pid;
    else if (mode === 'in') state.selectedIn = pid;
    else state.selectedTrans = pid;

    renderPresetGrid();
    renderDock();

    if (state.autoPreview) {
      await runRender();
    }
  };
}

function renderDock() {
  const dock = $('dockSelection');
  if (state.mode === 'transition') {
    const tr = getPresetById('transition', state.selectedTrans);
    dock.innerHTML = `<span class="sel-chip">衔接转场：<b>${tr?.name || '未选'}</b></span>`;
  } else {
    const inObj = getPresetById('in', state.selectedIn);
    const outObj = getPresetById('out', state.selectedOut);
    const chips = [];
    if (inObj && inObj.id !== 'in_none') {
      chips.push(`<span class="sel-chip">入场：<b>${inObj.name}</b> <button data-clear="in">✕</button></span>`);
    } else {
      chips.push(`<span class="sel-chip">入场：原样</span>`);
    }
    if (outObj && outObj.id !== 'out_none') {
      chips.push(`<span class="sel-chip">出场：<b>${outObj.name}</b> <button data-clear="out">✕</button></span>`);
    } else {
      chips.push(`<span class="sel-chip">出场：原样</span>`);
    }
    dock.innerHTML = chips.join('');
  }

  dock.onclick = (e) => {
    const btn = e.target.closest('button[data-clear]');
    if (!btn) return;
    if (btn.dataset.clear === 'in') state.selectedIn = 'in_none';
    if (btn.dataset.clear === 'out') state.selectedOut = 'out_none';
    renderPresetGrid();
    renderDock();
  };
}

// ==================== Render & Audition ====================
function applyRenderToMonitor(r, autoPlay = true) {
  state.currentRender = r;
  state.abMode = 'fx';
  $('abSwitch').querySelectorAll('.ab-btn').forEach((b) => {
    b.disabled = b.dataset.ab === 'orig' && r.isTransition;
    b.classList.toggle('active', b.dataset.ab === 'fx');
  });

  $('renderLed').className = 'status-led ready';
  $('monitorTitle').textContent = r.displayTitle;
  $('monitorStats').textContent = `${r.durationSec}s · ${(r.sizeBytes / 1024 / 1024).toFixed(2)} MB · ${r.elapsedMs}ms`;
  $('playPauseBtn').disabled = false;
  $('replayCueBtn').disabled = false;
  $('downloadBtn').classList.remove('disabled');
  $('downloadBtn').href = `/api/renders/${r.id}/download`;
  if (!state.isCloud) $('revealBtn').classList.remove('hidden');

  const streamUrl = `/api/renders/${r.id}/stream`;
  audioEl.src = streamUrl;
  loadWaveformFromUrl(streamUrl);

  audioEl.oncanplay = () => {
    audioEl.oncanplay = null;
    audioEl.currentTime = Math.min(r.focusSec || 0, Math.max(0, (audioEl.duration || 1) - 0.5));
    if (autoPlay) audioEl.play().catch(() => {});
  };

  renderHistory();
}

function renderHistory() {
  if (state.history.length <= 1) {
    $('historyStrip').classList.add('hidden');
    return;
  }
  $('historyStrip').classList.remove('hidden');
  $('historyChips').innerHTML = state.history
    .map(
      (h) => `<button type="button" class="hist-chip ${h.id === state.currentRender?.id ? 'active' : ''}" data-hid="${h.id}">${h.shortLabel}</button>`
    )
    .join('');

  $('historyChips').onclick = (e) => {
    const btn = e.target.closest('.hist-chip');
    if (!btn) return;
    const found = state.history.find((h) => h.id === btn.dataset.hid);
    if (found) applyRenderToMonitor(found, true);
  };
}

async function runRender() {
  if (state.rendering) return;
  const isTrans = state.mode === 'transition';

  if (!isTrans && !state.singleUpload) await loadRandomSingle(false);
  if (isTrans && (!state.uploadA || !state.uploadB)) await loadRandomDual(false);

  state.rendering = true;
  $('renderLed').className = 'status-led busy';
  $('waveLoading').classList.remove('hidden');
  $('renderBtn').disabled = true;

  try {
    let data;
    if (isTrans) {
      const res = await fetch('/api/render/transition', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uploadIdA: state.uploadA.id,
          uploadIdB: state.uploadB.id,
          transitionPreset: state.selectedTrans,
          transitionDuration: $('durSlider').value,
          intensity: $('intSlider').value,
          outputFormat: $('fmtSelect').value,
        }),
      });
      data = await res.json();
      if (!res.ok) throw new Error(data.error || '衔接失败');
    } else {
      const res = await fetch('/api/render/single', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uploadId: state.singleUpload.id,
          startSec: $('startSec').value,
          endSec: $('endSec').value,
          inPreset: state.selectedIn,
          outPreset: state.selectedOut,
          inDuration: $('durSlider').value,
          outDuration: $('durSlider').value,
          intensity: $('intSlider').value,
          focusMode: state.mode,
          outputFormat: $('fmtSelect').value,
        }),
      });
      data = await res.json();
      if (!res.ok) throw new Error(data.error || '渲染失败');
    }

    const r = data.render;
    r.isTransition = isTrans;
    r.displayTitle = isTrans
      ? `${r.transitionName} · ${r.sourceName}`
      : `${r.inName !== '无入场（原样直入）' ? r.inName + ' + ' : ''}${r.outName} · ${r.sourceName}`;
    r.shortLabel = isTrans
      ? r.transitionName
      : (state.mode === 'in' && r.inName !== '无入场（原样直入）' ? r.inName : r.outName);

    state.history = [r, ...state.history.filter((x) => x.id !== r.id)].slice(0, 6);
    applyRenderToMonitor(r, true);
  } catch (err) {
    $('renderLed').className = 'status-led';
    $('monitorTitle').textContent = `渲染失败：${err.message}`;
  } finally {
    state.rendering = false;
    $('waveLoading').classList.add('hidden');
    $('renderBtn').disabled = false;
  }
}

$('renderBtn').addEventListener('click', runRender);
window.addEventListener('resize', drawWaveform);

async function init() {
  const res = await fetch('/api/presets');
  const data = await res.json();
  state.isCloud = Boolean(data.isCloud);
  state.categories = data.categories;
  state.presets = {
    out: data.outPresets,
    in: data.inPresets,
    transition: data.transitionPresets,
  };

  $('countOut').textContent = String(data.counts.out);
  $('countIn').textContent = String(data.counts.in);
  $('countTrans').textContent = String(data.counts.transition);

  if (state.isCloud) {
    $('openOutBtn').classList.add('hidden');
    $('revealBtn').classList.add('hidden');
  }

  renderCategoryPills();
  renderPresetGrid();
  renderDock();
  drawWaveform();

  // Silently preload 1 random real demo song so user can 1-click audition immediately!
  await loadRandomSingle(false);
}

init();
