const FAV_KEY = 'audiolab_favorites_v1';

const state = {
  mode: 'out', // 'out' | 'in' | 'transition'
  category: { out: 'hot', in: 'hot', transition: 'hot' },
  search: '',
  isCloud: false,
  categories: {},
  presets: { out: [], in: [], transition: [] },
  selectedOut: 'out_cinema_hall',
  selectedIn: 'in_none',
  selectedTrans: 'tr_reverb_wash',
  singleUpload: null,
  uploadA: null,
  uploadB: null,
  lastRenderId: null,
  favorites: new Set(JSON.parse(localStorage.getItem(FAV_KEY) || '[]')),
};

const $ = (id) => document.getElementById(id);

function saveFavorites() {
  localStorage.setItem(FAV_KEY, JSON.stringify([...state.favorites]));
}

function getPresetById(kind, id) {
  return (state.presets[kind] || []).find((p) => p.id === id);
}

// Primary Mode Switch
$('primaryTabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.ptab');
  if (!btn) return;
  state.mode = btn.dataset.mode;
  state.search = '';
  $('searchInput').value = '';

  document.querySelectorAll('.ptab').forEach((b) => b.classList.toggle('active', b === btn));
  const isTrans = state.mode === 'transition';
  $('singleSourceCard').classList.toggle('hidden', isTrans);
  $('dualSourceCard').classList.toggle('hidden', !isTrans);

  renderCategoryPills();
  renderPresetGrid();
  renderDock();
});

// Search
$('searchInput').addEventListener('input', (e) => {
  state.search = e.target.value.trim().toLowerCase();
  renderPresetGrid();
});

// Sliders
$('durSlider').addEventListener('input', (e) => {
  $('durVal').textContent = `${e.target.value}s`;
});
$('intSlider').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  $('intVal').textContent = v <= 0.7 ? '轻柔' : v >= 1.2 ? '浓郁' : '标准';
});

$('openOutBtn').addEventListener('click', () => fetch('/api/open-output', { method: 'POST' }));
$('resRevealBtn').addEventListener('click', () => {
  if (state.lastRenderId) fetch(`/api/open-output?id=${state.lastRenderId}`, { method: 'POST' });
});

// Upload helper
async function uploadFile(file) {
  const res = await fetch('/api/upload', {
    method: 'POST',
    headers: {
      'x-filename': encodeURIComponent(file.name),
      'Content-Type': 'application/octet-stream',
    },
    body: file,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '上传失败');
  return data.upload;
}

function wireDrop(zoneId, inputId, onFile) {
  const zone = $(zoneId);
  const input = $(inputId);
  zone.addEventListener('click', () => input.click());
  input.addEventListener('change', async () => {
    if (input.files?.[0]) await onFile(input.files[0]);
    input.value = '';
  });
  ['dragenter', 'dragover'].forEach((ev) =>
    zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add('dragover'); })
  );
  ['dragleave', 'drop'].forEach((ev) =>
    zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.remove('dragover'); })
  );
  zone.addEventListener('drop', async (e) => {
    const f = e.dataTransfer?.files?.[0];
    if (f) await onFile(f);
  });
}

function setSingleUpload(u) {
  state.singleUpload = u;
  $('singleDrop').classList.add('loaded');
  $('singleDropText').textContent = `已载入：${u.name}（${u.durationSec}s）— 可拖入新文件替换`;
  $('singleFileInfo').textContent = `${u.name} · ${u.durationSec}s`;
  $('trimBar').classList.remove('hidden');
  $('startSec').value = '0';
  $('endSec').value = u.durationSec > 14 ? '10' : '';
  $('origAudio').src = `/api/uploads/${u.id}/stream`;
}

wireDrop('singleDrop', 'singleFile', async (file) => {
  $('singleDropText').textContent = '上传分析中...';
  setSingleUpload(await uploadFile(file));
});

$('fullLenBtn').addEventListener('click', () => {
  $('startSec').value = '0';
  $('endSec').value = '';
});

$('loadDemoSingleBtn').addEventListener('click', async () => {
  const btn = $('loadDemoSingleBtn');
  btn.textContent = '正在准备演示曲...';
  const res = await fetch('/api/load-demo?which=A', { method: 'POST' });
  const data = await res.json();
  if (data.upload) setSingleUpload(data.upload);
  btn.textContent = '✨ 一键加载演示曲';
});

wireDrop('dropA', 'fileA', async (file) => {
  $('textA').textContent = '上传中...';
  state.uploadA = await uploadFile(file);
  $('dropA').classList.add('loaded');
  $('textA').textContent = `${state.uploadA.name} (${state.uploadA.durationSec}s)`;
});

wireDrop('dropB', 'fileB', async (file) => {
  $('textB').textContent = '上传中...';
  state.uploadB = await uploadFile(file);
  $('dropB').classList.add('loaded');
  $('textB').textContent = `${state.uploadB.name} (${state.uploadB.durationSec}s)`;
});

$('loadDemoDualBtn').addEventListener('click', async () => {
  const btn = $('loadDemoDualBtn');
  btn.textContent = '正在准备双轨演示曲...';
  const [rA, rB] = await Promise.all([
    fetch('/api/load-demo?which=A', { method: 'POST' }).then((r) => r.json()),
    fetch('/api/load-demo?which=B', { method: 'POST' }).then((r) => r.json()),
  ]);
  if (rA.upload) {
    state.uploadA = rA.upload;
    $('dropA').classList.add('loaded');
    $('textA').textContent = `${rA.upload.name} (${rA.upload.durationSec}s)`;
  }
  if (rB.upload) {
    state.uploadB = rB.upload;
    $('dropB').classList.add('loaded');
    $('textB').textContent = `${rB.upload.name} (${rB.upload.durationSec}s)`;
  }
  btn.textContent = '✨ 一键加载双轨演示曲 A + B';
});

// Render Scene Category Pills
function renderCategoryPills() {
  const mode = state.mode;
  const list = [...(state.categories[mode] || [])];
  // Insert Favorites pill right before 'all'
  const favCount = (state.presets[mode] || []).filter((p) => state.favorites.has(p.id)).length;
  const allIdx = list.findIndex((c) => c.id === 'all');
  const favPill = { id: 'fav', name: `⭐ 收藏 (${favCount})` };
  if (allIdx >= 0) list.splice(allIdx, 0, favPill);
  else list.push(favPill);

  const activeCat = state.category[mode];
  $('categoryPills').innerHTML = list
    .map(
      (c) => `<button type="button" class="cat-pill ${c.id === activeCat ? 'active' : ''}" data-cat="${c.id}">${c.name}</button>`
    )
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

// Render Preset Cards with Smart Filtering
function renderPresetGrid() {
  const mode = state.mode;
  const all = state.presets[mode] || [];
  const cat = state.category[mode];
  const kw = state.search;

  let filtered = all;
  if (kw) {
    filtered = all.filter((p) =>
      `${p.name} ${p.desc} ${p.tag || ''} ${p.keywords || ''}`.toLowerCase().includes(kw)
    );
    $('filterHint').textContent = `搜索 "${kw}"：命中 ${filtered.length} 个预设`;
  } else if (cat === 'hot') {
    filtered = all.filter((p) => p.hot);
    $('filterHint').textContent = `当前显示：🔥 热门精选 Top ${filtered.length}（点击上方场景胶囊或搜索探索全部 ${all.length} 个）`;
  } else if (cat === 'fav') {
    filtered = all.filter((p) => state.favorites.has(p.id));
    $('filterHint').textContent = `我的收藏：共 ${filtered.length} 个常用预设`;
  } else if (cat === 'all') {
    $('filterHint').textContent = `全部预设：共 ${filtered.length} 个`;
  } else {
    filtered = all.filter((p) => p.cat === cat);
    const catObj = (state.categories[mode] || []).find((c) => c.id === cat);
    $('filterHint').textContent = `${catObj?.name || cat}：共 ${filtered.length} 个预设`;
  }

  const activeId =
    mode === 'out' ? state.selectedOut : mode === 'in' ? state.selectedIn : state.selectedTrans;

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
            <button type="button" class="fav-btn ${isStar ? 'starred' : ''}" data-fav="${p.id}" title="收藏/取消收藏">${isStar ? '★' : '☆'}</button>
          </div>
          <div class="pcard-name">${p.name}</div>
          <div class="pcard-desc">${p.desc}</div>
        </div>
      `;
    })
    .join('');

  $('presetGrid').onclick = (e) => {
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
  };
}

// Render Sticky Bottom Dock
function renderDock() {
  const dock = $('dockSelection');
  if (state.mode === 'transition') {
    const tr = getPresetById('transition', state.selectedTrans);
    dock.innerHTML = `<span class="sel-chip">衔接转场：<b>${tr?.name || '未选'}</b></span>`;
    $('renderBtn').textContent = '一键无缝衔接并试听';
  } else {
    const inObj = getPresetById('in', state.selectedIn);
    const outObj = getPresetById('out', state.selectedOut);
    const chips = [];
    if (inObj && inObj.id !== 'in_none') {
      chips.push(`<span class="sel-chip">入场：<b>${inObj.name}</b> <button data-clear="in" title="清除入场">✕</button></span>`);
    } else {
      chips.push(`<span class="sel-chip">入场：原样直入</span>`);
    }
    if (outObj && outObj.id !== 'out_none') {
      chips.push(`<span class="sel-chip">出场：<b>${outObj.name}</b> <button data-clear="out" title="清除出场">✕</button></span>`);
    } else {
      chips.push(`<span class="sel-chip">出场：原样直出</span>`);
    }
    dock.innerHTML = chips.join('');
    $('renderBtn').textContent = '一键生成效果并试听';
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

// Render Button Click
$('renderBtn').addEventListener('click', async () => {
  const btn = $('renderBtn');
  const isTrans = state.mode === 'transition';

  if (!isTrans && !state.singleUpload) {
    // Auto-load demo track so 1-click works even if user didn't upload!
    const demoRes = await fetch('/api/load-demo?which=A', { method: 'POST' }).then((r) => r.json());
    if (demoRes.upload) setSingleUpload(demoRes.upload);
  }
  if (isTrans && (!state.uploadA || !state.uploadB)) {
    const [rA, rB] = await Promise.all([
      fetch('/api/load-demo?which=A', { method: 'POST' }).then((r) => r.json()),
      fetch('/api/load-demo?which=B', { method: 'POST' }).then((r) => r.json()),
    ]);
    if (rA.upload) {
      state.uploadA = rA.upload;
      $('dropA').classList.add('loaded');
      $('textA').textContent = `${rA.upload.name} (${rA.upload.durationSec}s)`;
    }
    if (rB.upload) {
      state.uploadB = rB.upload;
      $('dropB').classList.add('loaded');
      $('textB').textContent = `${rB.upload.name} (${rB.upload.durationSec}s)`;
    }
  }

  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'DSP 实时运算中...';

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
          outputFormat: $('fmtSelect').value,
        }),
      });
      data = await res.json();
      if (!res.ok) throw new Error(data.error || '渲染失败');
    }

    const r = data.render;
    state.lastRenderId = r.id;
    $('resTitle').textContent = isTrans
      ? `衔接完成：${r.transitionName}`
      : `${r.inName !== '无入场（原样直入）' ? r.inName + ' + ' : ''}${r.outName}`;
    $('resMeta').textContent = `总时长 ${r.durationSec}s · ${(r.sizeBytes / 1024 / 1024).toFixed(2)} MB · 运算耗时 ${r.elapsedMs}ms`;
    $('resDownloadBtn').href = `/api/renders/${r.id}/download`;
    $('outAudio').src = `/api/renders/${r.id}/stream`;

    $('origPlayerBox').classList.toggle('hidden', isTrans);
    $('abGrid').classList.toggle('single-col', isTrans);
    $('resultCard').classList.remove('hidden');
    $('resultCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    $('outAudio').play().catch(() => {});
  } catch (err) {
    alert(`处理失败：${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = origText;
  }
});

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
    $('resRevealBtn').classList.add('hidden');
    $('modeBadge').textContent = '在线云端引擎 · 30分钟自动清理';
  }

  renderCategoryPills();
  renderPresetGrid();
  renderDock();
}

init();
