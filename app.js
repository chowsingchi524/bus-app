const KMB_BASE = 'https://data.etabus.gov.hk/v1/transport/kmb';
const CTB_BASE = 'https://rt.data.gov.hk/v2/transport/citybus';
const GMB_BASE = 'https://data.etagmb.gov.hk';
const MTR_ETA_BASE = 'https://rt.data.gov.hk/v1/transport/mtr/getSchedule.php';

const CO_NAMES = {
  KMB: '九巴',
  CTB: '城巴',
  GMB: '專線小巴',
  JOINT: '九巴+城巴'
};

const MTR_LINE_ORDER = ['KTL', 'TML', 'TWL', 'ISL', 'EAL', 'TKL', 'SIL', 'TCL', 'DRL'];

const MTR_LINE_META = {
  KTL: { name: '觀塘綫', color: '#00AB4E' },
  TML: { name: '屯馬綫', color: '#9A3B26' },
  TWL: { name: '荃灣綫', color: '#E2231A' },
  ISL: { name: '港島綫', color: '#007DC5' },
  EAL: { name: '東鐵綫', color: '#53B7E8' },
  TKL: { name: '將軍澳綫', color: '#7D499D' },
  SIL: { name: '南港島綫', color: '#BAC429' },
  TCL: { name: '東涌綫', color: '#F7943E' },
  DRL: { name: '迪士尼綫', color: '#F173AC' },
  AEL: { name: '機場快綫', color: '#00888A' }
};

const MTR_QUICK_STATIONS = ['KAT', 'SUW', 'TKW', 'HOM', 'HUH', 'KOB', 'DIH'];

const AREA_KEYWORDS = {
  kaitak: ['kai tak', '啟德', '啓德', '郵輪碼頭', '德朗', '啟晴', '沐安'],
  tokwawan: ['to kwa wan', '土瓜灣', '馬頭圍', '馬頭角', '宋皇臺', '樂民', '木廠'],
  hunghom: ['hung hom', '紅磡', '黃埔', '紅鸞', '海底隧道', '理工大學', '海逸'],
  kowloonbay: ['kowloon bay', '九龍灣', 'megabox', '啟業', '彩福', '彩盈', '臨華', '宏照', '常悅', '麗晶'],
  telford: ['telford', '德福', '九龍灣站', '九龍灣鐵路站']
};

const REFRESH_SECONDS = 30;

const savedFavs = JSON.parse(localStorage.getItem('hk_bus_favs') || '[]').map((f) => ({
  ...f,
  group: f.group === 'home' ? 'home' : 'out'
}));

const savedHistory = JSON.parse(localStorage.getItem('hk_search_history') || '[]');

const state = {
  favorites: savedFavs,
  searchHistory: Array.isArray(savedHistory) ? savedHistory : [],
  editHistoryMode: false,
  activeGroup: localStorage.getItem('hk_active_group') || 'out',
  editMode: false,
  countdown: REFRESH_SECONDS,
  kmbRoutes: [],
  kmbStops: [],
  kmbStopMap: new Map(),
  ctbRoutes: [],
  ctbStopCache: JSON.parse(localStorage.getItem('hk_ctb_stops') || '{}'),
  gmbStopCache: JSON.parse(localStorage.getItem('hk_gmb_stops') || '{}'),
  gmbRoutes: { KLN: new Set(), NT: new Set(), HKI: new Set() },
  gmbLoaded: false,
  fares: null,
  mtr: null,
  mtrFrom: localStorage.getItem('hk_mtr_from') || 'KAT',
  mtrTo: localStorage.getItem('hk_mtr_to') || 'CEN',
  activeArea: 'kaitak',
  map: null,
  pendingPin: null
};

// --- 工具函數 ---
function esc(str) {
  return String(str || '').replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

function renderBadgesHtml(co) {
  if (co === 'JOINT') {
    return `<div class="badge-group"><span class="badge badge-KMB">九巴</span><span class="badge badge-CTB">城巴</span></div>`;
  }
  return `<span class="badge badge-${co}">${CO_NAMES[co] || co}</span>`;
}

function saveFavs() {
  localStorage.setItem('hk_bus_favs', JSON.stringify(state.favorites));
}

function saveSearchHistory() {
  localStorage.setItem('hk_search_history', JSON.stringify(state.searchHistory));
}

function recordSearchHistory(route) {
  state.searchHistory = [route, ...state.searchHistory.filter((r) => r !== route)].slice(0, 20);
  saveSearchHistory();
  renderSearchHistoryChips();
}

function findFav(id) {
  return state.favorites.find((f) => f.id === id);
}

function removeFav(id) {
  state.favorites = state.favorites.filter((f) => f.id !== id);
  saveFavs();
}

function addFav(favObj, group) {
  const existing = findFav(favObj.id);
  if (existing) {
    existing.group = group;
  } else {
    state.favorites.push({ ...favObj, group });
  }
  saveFavs();
}

function openGroupPicker(favObj, onDone) {
  const existing = findFav(favObj.id);
  if (existing) {
    removeFav(favObj.id);
    if (onDone) onDone();
    return;
  }
  state.pendingPin = { favObj, onDone };
  document.getElementById('pickerStopLabel').textContent =
    `${CO_NAMES[favObj.co] || favObj.co} ${favObj.route} · ${favObj.stopNameTc}`;
  document.getElementById('groupPickerBackdrop').classList.add('open');
}

function calcMinutes(isoStr) {
  if (!isoStr) return null;
  const m = Math.round((new Date(isoStr).getTime() - Date.now()) / 60000);
  return m === 0 ? 0 : m;
}

function formatClock(isoStr) {
  if (!isoStr) return '';
  return new Date(isoStr).toLocaleTimeString('en-GB', {
    hour: '2-digit', minute: '2-digit', hour12: false
  });
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function ensureCtbStops(stopIds) {
  const missing = [...new Set(stopIds)].filter((id) => id && !state.ctbStopCache[id]);
  if (missing.length === 0) return;
  await Promise.allSettled(
    missing.map((id) =>
      fetchJson(`${CTB_BASE}/stop/${id}`).then((r) => {
        if (r.data) state.ctbStopCache[id] = r.data;
      })
    )
  );
  try { localStorage.setItem('hk_ctb_stops', JSON.stringify(state.ctbStopCache)); } catch (_) {}
}

async function ensureGmbStops(stopIds) {
  const missing = [...new Set(stopIds)].filter((id) => id && !state.gmbStopCache[id]);
  if (missing.length === 0) return;
  await Promise.allSettled(
    missing.map((id) =>
      fetchJson(`${GMB_BASE}/stop/${id}`).then((r) => {
        const wgs = r.data?.coordinates?.wgs84;
        if (wgs) state.gmbStopCache[id] = { lat: wgs.latitude, long: wgs.longitude };
      })
    )
  );
  try { localStorage.setItem('hk_gmb_stops', JSON.stringify(state.gmbStopCache)); } catch (_) {}
}

// --- 巴士車費配對查詢 (from fares.json) ---
function textMatchScore(a, b) {
  if (!a || !b) return 0;
  const clean = (s) => s.replace(/[\s()（）\-－,，.。/]/g, '').replace(/[邨村站總循環線]/g, '');
  const sa = clean(a), sb = clean(b);
  if (!sa || !sb) return 0;
  if (sa === sb) return 100;
  if (sa.includes(sb) || sb.includes(sa)) return 60;
  let shared = 0;
  for (const ch of new Set(sa)) {
    if (sb.includes(ch)) shared += 1;
  }
  return shared;
}

function getStopCoordsForFare(item) {
  if (item.co === 'GMB') {
    const gc = state.gmbStopCache[item.stopId];
    return gc ? [parseFloat(gc.lat), parseFloat(gc.long)] : null;
  }
  if (item.kmbStopId || item.co === 'KMB') {
    const ks = state.kmbStopMap.get(item.kmbStopId || item.stopId);
    if (ks) return [ks.a, ks.o];
  }
  if (item.ctbStopId || item.co === 'CTB') {
    const cs = state.ctbStopCache[item.ctbStopId || item.stopId];
    if (cs) return [parseFloat(cs.lat), parseFloat(cs.long)];
  }
  return null;
}

function lookupFare(item) {
  if (!state.fares) return null;

  let candidates = [];
  if (item.co === 'GMB') {
    const regions = item.region ? [item.region] : ['KLN', 'NT', 'HKI'];
    for (const reg of regions) {
      const list = state.fares.gmb?.[`${reg}:${item.route}`];
      if (list) candidates = candidates.concat(list);
    }
  } else {
    candidates = state.fares.bus?.[item.route] || [];
    if (item.co === 'KMB') {
      const filtered = candidates.filter((c) => (c.co || '').includes('KMB') || (c.co || '').includes('LWB'));
      if (filtered.length > 0) candidates = filtered;
    } else if (item.co === 'CTB') {
      const filtered = candidates.filter((c) => (c.co || '').includes('CTB'));
      if (filtered.length > 0) candidates = filtered;
    }
  }

  if (candidates.length === 0) return null;

  const coords = getStopCoordsForFare(item);
  let bestFare = null;
  let bestOverall = -Infinity;

  candidates.forEach((c) => {
    const dirScore = textMatchScore(item.destTc, c.dest);
    let matchedStop = null;
    let bestStopDist = 350;

    if (coords) {
      c.stops.forEach((st) => {
        const d = haversineMeters(coords[0], coords[1], st[0], st[1]);
        if (d < bestStopDist) {
          bestStopDist = d;
          matchedStop = st;
        }
      });
    } else if (item.co === 'GMB' && item.stopNameTc) {
      let bestNameScore = 1;
      c.stops.forEach((st) => {
        const ns = textMatchScore(item.stopNameTc, st[3] || '');
        if (ns > bestNameScore) {
          bestNameScore = ns;
          matchedStop = st;
          bestStopDist = 50;
        }
      });
    }

    if (matchedStop && matchedStop[2] !== null) {
      const score = dirScore * 10 - bestStopDist;
      if (score > bestOverall) {
        bestOverall = score;
        bestFare = matchedStop[2];
      }
    }
  });

  return bestFare;
}

function formatFare(fare) {
  if (fare === null || fare === undefined || Number.isNaN(fare)) return '';
  return `$${Number(fare).toFixed(1).replace(/\.0$/, '')}`;
}

// --- 初始化路線、車站、車費及 MTR 資料 ---
async function initData() {
  try {
    const cachedStops = JSON.parse(localStorage.getItem('hk_kmb_stops_v1') || 'null');
    const weekMs = 7 * 24 * 60 * 60 * 1000;

    const tasks = [
      fetchJson('./fares.json').then((f) => { state.fares = f; }).catch(() => {}),
      fetchJson('./mtr.json').then((m) => {
        state.mtr = m;
        initMtrUI();
      }).catch(() => {
        document.getElementById('mtrResult').innerHTML =
          `<div class="warn-note">未找到 <code>mtr.json</code>。請先用 <code>mtr-converter.html</code> 生成並上載至 GitHub。</div>`;
      }),
      fetchJson(`${KMB_BASE}/route/`).then((r) => { state.kmbRoutes = r.data || []; }),
      fetchJson(`${CTB_BASE}/route/ctb`).then((r) => { state.ctbRoutes = r.data || []; }),
      Promise.all([
        fetchJson(`${GMB_BASE}/route/KLN`).then((r) => { state.gmbRoutes.KLN = new Set(r.data?.routes || []); }),
        fetchJson(`${GMB_BASE}/route/NT`).then((r) => { state.gmbRoutes.NT = new Set(r.data?.routes || []); }),
        fetchJson(`${GMB_BASE}/route/HKI`).then((r) => { state.gmbRoutes.HKI = new Set(r.data?.routes || []); })
      ]).then(() => { state.gmbLoaded = true; })
    ];

    if (cachedStops && Date.now() - cachedStops.ts < weekMs) {
      state.kmbStops = cachedStops.stops;
    } else {
      tasks.push(
        fetchJson(`${KMB_BASE}/stop`).then((r) => {
          state.kmbStops = (r.data || []).map((s) => ({
            s: s.stop, e: s.name_en, t: s.name_tc, a: parseFloat(s.lat), o: parseFloat(s.long)
          }));
          try {
            localStorage.setItem('hk_kmb_stops_v1', JSON.stringify({ ts: Date.now(), stops: state.kmbStops }));
          } catch (_) {}
        })
      );
    }

    await Promise.allSettled(tasks);
    state.kmbStopMap = new Map(state.kmbStops.map((s) => [s.s, s]));

    await Promise.allSettled([
      ensureCtbStops(state.favorites.map((f) => f.ctbStopId || (f.co === 'CTB' ? f.stopId : null))),
      ensureGmbStops(state.favorites.filter((f) => f.co === 'GMB').map((f) => f.stopId))
    ]);

    if (document.getElementById('tab-home').classList.contains('active') && !state.editMode) {
      renderFavorites();
    }
    if (document.getElementById('tab-area').classList.contains('active')) {
      renderAreaStops();
    }
  } catch (_) {}
}

// --- 整理並按時間排序 ETA ---
function extractTimedEtas(rawList, bound, opTag = '') {
  return (rawList || [])
    .filter((x) => (!bound || x.dir === bound) && x.eta)
    .map((x) => ({
      ts: new Date(x.eta).getTime(),
      min: calcMinutes(x.eta),
      clock: formatClock(x.eta),
      rmk: x.rmk_tc || '',
      op: opTag
    }))
    .filter((x) => !Number.isNaN(x.ts) && x.min >= -1);
}

function processBusEtas(rawList, bound) {
  const timed = extractTimedEtas(rawList, bound)
    .sort((a, b) => a.ts - b.ts)
    .slice(0, 3);

  if (timed.length > 0) return timed;

  const remarkOnly = (rawList || []).find((x) => (!bound || x.dir === bound) && x.rmk_tc);
  if (remarkOnly) {
    return [{ min: null, clock: '', rmk: remarkOnly.rmk_tc }];
  }
  return [];
}

// --- 獲取到站預報 ETA ---
async function fetchFavEta(fav) {
  if (fav.co === 'JOINT') {
    const reqs = [];
    if (fav.kmbStopId) {
      reqs.push(
        fetchJson(`${KMB_BASE}/eta/${fav.kmbStopId}/${fav.route}/${fav.serviceType || '1'}`)
          .then((r) => ({ op: 'KMB', bound: fav.kmbBound, data: r.data || [] }))
      );
    }
    if (fav.ctbStopId) {
      reqs.push(
        fetchJson(`${CTB_BASE}/eta/ctb/${fav.ctbStopId}/${fav.route}`)
          .then((r) => ({ op: 'CTB', bound: fav.ctbBound, data: r.data || [] }))
      );
    }

    const settled = await Promise.allSettled(reqs);
    let combinedTimed = [];
    let fallbackRemarks = [];

    settled.forEach((res) => {
      if (res.status !== 'fulfilled') return;
      const { op, bound, data } = res.value;
      const timed = extractTimedEtas(data, bound, op);
      combinedTimed = combinedTimed.concat(timed);
      const rmk = data.find((x) => (!bound || x.dir === bound) && x.rmk_tc);
      if (rmk) fallbackRemarks.push({ min: null, clock: '', rmk: rmk.rmk_tc, op });
    });

    if (combinedTimed.length > 0) {
      return combinedTimed.sort((a, b) => a.ts - b.ts).slice(0, 3);
    }
    return fallbackRemarks.slice(0, 1);
  }

  if (fav.co === 'KMB') {
    const res = await fetchJson(`${KMB_BASE}/eta/${fav.stopId}/${fav.route}/${fav.serviceType || '1'}`);
    return processBusEtas(res.data, fav.bound);
  }
  if (fav.co === 'CTB') {
    const res = await fetchJson(`${CTB_BASE}/eta/ctb/${fav.stopId}/${fav.route}`);
    return processBusEtas(res.data, fav.bound);
  }
  if (fav.co === 'GMB') {
    const res = await fetchJson(`${GMB_BASE}/eta/route-stop/${fav.routeId}/${fav.routeSeq}/${fav.stopSeq}`);
    if (!res.data || res.data.enabled === false) {
      return [{ min: null, clock: '', rmk: res.data?.description_tc || '未有實時班次' }];
    }
    return (res.data.eta || [])
      .filter((x) => x.diff >= -1)
      .sort((a, b) => a.diff - b.diff)
      .slice(0, 3)
      .map((x) => ({
        min: x.diff,
        clock: formatClock(x.timestamp),
        rmk: x.remarks_tc || ''
      }));
  }
  return [];
}

function renderEtaPills(etas) {
  if (!etas || etas.length === 0) {
    return `<div class="eta-row"><span class="dest-text">暫無班次資料</span></div>`;
  }
  return `<div class="eta-row">${etas.map((e) => {
    const opBadge = e.op === 'KMB'
      ? `<span class="op-tag op-KMB">九</span>`
      : (e.op === 'CTB' ? `<span class="op-tag op-CTB">城</span>` : '');

    if (e.min === null || Number.isNaN(e.min)) {
      return `<div class="eta-pill">${opBadge}<span class="eta-rmk">${esc(e.rmk || '未有資料')}</span></div>`;
    }
    const isDue = e.min <= 1;
    const minHtml = isDue
      ? '即將到站'
      : `${e.min}<span class="eta-unit">min</span>`;
    return `
      <div class="eta-pill">
        ${opBadge}
        <span class="eta-min ${isDue ? 'due' : ''}">${minHtml}</span>
        <span class="eta-time">${esc(e.clock)}</span>
        ${e.rmk ? `<span class="eta-rmk">${esc(e.rmk)}</span>` : ''}
      </div>`;
  }).join('')}</div>`;
}

// --- 渲染「我的車站」---
async function renderFavorites() {
  const container = document.getElementById('favoritesList');
  const groupItems = state.favorites.filter((f) => f.group === state.activeGroup);
  const groupLabel = state.activeGroup === 'out' ? '出街' : '屋企';

  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.group === state.activeGroup);
  });

  if (groupItems.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div style="font-size:2rem;margin-bottom:8px;">${state.activeGroup === 'out' ? '🚶' : '🏠'}</div>
        <strong>「${groupLabel}」暫時未有收藏車站</strong><br/>
        去「<b>搜尋路線</b>」或「<b>分區車站</b>」揀選巴士或小巴站，<br/>再撳 <b>☆ 收藏</b> 加入到「${groupLabel}」即可！
      </div>`;
    return;
  }

  container.innerHTML = groupItems.map((fav, idx) => {
    const fareStr = formatFare(lookupFare(fav));
    return `
    <div class="card" id="fav-${esc(fav.id)}">
      <div class="card-header">
        <div class="route-num">
          ${renderBadgesHtml(fav.co)}
          <div style="margin-top:4px;">${esc(fav.route)}</div>
        </div>
        <div class="route-meta">
          <div class="stop-title">${esc(fav.stopNameTc || fav.stopNameEn)}</div>
          <div class="dest-text">往 ${esc(fav.destTc || fav.destEn)}</div>
        </div>
        ${fareStr ? `<span class="fare-pill">${fareStr}</span>` : ''}
      </div>
      ${state.editMode ? `
        <div class="edit-controls">
          <button class="edit-btn" data-move-up="${esc(fav.id)}" ${idx === 0 ? 'disabled' : ''}>↑ 上移</button>
          <button class="edit-btn" data-move-down="${esc(fav.id)}" ${idx === groupItems.length - 1 ? 'disabled' : ''}>↓ 下移</button>
          <button class="edit-btn" data-switch-group="${esc(fav.id)}">
            移至${state.activeGroup === 'out' ? '屋企' : '出街'}
          </button>
          <button class="edit-btn danger" data-del-fav="${esc(fav.id)}">✕ 刪除</button>
        </div>
      ` : `
        <div class="eta-holder"><div class="eta-row"><span class="dest-text">載入到站時間…</span></div></div>
      `}
    </div>`;
  }).join('');

  if (state.editMode) {
    bindEditControls();
    return;
  }

  document.getElementById('lastUpdated').textContent = '更新中…';
  await Promise.allSettled(groupItems.map(async (fav) => {
    const card = document.getElementById(`fav-${fav.id}`);
    if (!card) return;
    const holder = card.querySelector('.eta-holder');
    try {
      const etas = await fetchFavEta(fav);
      holder.innerHTML = renderEtaPills(etas);
    } catch {
      holder.innerHTML = `<div class="eta-row"><span class="dest-text">未能取得實時資料</span></div>`;
    }
  }));

  const nowStr = new Date().toLocaleTimeString('en-GB', {
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  });
  document.getElementById('lastUpdated').textContent = `更新 ${nowStr}`;
  state.countdown = REFRESH_SECONDS;
  updateCountdownUI();
}

function bindEditControls() {
  const moveWithinGroup = (id, delta) => {
    const groupIndices = [];
    state.favorites.forEach((item, i) => {
      if (item.group === state.activeGroup) groupIndices.push(i);
    });
    const posInGroup = groupIndices.findIndex((idx) => state.favorites[idx].id === id);
    const targetPos = posInGroup + delta;
    if (posInGroup < 0 || targetPos < 0 || targetPos >= groupIndices.length) return;

    const idxA = groupIndices[posInGroup];
    const idxB = groupIndices[targetPos];
    [state.favorites[idxA], state.favorites[idxB]] = [state.favorites[idxB], state.favorites[idxA]];
    saveFavs();
    renderFavorites();
  };

  document.querySelectorAll('[data-move-up]').forEach((btn) => {
    btn.addEventListener('click', () => moveWithinGroup(btn.dataset.moveUp, -1));
  });
  document.querySelectorAll('[data-move-down]').forEach((btn) => {
    btn.addEventListener('click', () => moveWithinGroup(btn.dataset.moveDown, 1));
  });
  document.querySelectorAll('[data-switch-group]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = findFav(btn.dataset.switchGroup);
      if (item) {
        item.group = item.group === 'out' ? 'home' : 'out';
        saveFavs();
        renderFavorites();
      }
    });
  });
  document.querySelectorAll('[data-del-fav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      removeFav(btn.dataset.delFav);
      renderFavorites();
    });
  });
}

function updateCountdownUI() {
  const el = document.getElementById('countdownText');
  if (!el) return;
  el.textContent = state.editMode ? '編輯排序模式' : `${state.countdown} 秒後自動更新`;
}

// --- 搜尋路線記錄 Chips ---
function renderSearchHistoryChips() {
  const container = document.getElementById('searchHistoryChips');
  const actionsEl = document.getElementById('historyActions');
  const clearBtn = document.getElementById('clearHistoryBtn');
  const editBtn = document.getElementById('editHistoryBtn');

  if (state.searchHistory.length === 0) {
    state.editHistoryMode = false;
    actionsEl.style.display = 'none';
    container.innerHTML = `<span class="dest-text">暫無搜尋記錄</span>`;
    return;
  }

  actionsEl.style.display = 'flex';
  clearBtn.style.display = state.editHistoryMode ? 'inline-block' : 'none';
  editBtn.classList.toggle('editing', state.editHistoryMode);
  editBtn.textContent = state.editHistoryMode ? '✓ 完成' : '✎ 編輯';

  container.innerHTML = state.searchHistory.map((r) => `
    <button class="chip ${state.editHistoryMode ? 'removable' : ''}" data-hroute="${esc(r)}">
      ${esc(r)} ${state.editHistoryMode ? '<span class="chip-del">✕</span>' : ''}
    </button>
  `).join('');

  container.querySelectorAll('[data-hroute]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const route = btn.dataset.hroute;
      if (state.editHistoryMode) {
        state.searchHistory = state.searchHistory.filter((r) => r !== route);
        saveSearchHistory();
        renderSearchHistoryChips();
      } else {
        document.getElementById('routeInput').value = route;
        searchRoute(route);
      }
    });
  });
}

// --- 聯營路線配對 (九巴 + 城巴) ---
async function tryPairJointRoutes(kmbItems, ctbItems) {
  if (kmbItems.length === 0 || ctbItems.length === 0 || state.kmbStopMap.size === 0) {
    return null;
  }

  await Promise.allSettled([
    ...kmbItems.map(async (k) => {
      const dirStr = k.bound === 'O' ? 'outbound' : 'inbound';
      const res = await fetchJson(`${KMB_BASE}/route-stop/${k.route}/${dirStr}/${k.serviceType}`);
      k.rawStops = res.data || [];
    }),
    ensureCtbStops(ctbItems.flatMap((c) => {
      const s = c.rawStops || [];
      if (s.length === 0) return [];
      return [s[0].stop, s[Math.floor(s.length / 2)].stop, s[s.length - 1].stop];
    }))
  ]);

  const stopDist = (kStopId, cStopId) => {
    const ks = state.kmbStopMap.get(kStopId);
    const cs = state.ctbStopCache[cStopId];
    if (!ks || !cs) return Infinity;
    return haversineMeters(ks.a, ks.o, parseFloat(cs.lat), parseFloat(cs.long));
  };

  const merged = [];
  const usedCtb = new Set();

  kmbItems.forEach((k) => {
    const ks = k.rawStops || [];
    if (k.serviceType !== '1' || ks.length === 0) {
      merged.push(k);
      return;
    }

    let bestCtb = null;
    let bestScore = Infinity;

    ctbItems.forEach((c, cIdx) => {
      if (usedCtb.has(cIdx)) return;
      const cs = c.rawStops || [];
      if (cs.length === 0) return;

      const dStart = stopDist(ks[0].stop, cs[0].stop);
      const dMid = stopDist(ks[Math.floor(ks.length / 2)].stop, cs[Math.floor(cs.length / 2)].stop);
      const dEnd = stopDist(ks[ks.length - 1].stop, cs[cs.length - 1].stop);

      if (dStart < 1200 && dMid < 1200 && dEnd < 1200) {
        const score = dStart + dMid + dEnd;
        if (score < bestScore) {
          bestScore = score;
          bestCtb = { c, cIdx };
        }
      }
    });

    if (bestCtb) {
      usedCtb.add(bestCtb.cIdx);
      merged.push({
        co: 'JOINT',
        route: k.route,
        kmbBound: k.bound,
        serviceType: k.serviceType,
        ctbBound: bestCtb.c.bound,
        kmbStops: ks,
        ctbStops: bestCtb.c.rawStops,
        origTc: k.origTc,
        destTc: k.destTc,
        extra: '九巴 + 城巴聯營（合併實時到站時間）'
      });
    } else {
      merged.push(k);
    }
  });

  ctbItems.forEach((c, cIdx) => {
    if (!usedCtb.has(cIdx)) merged.push(c);
  });

  return merged;
}

// --- 搜尋路線 ---
async function searchRoute(rawQuery) {
  const q = rawQuery.trim().toUpperCase();
  const out = document.getElementById('searchResults');
  if (!q) return;
  out.innerHTML = `<div class="empty-state">正在搜尋「${esc(q)}」…</div>`;

  const kmbItems = [];
  const ctbItems = [];
  const gmbItems = [];

  state.kmbRoutes
    .filter((r) => r.route === q)
    .forEach((r) => {
      kmbItems.push({
        co: 'KMB',
        route: r.route,
        bound: r.bound,
        serviceType: r.service_type,
        origTc: r.orig_tc || r.orig_en,
        destTc: r.dest_tc || r.dest_en,
        extra: r.service_type !== '1' ? `特別班次 #${r.service_type}` : ''
      });
    });

  const ctbMatch = state.ctbRoutes.find((r) => r.route === q);
  if (ctbMatch) {
    const [outStops, inStops] = await Promise.allSettled([
      fetchJson(`${CTB_BASE}/route-stop/ctb/${q}/outbound`),
      fetchJson(`${CTB_BASE}/route-stop/ctb/${q}/inbound`)
    ]);
    if (outStops.status === 'fulfilled' && (outStops.value.data || []).length > 0) {
      ctbItems.push({
        co: 'CTB', route: q, bound: 'O', direction: 'outbound',
        origTc: ctbMatch.orig_tc || ctbMatch.orig_en,
        destTc: ctbMatch.dest_tc || ctbMatch.dest_en,
        rawStops: outStops.value.data
      });
    }
    if (inStops.status === 'fulfilled' && (inStops.value.data || []).length > 0) {
      ctbItems.push({
        co: 'CTB', route: q, bound: 'I', direction: 'inbound',
        origTc: ctbMatch.dest_tc || ctbMatch.dest_en,
        destTc: ctbMatch.orig_tc || ctbMatch.orig_en,
        rawStops: inStops.value.data
      });
    }
  }

  let busResults = [...kmbItems, ...ctbItems];
  if (kmbItems.length > 0 && ctbItems.length > 0) {
    const paired = await tryPairJointRoutes(kmbItems, ctbItems);
    if (paired) busResults = paired;
  }

  const regionLabel = { KLN: '九龍', NT: '新界', HKI: '港島' };
  const gmbRegions = state.gmbLoaded
    ? ['KLN', 'NT', 'HKI'].filter((reg) => state.gmbRoutes[reg].has(q))
    : ['KLN', 'NT', 'HKI'];

  let gmbNetworkBlocked = false;
  await Promise.allSettled(
    gmbRegions.map(async (reg) => {
      try {
        const res = await fetchJson(`${GMB_BASE}/route/${reg}/${q}`);
        (res.data || []).forEach((variant) => {
          (variant.directions || []).forEach((dir) => {
            gmbItems.push({
              co: 'GMB',
              region: reg,
              route: q,
              routeId: variant.route_id,
              routeSeq: dir.route_seq,
              origTc: dir.orig_tc || dir.orig_en,
              destTc: dir.dest_tc || dir.dest_en,
              extra: `${regionLabel[reg]} ${variant.description_tc || ''}`.trim()
            });
          });
        });
      } catch (err) {
        if (err instanceof TypeError) gmbNetworkBlocked = true;
      }
    })
  );

  const results = [...busResults, ...gmbItems];

  let html = '';
  if (results.length === 0) {
    html = `<div class="empty-state">找不到路線「${esc(q)}」。<br/>請確認路線號碼（例如 <b>5A</b>、<b>22M</b>、<b>107</b>、<b>88</b>），或該路線暫未納入政府實時開放數據。</div>`;
  } else {
    recordSearchHistory(q);
    html = results.map((item, idx) => `
      <div class="card" style="cursor:pointer;" data-route-idx="${idx}">
        <div class="card-header">
          <div class="route-num">
            ${renderBadgesHtml(item.co)}
            <div style="margin-top:4px;">${esc(item.route)}</div>
          </div>
          <div class="route-meta">
            <div class="stop-title">${esc(item.origTc)} → ${esc(item.destTc)}</div>
            ${item.extra ? `<div class="eta-rmk" style="margin-top:4px;">${esc(item.extra)}</div>` : ''}
          </div>
          <span style="color:var(--muted);font-size:1.3rem;">›</span>
        </div>
      </div>
    `).join('');
  }

  if (gmbNetworkBlocked) {
    html += `<div class="warn-note">⚠️ 專線小巴資料暫時未能連線。若你正於電腦直接雙擊打開本機檔案（<code>file://</code>），部分瀏覽器會限制小巴伺服器連線；上載至 GitHub Pages 後即可正常使用。</div>`;
  }

  out.innerHTML = html;
  out.querySelectorAll('[data-route-idx]').forEach((el) => {
    el.addEventListener('click', () => openRouteStopsModal(results[Number(el.dataset.routeIdx)]));
  });
}

// --- 路線車站彈窗 ---
async function openRouteStopsModal(routeObj) {
  const backdrop = document.getElementById('modalBackdrop');
  const title = document.getElementById('modalTitle');
  const body = document.getElementById('modalBody');

  title.innerHTML = `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">${renderBadgesHtml(routeObj.co)} <span>${esc(routeObj.route)} 往 ${esc(routeObj.destTc)}</span></div>`;
  body.innerHTML = `<div class="empty-state">正在載入沿途車站…</div>`;
  backdrop.classList.add('open');

  try {
    let stops = [];

    if (routeObj.co === 'JOINT') {
      const kStops = routeObj.kmbStops || [];
      const cStops = routeObj.ctbStops || [];
      await ensureCtbStops(cStops.map((s) => s.stop));

      const matchedCtbIndices = new Set();
      stops = kStops.map((ks, kIdx) => {
        const kInfo = state.kmbStopMap.get(ks.stop) || {};
        let bestCIdx = -1;
        let bestDist = 250;

        if (kInfo.a && kInfo.o) {
          cStops.forEach((cs, cIdx) => {
            if (matchedCtbIndices.has(cIdx)) return;
            const cInfo = state.ctbStopCache[cs.stop];
            if (!cInfo) return;
            const d = haversineMeters(kInfo.a, kInfo.o, parseFloat(cInfo.lat), parseFloat(cInfo.long));
            if (d < bestDist) {
              bestDist = d;
              bestCIdx = cIdx;
            }
          });
        }

        let ctbStopId = null;
        if (bestCIdx >= 0) {
          matchedCtbIndices.add(bestCIdx);
          ctbStopId = cStops[bestCIdx].stop;
        }

        return {
          seq: ks.seq || (kIdx + 1),
          kmbStopId: ks.stop,
          ctbStopId,
          nameTc: kInfo.t || kInfo.e || ks.stop
        };
      });

      cStops.forEach((cs, cIdx) => {
        if (matchedCtbIndices.has(cIdx)) return;
        const cInfo = state.ctbStopCache[cs.stop] || {};
        stops.push({
          seq: stops.length + 1,
          kmbStopId: null,
          ctbStopId: cs.stop,
          nameTc: `${cInfo.name_tc || cInfo.name_en || cs.stop} (城巴站)`
        });
      });
    } else if (routeObj.co === 'KMB') {
      let raw = routeObj.rawStops;
      if (!raw) {
        const dirStr = routeObj.bound === 'O' ? 'outbound' : 'inbound';
        const res = await fetchJson(`${KMB_BASE}/route-stop/${routeObj.route}/${dirStr}/${routeObj.serviceType}`);
        raw = res.data || [];
      }
      stops = raw.map((rs) => {
        const info = state.kmbStopMap.get(rs.stop) || {};
        return { seq: rs.seq, stopId: rs.stop, nameTc: info.t || info.e || rs.stop };
      });
    } else if (routeObj.co === 'CTB') {
      const raw = routeObj.rawStops || [];
      await ensureCtbStops(raw.map((s) => s.stop));
      stops = raw.map((rs) => {
        const info = state.ctbStopCache[rs.stop] || {};
        return { seq: rs.seq, stopId: rs.stop, nameTc: info.name_tc || info.name_en || rs.stop };
      });
    } else if (routeObj.co === 'GMB') {
      const res = await fetchJson(`${GMB_BASE}/route-stop/${routeObj.routeId}/${routeObj.routeSeq}`);
      stops = (res.data?.route_stops || []).map((rs) => ({
        seq: rs.stop_seq,
        stopId: String(rs.stop_id),
        stopSeq: rs.stop_seq,
        nameTc: rs.name_tc || rs.name_en
      }));
    }

    const pinButtonLabel = (fav) => {
      if (!fav) return '☆ 收藏';
      return fav.group === 'home' ? '★ 屋企' : '★ 出街';
    };

    const buildFavId = (st) => {
      if (routeObj.co === 'JOINT') {
        return `JOINT-${routeObj.route}-${routeObj.kmbBound}-${routeObj.ctbBound}-${st.kmbStopId || ''}-${st.ctbStopId || ''}`;
      }
      if (routeObj.co === 'GMB') {
        return `GMB-${routeObj.routeId}-${routeObj.routeSeq}-${st.stopSeq}`;
      }
      return `${routeObj.co}-${routeObj.route}-${routeObj.bound}-${routeObj.serviceType || '1'}-${st.stopId}`;
    };

    const buildFavObj = (st) => routeObj.co === 'JOINT'
      ? {
          id: buildFavId(st),
          co: 'JOINT',
          route: routeObj.route,
          kmbBound: routeObj.kmbBound,
          serviceType: routeObj.serviceType || '1',
          kmbStopId: st.kmbStopId,
          ctbBound: routeObj.ctbBound,
          ctbStopId: st.ctbStopId,
          stopNameTc: st.nameTc,
          destTc: routeObj.destTc
        }
      : {
          id: buildFavId(st),
          co: routeObj.co,
          region: routeObj.region || '',
          route: routeObj.route,
          bound: routeObj.bound || '',
          serviceType: routeObj.serviceType || '1',
          routeId: routeObj.routeId || '',
          routeSeq: routeObj.routeSeq || '',
          stopSeq: st.stopSeq || '',
          stopId: st.stopId,
          stopNameTc: st.nameTc,
          destTc: routeObj.destTc
        };

    body.innerHTML = stops.map((st, idx) => {
      const favObj = buildFavObj(st);
      const existing = findFav(favObj.id);
      const fareStr = formatFare(lookupFare(favObj));
      return `
        <div class="stop-item" data-stop-idx="${idx}">
          <div class="stop-item-top">
            <div class="stop-title" style="margin:0;flex:1;">${st.seq}. ${esc(st.nameTc)}</div>
            ${fareStr ? `<span class="fare-pill">${fareStr}</span>` : ''}
            <button class="pin-btn ${existing ? 'pinned' : ''}" data-pin-idx="${idx}">
              ${pinButtonLabel(existing)}
            </button>
          </div>
          <div class="stop-eta-box" id="modal-eta-${idx}"></div>
        </div>
      `;
    }).join('');

    body.querySelectorAll('[data-stop-idx]').forEach((row) => {
      const idx = Number(row.dataset.stopIdx);
      const favObj = buildFavObj(stops[idx]);

      const pinBtn = row.querySelector('[data-pin-idx]');
      pinBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (favObj.co === 'GMB') ensureGmbStops([favObj.stopId]);
        openGroupPicker(favObj, () => {
          const updated = findFav(favObj.id);
          pinBtn.classList.toggle('pinned', !!updated);
          pinBtn.textContent = pinButtonLabel(updated);
          renderFavorites();
        });
      });

      row.addEventListener('click', async () => {
        const box = document.getElementById(`modal-eta-${idx}`);
        box.innerHTML = `<div class="eta-row"><span class="dest-text">載入到站時間…</span></div>`;
        try {
          const etas = await fetchFavEta(favObj);
          box.innerHTML = renderEtaPills(etas);
        } catch {
          box.innerHTML = `<div class="eta-row"><span class="dest-text">未能取得實時資料</span></div>`;
        }
      });
    });
  } catch {
    body.innerHTML = `<div class="empty-state">無法載入車站資料。</div>`;
  }
}

// --- 分區 / 附近車站 ---
function renderAreaStops() {
  const list = document.getElementById('areaStopsList');
  if (state.kmbStops.length === 0) {
    list.innerHTML = `<div class="empty-state">正在同步香港車站資料庫…</div>`;
    return;
  }

  if (state.activeArea === 'nearby') {
    list.innerHTML = `<div class="empty-state">正在取得 GPS 定位…</div>`;
    if (!navigator.geolocation) {
      list.innerHTML = `<div class="empty-state">此裝置不支援定位功能。</div>`;
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        const nearest = state.kmbStops
          .map((s) => ({ ...s, dist: haversineMeters(latitude, longitude, s.a, s.o) }))
          .sort((a, b) => a.dist - b.dist)
          .slice(0, 20);
        displayStopList(nearest, list);
      },
      () => {
        list.innerHTML = `<div class="empty-state">未能取得定位權限，請點擊上方分區標籤瀏覽車站！</div>`;
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
    return;
  }

  const keywords = AREA_KEYWORDS[state.activeArea] || [];
  const matches = state.kmbStops
    .filter((s) => {
      const en = (s.e || '').toLowerCase();
      const tc = s.t || '';
      return keywords.some((kw) => en.includes(kw) || tc.includes(kw));
    })
    .slice(0, 45);

  displayStopList(matches, list);
}

function displayStopList(stops, container) {
  if (stops.length === 0) {
    container.innerHTML = `<div class="empty-state">找不到相關車站。</div>`;
    return;
  }
  container.innerHTML = stops.map((s, idx) => `
    <div class="card" data-area-stop="${idx}" style="cursor:pointer;">
      <div class="card-header">
        <div class="route-meta">
          <div class="stop-title">${esc(s.t || s.e)}</div>
        </div>
        ${s.dist !== undefined ? `<span class="sub-pill">${s.dist} 米</span>` : '<span style="color:var(--muted);font-size:0.85rem;">查看班次 ›</span>'}
      </div>
      <div id="area-stop-etas-${idx}"></div>
    </div>
  `).join('');

  container.querySelectorAll('[data-area-stop]').forEach((el) => {
    el.addEventListener('click', async () => {
      const idx = Number(el.dataset.areaStop);
      const stop = stops[idx];
      const box = document.getElementById(`area-stop-etas-${idx}`);
      if (box.dataset.loaded === '1') {
        box.innerHTML = '';
        box.dataset.loaded = '0';
        return;
      }
      box.innerHTML = `<div class="eta-row"><span class="dest-text">載入該站所有巴士班次…</span></div>`;
      try {
        const res = await fetchJson(`${KMB_BASE}/stop-eta/${stop.s}`);
        const rawByRoute = new Map();
        (res.data || []).forEach((item) => {
          const key = `${item.route}-${item.dir}-${item.service_type}`;
          if (!rawByRoute.has(key)) {
            rawByRoute.set(key, {
              route: item.route,
              dir: item.dir,
              serviceType: item.service_type,
              destTc: item.dest_tc || item.dest_en,
              items: []
            });
          }
          rawByRoute.get(key).items.push(item);
        });

        if (rawByRoute.size === 0) {
          box.innerHTML = `<div class="eta-row"><span class="dest-text">此站現時未有班次。</span></div>`;
        } else {
          const pinLabel = (fav) => !fav ? '☆' : (fav.group === 'home' ? '★ 屋企' : '★ 出街');
          box.innerHTML = Array.from(rawByRoute.values()).map((g) => {
            const sortedEtas = processBusEtas(g.items, g.dir).slice(0, 2);
            const favId = `KMB-${g.route}-${g.dir}-${g.serviceType}-${stop.s}`;
            const favObj = {
              id: favId, co: 'KMB', route: g.route, bound: g.dir, serviceType: g.serviceType,
              stopId: stop.s, stopNameTc: stop.t || stop.e, destTc: g.destTc
            };
            const existing = findFav(favId);
            const fareStr = formatFare(lookupFare(favObj));
            const etaText = sortedEtas.length === 0
              ? '暫無班次'
              : sortedEtas.map((e) => {
                  if (e.min === null) return e.rmk || '-';
                  return e.min <= 1 ? '即將到站' : `${e.min} min`;
                }).join(' · ');

            return `
              <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-top:1px solid rgba(148,163,184,0.15);gap:6px;">
                <div style="min-width:0;flex:1;">
                  <span class="badge badge-KMB">${esc(g.route)}</span>
                  <span style="font-size:0.86rem;margin-left:5px;">往 ${esc(g.destTc)}</span>
                  ${fareStr ? `<span style="color:#4ade80;font-size:0.8rem;font-weight:700;margin-left:4px;">${fareStr}</span>` : ''}
                </div>
                <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                  <strong style="color:var(--accent);font-size:0.88rem;">${esc(etaText)}</strong>
                  <button class="pin-btn ${existing ? 'pinned' : ''}"
                    data-pin-area='${esc(JSON.stringify(favObj))}'>${pinLabel(existing)}</button>
                </div>
              </div>`;
          }).join('');

          box.querySelectorAll('[data-pin-area]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
              e.stopPropagation();
              const obj = JSON.parse(btn.dataset.pinArea);
              openGroupPicker(obj, () => {
                const updated = findFav(obj.id);
                btn.classList.toggle('pinned', !!updated);
                btn.textContent = !updated ? '☆' : (updated.group === 'home' ? '★ 屋企' : '★ 出街');
                renderFavorites();
              });
            });
          });
        }
        box.dataset.loaded = '1';
      } catch {
        box.innerHTML = `<div class="eta-row"><span class="dest-text">載入班次失敗。</span></div>`;
      }
    });
  });
}

// --- 地圖 (即時交通頁) ---
function initMap() {
  if (state.map || typeof L === 'undefined') return;
  state.map = L.map('map').setView([22.3215, 114.2035], 14);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; OpenStreetMap'
  }).addTo(state.map);

  const landmarks = [
    { name: '啟德', lat: 22.3305, lng: 114.1995 },
    { name: '土瓜灣', lat: 22.3175, lng: 114.1885 },
    { name: '紅磡', lat: 22.3030, lng: 114.1815 },
    { name: '九龍灣 / 德福', lat: 22.3233, lng: 114.2140 }
  ];
  landmarks.forEach((lm) => {
    L.circleMarker([lm.lat, lm.lng], { radius: 7, color: '#38bdf8', fillOpacity: 0.85 })
      .addTo(state.map)
      .bindPopup(lm.name);
  });

  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition((pos) => {
      L.circleMarker([pos.coords.latitude, pos.coords.longitude], {
        radius: 8, color: '#4ade80', fillColor: '#4ade80', fillOpacity: 1
      }).addTo(state.map).bindPopup('你嘅位置');
    });
  }
}

// --- MTR 港鐵路線搜尋 ---
function initMtrUI() {
  if (!state.mtr) return;
  const { stations, routes } = state.mtr;

  const lineGroups = {};
  Object.entries(routes).forEach(([key, arr]) => {
    const line = key.split('|')[0];
    if (line === 'AEL') return;
    if (!lineGroups[line]) lineGroups[line] = [];
    arr.forEach((code) => {
      if (!lineGroups[line].includes(code)) lineGroups[line].push(code);
    });
  });

  const orderedLines = [
    ...MTR_LINE_ORDER.filter((l) => lineGroups[l]),
    ...Object.keys(lineGroups).filter((l) => !MTR_LINE_ORDER.includes(l))
  ];

  const buildOptionsHtml = (selectedCode) => {
    return orderedLines.map((line) => {
      const lName = MTR_LINE_META[line]?.name || line;
      const opts = lineGroups[line].map((c) => {
        const s = stations[c];
        if (!s) return '';
        return `<option value="${esc(c)}" ${c === selectedCode ? 'selected' : ''}>${esc(s.tc)} (${esc(c)})</option>`;
      }).join('');
      return `<optgroup label="${esc(lName)}">${opts}</optgroup>`;
    }).join('');
  };

  const fromSel = document.getElementById('mtrFromSelect');
  const toSel = document.getElementById('mtrToSelect');
  fromSel.innerHTML = buildOptionsHtml(state.mtrFrom);
  toSel.innerHTML = buildOptionsHtml(state.mtrTo);

  const quickWrap = document.getElementById('mtrQuickFrom');
  quickWrap.innerHTML = MTR_QUICK_STATIONS
    .filter((c) => stations[c])
    .map((c) => `<button class="chip ${c === state.mtrFrom ? 'active' : ''}" data-mtr-q="${esc(c)}">${esc(stations[c].tc)}</button>`)
    .join('');

  quickWrap.querySelectorAll('[data-mtr-q]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mtrFrom = btn.dataset.mtrQ;
      fromSel.value = state.mtrFrom;
      localStorage.setItem('hk_mtr_from', state.mtrFrom);
      quickWrap.querySelectorAll('.chip').forEach((x) => x.classList.toggle('active', x.dataset.mtrQ === state.mtrFrom));
      runMtrRouteFinder();
    });
  });

  fromSel.onchange = () => {
    state.mtrFrom = fromSel.value;
    localStorage.setItem('hk_mtr_from', state.mtrFrom);
    quickWrap.querySelectorAll('.chip').forEach((x) => x.classList.toggle('active', x.dataset.mtrQ === state.mtrFrom));
    runMtrRouteFinder();
  };
  toSel.onchange = () => {
    state.mtrTo = toSel.value;
    localStorage.setItem('hk_mtr_to', state.mtrTo);
    runMtrRouteFinder();
  };

  document.getElementById('mtrSwapBtn').onclick = () => {
    [state.mtrFrom, state.mtrTo] = [state.mtrTo, state.mtrFrom];
    fromSel.value = state.mtrFrom;
    toSel.value = state.mtrTo;
    localStorage.setItem('hk_mtr_from', state.mtrFrom);
    localStorage.setItem('hk_mtr_to', state.mtrTo);
    quickWrap.querySelectorAll('.chip').forEach((x) => x.classList.toggle('active', x.dataset.mtrQ === state.mtrFrom));
    runMtrRouteFinder();
  };

  runMtrRouteFinder();
}

function findMtrShortestPath(fromCode, toCode) {
  const { stations, routes } = state.mtr;
  if (!stations[fromCode] || !stations[toCode] || fromCode === toCode) return null;

  const adj = new Map();
  const addEdge = (u, v, cost, meta) => {
    if (!adj.has(u)) adj.set(u, []);
    adj.get(u).push({ to: v, cost, meta });
  };

  Object.entries(routes).forEach(([key, arr]) => {
    const [line, dir] = key.split('|');
    if (line === 'AEL') return;
    for (let i = 0; i < arr.length - 1; i++) {
      const a = `${arr[i]}@${line}`;
      const b = `${arr[i + 1]}@${line}`;
      addEdge(a, b, 2.2, { type: 'ride', line, dir, from: arr[i], to: arr[i + 1], chain: arr, idx: i });
    }
  });

  Object.entries(stations).forEach(([code, s]) => {
    const urbanLines = s.lines.filter((l) => l !== 'AEL');
    for (let i = 0; i < urbanLines.length; i++) {
      for (let j = 0; j < urbanLines.length; j++) {
        if (i !== j) {
          addEdge(`${code}@${urbanLines[i]}`, `${code}@${urbanLines[j]}`, 5, { type: 'transfer', at: code });
        }
      }
    }
  });

  const linkWalk = (c1, c2) => {
    if (!stations[c1] || !stations[c2]) return;
    stations[c1].lines.filter((l) => l !== 'AEL').forEach((l1) => {
      stations[c2].lines.filter((l) => l !== 'AEL').forEach((l2) => {
        addEdge(`${c1}@${l1}`, `${c2}@${l2}`, 8, { type: 'walk', from: c1, to: c2 });
        addEdge(`${c2}@${l2}`, `${c1}@${l1}`, 8, { type: 'walk', from: c2, to: c1 });
      });
    });
  };
  linkWalk('CEN', 'HOK');
  linkWalk('TST', 'ETS');

  const dist = new Map();
  const prev = new Map();
  const queue = [];

  stations[fromCode].lines.filter((l) => l !== 'AEL').forEach((l) => {
    const startNode = `${fromCode}@${l}`;
    dist.set(startNode, 0);
    queue.push({ node: startNode, d: 0 });
  });

  let bestEndNode = null;
  let bestEndDist = Infinity;

  while (queue.length > 0) {
    queue.sort((a, b) => a.d - b.d);
    const { node, d } = queue.shift();
    if (d > (dist.get(node) ?? Infinity)) continue;

    const sta = node.split('@')[0];
    if (sta === toCode && d < bestEndDist) {
      bestEndDist = d;
      bestEndNode = node;
      break;
    }

    for (const edge of (adj.get(node) || [])) {
      const nd = d + edge.cost;
      if (nd < (dist.get(edge.to) ?? Infinity)) {
        dist.set(edge.to, nd);
        prev.set(edge.to, { fromNode: node, edge: edge.meta });
        queue.push({ node: edge.to, d: nd });
      }
    }
  }

  if (!bestEndNode) return null;

  const edges = [];
  let cur = bestEndNode;
  while (prev.has(cur)) {
    const p = prev.get(cur);
    edges.unshift(p.edge);
    cur = p.fromNode;
  }

  const legs = [];
  edges.forEach((e) => {
    if (e.type === 'ride') {
      const last = legs[legs.length - 1];
      if (last && last.type === 'ride' && last.line === e.line && last.dir === e.dir) {
        last.stops.push(e.to);
        last.to = e.to;
      } else {
        const downstream = new Set(e.chain.slice(e.idx + 1));
        legs.push({ type: 'ride', line: e.line, dir: e.dir, from: e.from, to: e.to, stops: [e.from, e.to], downstream });
      }
    } else if (e.type === 'walk') {
      legs.push({ type: 'walk', from: e.from, to: e.to });
    }
  });

  return { legs, estMinutes: Math.max(2, Math.round(bestEndDist)) };
}

async function fetchMtrLegEta(leg) {
  const res = await fetchJson(`${MTR_ETA_BASE}?line=${leg.line}&sta=${leg.from}&lang=TC`);
  const payload = res.data?.[`${leg.line}-${leg.from}`];
  if (!payload) return [];

  const up = payload.UP || [];
  const down = payload.DOWN || [];
  let trains = [...up, ...down].filter((t) => t.valid === 'Y' && leg.downstream.has(t.dest));
  if (trains.length === 0) {
    trains = leg.dir.startsWith('UT') ? up : down;
  }
  return trains.slice(0, 3).map((t) => ({
    min: parseInt(t.ttnt, 10),
    plat: t.plat,
    dest: state.mtr.stations[t.dest]?.tc || t.dest
  }));
}

async function runMtrRouteFinder() {
  const out = document.getElementById('mtrResult');
  if (!state.mtr) return;

  if (state.mtrFrom === state.mtrTo) {
    out.innerHTML = `<div class="empty-state">起點同終點相同，請選擇唔同車站。</div>`;
    return;
  }

  const path = findMtrShortestPath(state.mtrFrom, state.mtrTo);
  if (!path) {
    out.innerHTML = `<div class="empty-state">暫時找不到路線，請選擇其他車站。</div>`;
    return;
  }

  const { stations, fares } = state.mtr;
  const fId = stations[state.mtrFrom].id;
  const tId = stations[state.mtrTo].id;
  const farePair = fares[`${fId}>${tId}`];
  const octFare = farePair ? formatFare(farePair[0]) : '--';
  const sglFare = farePair && farePair[1] !== null ? formatFare(farePair[1]) : '--';

  const rideLegs = path.legs.filter((l) => l.type === 'ride');
  const totalStops = rideLegs.reduce((sum, l) => sum + (l.stops.length - 1), 0);
  const transfers = Math.max(0, rideLegs.length - 1);

  out.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <div class="stop-title">${esc(stations[state.mtrFrom].tc)} → ${esc(stations[state.mtrTo].tc)}</div>
          <div class="dest-text">成人八達通 ${octFare} · 單程票 ${sglFare}</div>
        </div>
        <span class="fare-pill">${octFare}</span>
      </div>
      <div class="mtr-summary-grid">
        <div>
          <div class="mtr-stat-val">約 ${path.estMinutes} 分鐘</div>
          <div class="mtr-stat-lbl">預計車程</div>
        </div>
        <div>
          <div class="mtr-stat-val">${totalStops} 個站</div>
          <div class="mtr-stat-lbl">途經站數</div>
        </div>
        <div>
          <div class="mtr-stat-val">${transfers === 0 ? '直達' : `轉車 ${transfers} 次`}</div>
          <div class="mtr-stat-lbl">轉乘次數</div>
        </div>
      </div>
    </div>

    <div class="card">
      ${path.legs.map((leg, idx) => {
        if (leg.type === 'walk') {
          return `
            <div class="mtr-leg" style="border-color:#94a3b8;">
              <div class="stop-title">🚶 站內通道步行轉乘</div>
              <div class="dest-text">${esc(stations[leg.from].tc)}站 → ${esc(stations[leg.to].tc)}站</div>
            </div>`;
        }
        const meta = MTR_LINE_META[leg.line] || { name: leg.line, color: '#38bdf8' };
        const stopNames = leg.stops.map((c) => stations[c]?.tc || c).join(' → ');
        return `
          <div class="mtr-leg" style="border-color:${meta.color};">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="mtr-line-badge" style="background:${meta.color};">${esc(meta.name)}</span>
              <strong>${esc(stations[leg.from].tc)} → ${esc(stations[leg.to].tc)}</strong>
              <span class="dest-text">(${leg.stops.length - 1} 個站)</span>
            </div>
            <div class="mtr-stops-mini">${esc(stopNames)}</div>
            <div class="eta-holder" id="mtr-leg-eta-${idx}">
              <div class="eta-row"><span class="dest-text">載入下班車時間…</span></div>
            </div>
          </div>`;
      }).join('')}
    </div>
  `;

  await Promise.allSettled(path.legs.map(async (leg, idx) => {
    if (leg.type !== 'ride') return;
    const box = document.getElementById(`mtr-leg-eta-${idx}`);
    if (!box) return;
    try {
      const trains = await fetchMtrLegEta(leg);
      if (trains.length === 0) {
        box.innerHTML = `<div class="eta-row"><span class="dest-text">暫無實時列車資料</span></div>`;
        return;
      }
      box.innerHTML = `<div class="eta-row">${trains.map((t) => {
        const isDue = Number.isNaN(t.min) || t.min <= 1;
        const minHtml = isDue ? '即將到站' : `${t.min}<span class="eta-unit">min</span>`;
        return `
          <div class="eta-pill">
            <span class="eta-min ${isDue ? 'due' : ''}">${minHtml}</span>
            <span class="eta-time">${esc(t.plat)}號月台 · 往${esc(t.dest)}</span>
          </div>`;
      }).join('')}</div>`;
    } catch {
      box.innerHTML = `<div class="eta-row"><span class="dest-text">未能取得港鐵實時資料</span></div>`;
    }
  }));
}

// --- 頁面導航及按鈕事件 ---
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-view').forEach((v) => v.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`tab-${tab}`).classList.add('active');

    if (tab === 'home') renderFavorites();
    if (tab === 'area') renderAreaStops();
    if (tab === 'mtr' && state.mtr) runMtrRouteFinder();
    if (tab === 'traffic') {
      initMap();
      setTimeout(() => state.map && state.map.invalidateSize(), 150);
    }
  });
});

document.querySelectorAll('.seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.activeGroup = btn.dataset.group;
    localStorage.setItem('hk_active_group', state.activeGroup);
    renderFavorites();
  });
});

document.getElementById('editOrderBtn').addEventListener('click', (e) => {
  state.editMode = !state.editMode;
  e.currentTarget.classList.toggle('editing', state.editMode);
  e.currentTarget.textContent = state.editMode ? '✓ 完成' : '✎ 編輯';
  updateCountdownUI();
  renderFavorites();
});

document.getElementById('editHistoryBtn').addEventListener('click', () => {
  state.editHistoryMode = !state.editHistoryMode;
  renderSearchHistoryChips();
});

document.getElementById('clearHistoryBtn').addEventListener('click', () => {
  state.searchHistory = [];
  saveSearchHistory();
  renderSearchHistoryChips();
});

document.querySelectorAll('[data-pick-group]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (state.pendingPin) {
      addFav(state.pendingPin.favObj, btn.dataset.pickGroup);
      if (state.pendingPin.onDone) state.pendingPin.onDone();
      state.pendingPin = null;
    }
    document.getElementById('groupPickerBackdrop').classList.remove('open');
  });
});

document.getElementById('cancelPickerBtn').addEventListener('click', () => {
  state.pendingPin = null;
  document.getElementById('groupPickerBackdrop').classList.remove('open');
});

document.getElementById('searchBtn').addEventListener('click', () => {
  searchRoute(document.getElementById('routeInput').value);
});
document.getElementById('routeInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') searchRoute(e.target.value);
});

document.querySelectorAll('#areaChips .chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    document.querySelectorAll('#areaChips .chip').forEach((c) => c.classList.remove('active'));
    chip.classList.add('active');
    state.activeArea = chip.dataset.area;
    renderAreaStops();
  });
});

document.getElementById('closeModalBtn').addEventListener('click', () => {
  document.getElementById('modalBackdrop').classList.remove('open');
});
document.getElementById('modalBackdrop').addEventListener('click', (e) => {
  if (e.target.id === 'modalBackdrop') e.currentTarget.classList.remove('open');
});

document.getElementById('refreshBtn').addEventListener('click', () => {
  if (document.getElementById('tab-home').classList.contains('active') && !state.editMode) {
    renderFavorites();
  }
  if (document.getElementById('tab-area').classList.contains('active')) {
    renderAreaStops();
  }
  if (document.getElementById('tab-mtr').classList.contains('active') && state.mtr) {
    runMtrRouteFinder();
  }
});

setInterval(() => {
  if (
    document.hidden ||
    state.editMode ||
    !document.getElementById('tab-home').classList.contains('active')
  ) {
    return;
  }
  state.countdown -= 1;
  if (state.countdown <= 0) {
    state.countdown = REFRESH_SECONDS;
    renderFavorites();
  } else {
    updateCountdownUI();
  }
}, 1000);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

renderSearchHistoryChips();
renderFavorites();
initData();