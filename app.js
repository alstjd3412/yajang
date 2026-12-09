'use strict';
// 현장야장: 도면을 눌러 NO를 만들고 결함표 한 줄을 입력한다. 모든 데이터는 이 기기(IndexedDB)에만 저장된다.

const VERSION = '1.8.0';
const $ = s => document.querySelector(s);
const pad = n => String(n).padStart(2, '0');

// ───────── 저장소 (IndexedDB) ─────────
const DB = (() => {
  let dbp;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('yajang', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('kv');
      d.createObjectStore('pages');
      d.createObjectStore('records', { keyPath: 'id' });
      d.createObjectStore('photos', { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const run = async (store, mode, fn) => {
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode);
      const q = fn(t.objectStore(store));
      t.oncomplete = () => res(q && q.result);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error || new Error('저장 실패'));
    });
  };
  return {
    get: (s, k) => run(s, 'readonly', o => o.get(k)),
    all: s => run(s, 'readonly', o => o.getAll()),
    put: (s, v, k) => run(s, 'readwrite', o => (k === undefined ? o.put(v) : o.put(v, k))),
    del: (s, k) => run(s, 'readwrite', o => o.delete(k)),
    clear: s => run(s, 'readwrite', o => o.clear()),
  };
})();

// ───────── 선택지 ─────────
const CHIPS = {
  detail: [['위치', ['계단실', '복도', '엘리베이터홀', '세대', '외벽', '옥상', '기계실', 'PIT', '주차장']]],
  member: [['부재', ['벽체', '슬래브', '기둥', '큰 보', '작은보', '조적벽체', '블록벽체', '파라펫', '마감재', '바닥 마감재', '천장 마감재', '슬래브+벽체']]],
  damage: [
    ['균열 (폭·길이)', ['균열', '수직균열', '수평균열', '경사균열', '수직/수평균열', '망상균열', '이질부위 균열']],
    ['콘크리트 (면적)', ['콘크리트 박리', '콘크리트 박락', '콘크리트 박리/박락', '철근노출', '철근노출/부식']],
    ['누수 (면적)', ['누수', '누수흔적', '누수/백태', '누수흔적/백태']],
    ['마감재 (면적)', ['도장 박리', '도장 박리/박락']],
  ],
  width: [['폭(㎜)', ['-', '0.05', '0.1', '0.15', '0.2', '0.25', '0.3', '0.35', '0.4', '0.45', '0.5', '0.6', '0.7', '0.8', '0.9', '1.0', '1.2', '1.5', '2.0', '2.5', '3.0', '4.0', '5.0']]],
  length: [['길이(m)', ['-', '0.1', '0.2', '0.3', '0.4', '0.5', '0.6', '0.7', '0.8', '0.9', '1.0', '1.2', '1.4', '1.5', '1.6', '1.8', '2.0', '2.2', '2.5', '2.8',
    '3.0', '3.5', '4.0', '4.5', '5.0', '6.0', '7.0', '8.0', '9.0', '10.0', '12.0', '15.0', '20.0']]],
  area: [['면적(㎡)', ['-', '0.01', '0.02', '0.03', '0.04', '0.05', '0.06', '0.08', '0.1', '0.12', '0.15', '0.16', '0.2', '0.25', '0.3', '0.35', '0.4', '0.45',
    '0.5', '0.6', '0.7', '0.8', '0.9', '1.0', '1.2', '1.5', '2.0', '2.5', '3.0', '4.0', '5.0', '10.0']]],
  count: [['개소', ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '12', '15', '20']]],
  progress: [['진행여부', ['신규', '정지', '진행', '보수']]],
  cause: [['원인', ['조인트', '우수유입', '철근부식', '노후화', '건조수축', '온도변화', '시공불량', '외력충격', '배관누수', '방수불량']]],
  note: [['비고', ['구조체', '비구조체']]],
};
const MULTI = new Set(['damage', 'cause']); // 여러 개 고르기 가능 (", "로 잇는다)
const CRACK = new Set(CHIPS.damage[0][1]);
const NONSTRUCT = new Set(['조적벽체', '블록벽체', '파라펫', '마감재', '바닥 마감재', '천장 마감재', '슬래브+벽체']);
const CAUSE_OF = d => CRACK.has(d) ? '조인트' : d.startsWith('누수') ? '우수유입'
  : d.startsWith('철근') || d.includes('철근노출') ? '철근부식' : '노후화';
const FIELD_ORDER = ['detail', 'member', 'damage', 'width', 'length', 'area', 'count', 'progress', 'cause', 'note', 'photoNo'];

// 손글씨 약어 → 결함표 용어
const ABBR = {
  damage: [[/V\s*\+\s*H(\s*[·.\s]?\s*C)?/gi, '수직/수평균열'], [/H\s*[·.\s]?\s*C/gi, '수평균열'], [/V\s*[·.\s]?\s*C/gi, '수직균열'],
    [/누흔\s*\+\s*백태/g, '누수흔적/백태'], [/누흔/g, '누수흔적'], [/박리\s*\+\s*박락/g, '박리/박락']],
  member: [[/^W$/i, '벽체'], [/^S$/i, '슬래브'], [/^C$/i, '기둥'], [/^B$/i, '큰 보']],
};
const NUMERIC = new Set(['width', 'length', 'area', 'count', 'photoNo']);
function normalize(f, v) {
  v = (v || '').trim();
  for (const [re, to] of ABBR[f] || []) v = v.replace(re, to);
  if (NUMERIC.has(f)) v = v.replace(/[，,]/g, '.').replace(/[０-９．]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/\s/g, '');
  return v;
}

// ───────── 상태 ─────────
const S = {
  pack: null,          // {단지, dongs:[{name, floors:[{label, short, page}]}]}
  records: [],
  dong: null, floor: null, page: null,
  done: {},            // 'dong|floor' → true
  device: '',
  img: { w: 1, h: 1, url: null },
  view: { s: 1, x: 0, y: 0 },
  cur: null,           // 편집 중 기록
  field: 'damage',
};

const toast = (msg, ms = 2200) => {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.add('hidden'), ms);
};
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const dongObj = () => S.pack && S.pack.dongs.find(d => d.name === S.dong);
const floorObj = (label = S.floor) => dongObj()?.floors.find(f => f.label === label);
const dongRecs = () => S.records.filter(r => r.dong === S.dong).sort((a, b) => a.no - b.no);
const saveState = () => DB.put('kv', { dong: S.dong, floor: S.floor }, 'state');

// ───────── 시작 ─────────
async function init() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    // 새 버전이 받아지면 한 번 새로 고침 (처음 설치 때는 안 함)
    if (navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  S.pack = await DB.get('kv', 'pack') || null;
  S.records = await DB.all('records');
  S.done = await DB.get('kv', 'done') || {};
  S.custom = await DB.get('kv', 'custom') || {}; // 사용자가 목록에 추가한 항목 {칸: [값]}
  S.device = await DB.get('kv', 'device') || '';
  const st = await DB.get('kv', 'state') || {};
  bindUI();
  if (!S.pack) { showEmpty(true); return; }
  if (!S.pack.dongs.length) { await openSetup(1); return; } // PDF만 넣고 동·층을 아직 안 붙임
  fillDongs(st.dong);
  await setDong(st.dong && S.pack.dongs.some(d => d.name === st.dong) ? st.dong : S.pack.dongs[0].name, st.floor);
  if (!S.device) openMenu();
}

function showEmpty(on) {
  $('#empty').classList.toggle('hidden', !on);
  $('#board').classList.toggle('hidden', on);
  $('#hint').classList.toggle('hidden', on);
}

function fillDongs() {
  $('#dongSel').innerHTML = S.pack.dongs.map(d => `<option value="${d.name}">${d.name}동</option>`).join('');
}

async function setDong(name, floor) {
  S.dong = name; $('#dongSel').value = name;
  const fl = dongObj().floors;
  $('#floorSel').innerHTML = fl.map(f => `<option value="${f.label}">${f.label}</option>`).join('');
  await setFloor(floor && fl.some(f => f.label === floor) ? floor : fl[0].label);
}

async function setFloor(label) {
  S.floor = label; $('#floorSel').value = label;
  const f = floorObj();
  if (f.page !== S.page) await loadPage(f.page);
  $('#floorDoneBtn').classList.toggle('on', !!S.done[S.dong + '|' + label]);
  $('#floorDoneBtn').textContent = S.done[S.dong + '|' + label] ? '층 완료 ✓' : '층 완료';
  saveState();
  drawMarks();
}

async function loadPage(page) {
  S.page = page;
  let blob = await DB.get('pages', S.dong + '|' + page);
  if (!blob && S.pack.pdf) blob = await pdfPage(+page.slice(1));
  if (!blob) { toast('도면 이미지가 없습니다: ' + page); return; }
  if (S.img.url) URL.revokeObjectURL(S.img.url);
  S.img.url = URL.createObjectURL(blob);
  const img = $('#plan');
  await new Promise(res => { img.onload = res; img.onerror = res; img.src = S.img.url; });
  S.img.w = img.naturalWidth; S.img.h = img.naturalHeight;
  $('#board').style.width = S.img.w + 'px'; $('#board').style.height = S.img.h + 'px';
  showEmpty(false);
  fit();
}

// ───────── PDF 도면 (묶음에 그림 대신 PDF 쪽 번호만 있을 때) ─────────
const PDF_W = 4096, PDF_PX = 16e6; // 패드(특히 아이패드) 캔버스 한도 안
const pdfCache = new Map(); // 쪽 번호 → 그린 그림. 최근 4장만
let pdfDoc = null;
async function openPdf() {
  if (pdfDoc) return pdfDoc;
  const file = await DB.get('kv', 'pdf');
  if (!file) return null;
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';
  return (pdfDoc = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise);
}
async function pdfPage(n) {
  if (pdfCache.has(n)) return pdfCache.get(n);
  if (!(await openPdf())) { toast(`메뉴 → 도면 불러오기에서 PDF(${S.pack.pdf})를 고르세요`, 6000); return null; }
  if (n > pdfDoc.numPages) { toast(`PDF에 ${n}쪽이 없습니다 (전체 ${pdfDoc.numPages}쪽)`, 6000); return null; }
  toast('도면 그리는 중…', 60000);
  const page = await pdfDoc.getPage(n);
  const v1 = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: Math.min(PDF_W / v1.width, Math.sqrt(PDF_PX / (v1.width * v1.height))) });
  const c = document.createElement('canvas');
  c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  page.cleanup();
  const blob = await new Promise(res => c.toBlob(res, 'image/png'));
  c.width = c.height = 0; // 아이패드 캔버스 메모리 바로 돌려주기
  pdfCache.set(n, blob);
  if (pdfCache.size > 4) pdfCache.delete(pdfCache.keys().next().value);
  $('#toast').classList.add('hidden');
  return blob;
}

// ───────── 도면 쪽에 동·층 붙이기 (PDF만 넣었을 때) ─────────
// '옥탑지붕,옥탑2층,지붕층,기준층(2~23층)' → 결함표 층 이름 (PC 야장도구 expand_frame과 같은 결과, '2~23층'·'B1'도 받음)
function expandFloors(t) {
  const out = [];
  for (const tok of t.split(/[,，]/).map(s => s.trim()).filter(Boolean)) {
    let m;
    if ((m = tok.match(/^(?:기준층)?\(?(\d+)\s*~\s*(\d+)층?\)?$/))) {
      for (let n = Math.max(+m[1], +m[2]); n >= Math.min(+m[1], +m[2]); n--) out.push(`지상${n}층`);
    } else if (/^\d+층$/.test(tok)) out.push('지상' + tok);
    else if ((m = tok.match(/^B(\d+)층?$/i))) out.push(`지하${m[1]}층`);
    else out.push(tok);
  }
  return [...new Set(out)];
}

async function openSetup(n) {
  if (!S.pack?.pdf) { toast('도면 PDF를 먼저 불러오세요'); return; }
  const doc = await openPdf();
  if (!doc) { toast(`메뉴 → 도면 불러오기에서 PDF(${S.pack.pdf})를 고르세요`, 6000); return; }
  await closeEditor(); closePanel();
  S.setup = true;
  $('#dongSel').disabled = $('#floorSel').disabled = true;
  $('#setupBar').classList.remove('hidden'); $('#hint').classList.add('hidden');
  if (!S.pack.단지) {
    S.pack.단지 = (await askText('단지 이름 (결함표 파일 이름에 씀, 예: 영등포푸르지오아파트)')) || S.pack.pdf.replace(/\.pdf$/i, '');
    await DB.put('kv', S.pack, 'pack');
  }
  await setupGo(n || +(S.page || 'p1').slice(1));
}

async function setupGo(n) {
  n = Math.min(pdfDoc.numPages, Math.max(1, n));
  S.suN = n;
  $('#suPage').textContent = `${n} / ${pdfDoc.numPages}쪽`;
  const key = 'p' + n;
  const on = S.pack.dongs.map(d => [d.name, d.floors.filter(f => f.page === key)]).filter(([, fl]) => fl.length);
  $('#suTag').textContent = on.length ? on.map(([d, fl]) => `${d}동 ${fl[0].short}${fl.length > 1 ? '~' + fl.at(-1).short : ''} (${fl.length}개 층)`).join(' · ')
    : '이 쪽: 아직 안 붙임';
  if (S.page !== key) await loadPage(key);
  drawMarks();
}

async function setupAssign() {
  const key = 'p' + S.suN;
  const dong = normalize('', await askText(`${S.suN}쪽 — 동 이름 (예: 201)`, S.suDong || S.dong || '')).replace(/동$/, '');
  if (!dong) return;
  S.suDong = dong;
  const d0 = S.pack.dongs.find(x => x.name === dong);
  const cur = (d0?.floors || []).filter(f => f.page === key).map(f => f.label);
  const txt = await askText(`${dong}동 ${S.suN}쪽 — 층을 쉼표로 (예: 옥탑지붕,옥탑2층,지붕층,기준층(2~23층) / 1층,PIT). 빼려면 -`, cur.join(','));
  if (!txt) return;
  const labels = txt.trim() === '-' ? [] : expandFloors(txt);
  const d = d0 || { name: dong, floors: [] };
  const used = new Set(S.records.filter(r => r.dong === dong).map(r => r.floor));
  const dup = labels.filter(l => d.floors.some(f => f.label === l && f.page !== key));
  if (dup.length) { toast(`${dong}동 다른 쪽에 이미 있는 층: ${dup.join(', ')}`, 5000); return; }
  const gone = d.floors.filter(f => f.page === key && !labels.includes(f.label) && used.has(f.label));
  if (gone.length) { toast(`NO가 있는 층은 뺄 수 없습니다: ${gone.map(f => f.label).join(', ')}`, 5000); return; }
  d.floors = [...d.floors.filter(f => f.page !== key), ...labels.map(l => ({ label: l, short: shortName(l), page: key }))]
    .sort((a, b) => a.page.slice(1) - b.page.slice(1)); // 쪽 순서 (같은 쪽은 쓴 순서 그대로)
  if (!d0) S.pack.dongs.push(d);
  S.pack.dongs = S.pack.dongs.filter(x => x.floors.length).sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }));
  await DB.put('kv', S.pack, 'pack');
  await setupGo(S.suN);
  toast(labels.length ? `${dong}동에 ${labels.length}개 층을 붙였습니다` : `${dong}동 ${S.suN}쪽을 뺐습니다`);
}

async function setupDone() {
  if (!S.pack.dongs.length) { toast('붙인 동이 없습니다. [동·층 붙이기]를 먼저 하세요', 4000); return; }
  S.setup = false;
  $('#dongSel').disabled = $('#floorSel').disabled = false;
  $('#setupBar').classList.add('hidden'); $('#hint').classList.remove('hidden');
  fillDongs();
  await setDong(dongObj() ? S.dong : S.pack.dongs[0].name, S.floor);
  if (!S.device) openMenu();
}

// ───────── 확대·이동 ─────────
// 화면 갱신은 한 프레임에 한 번만 (손가락 움직임 이벤트가 프레임보다 잦아서 끊겨 보이던 것)
function applyView() {
  if (!applyView.raf) applyView.raf = requestAnimationFrame(drawView);
}
function drawView() {
  applyView.raf = 0;
  const v = S.view, b = $('#board'), r = $('#viewer').getBoundingClientRect();
  // 도면이 화면 밖으로 다 나가지 않게: 가로·세로 30%는 늘 보이게
  const W = S.img.w * v.s, H = S.img.h * v.s, mx = Math.min(W, r.width) * 0.3, my = Math.min(H, r.height) * 0.3;
  v.x = Math.min(r.width - mx, Math.max(mx - W, v.x));
  v.y = Math.min(r.height - my, Math.max(my - H, v.y));
  b.style.transform = `translate3d(${v.x}px,${v.y}px,0) scale(${v.s})`;
  // 이름표는 멀리선 작게, 확대할수록 조금씩 크게 (화면 기준 1배 ~ 2.5배). 배율이 바뀔 때만 (이동만 할 땐 이름표를 다시 안 그림)
  if (v.s !== drawView.s) {
    drawView.s = v.s;
    const m = Math.min(2.5, Math.max(1, (S.minS ? v.s / (S.minS / 0.8) : 1) ** 0.4));
    b.style.setProperty('--inv', m / v.s);
  }
}
// 움직이는 동안만 GPU 층으로 (멈추면 다시 선명하게 그려지도록 뗀다)
function moving(on) {
  clearTimeout(moving.t);
  if (on) $('#board').classList.add('moving');
  else moving.t = setTimeout(() => $('#board').classList.remove('moving'), 150);
}
// 손을 뗀 뒤 미끄러지듯 멈추기
function fling(vx, vy) {
  let last = performance.now();
  moving(true);
  const step = now => {
    const dt = Math.min(32, now - last); last = now;
    S.view.x += vx * dt; S.view.y += vy * dt;
    const k = Math.pow(0.996, dt); vx *= k; vy *= k;
    drawView();
    if (Math.hypot(vx, vy) > 0.02) fling.raf = requestAnimationFrame(step);
    else { fling.raf = 0; moving(false); }
  };
  fling.raf = requestAnimationFrame(step);
}
const stopFling = () => { if (fling.raf) { cancelAnimationFrame(fling.raf); fling.raf = 0; } };
function fit() {
  const r = $('#viewer').getBoundingClientRect();
  const s = Math.min(r.width / S.img.w, r.height / S.img.h);
  S.view = { s, x: (r.width - S.img.w * s) / 2, y: (r.height - S.img.h * s) / 2 };
  S.minS = s * 0.8; S.maxS = Math.max(4, s * 12);
  applyView();
}
function zoomAt(cx, cy, ns) {
  const v = S.view;
  ns = Math.min(S.maxS, Math.max(S.minS, ns));
  const wx = (cx - v.x) / v.s, wy = (cy - v.y) / v.s;
  S.view = { s: ns, x: cx - wx * ns, y: cy - wy * ns };
  applyView();
}
function centerOn(u, v) {
  const r = $('#viewer').getBoundingClientRect();
  const s = Math.max(S.view.s, Math.min(r.width / S.img.w, r.height / S.img.h) * 3);
  S.view = { s, x: r.width / 2 - u / 1000 * S.img.w * s, y: r.height * 0.3 - v / 1000 * S.img.h * s };
  applyView();
}

function bindViewer() {
  const vw = $('#viewer');
  const pts = new Map();
  let g = null; // 제스처 상태
  const local = e => { const r = vw.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

  vw.addEventListener('pointerdown', e => {
    if (!S.pack) return;
    vw.setPointerCapture(e.pointerId);
    stopFling(); moving(true);
    pts.set(e.pointerId, local(e));
    if (pts.size === 1) {
      const p = local(e);
      const mk = e.target.closest('.mk');
      g = { mode: 'pan', sx: p.x, sy: p.y, vx: S.view.x, vy: S.view.y, t: Date.now(), moved: false, mk, hist: [] };
      // NO를 꾹 누르면(0.45초) 끌어서 옮기기
      if (mk) g.lp = setTimeout(() => {
        if (g && g.mode === 'pan' && !g.moved && pts.size === 1) { g.mode = 'drag'; mk.classList.add('drag'); navigator.vibrate?.(30); }
      }, 450);
    } else if (pts.size === 2) {
      if (g?.lp) clearTimeout(g.lp);
      if (g?.mode === 'drag') drawMarks(); // 끌던 중 두 손가락이면 옮기기 취소
      const [a, b] = [...pts.values()];
      g = { mode: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y), s0: S.view.s, moved: true,
        wx: ((a.x + b.x) / 2 - S.view.x) / S.view.s, wy: ((a.y + b.y) / 2 - S.view.y) / S.view.s };
    }
  });
  vw.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId) || !g) return;
    pts.set(e.pointerId, local(e));
    if (g.mode === 'pan' && pts.size === 1) {
      const p = local(e), dx = p.x - g.sx, dy = p.y - g.sy;
      if (!g.moved && Math.hypot(dx, dy) < 10) return;
      g.moved = true; clearTimeout(g.lp);
      const now = performance.now();
      g.hist.push({ x: p.x, y: p.y, t: now }); while (g.hist.length > 2 && now - g.hist[0].t > 80) g.hist.shift();
      S.view.x = g.vx + dx; S.view.y = g.vy + dy; applyView();
    } else if (g.mode === 'drag' && pts.size === 1) {
      const p = local(e);
      g.bx = (p.x - S.view.x) / S.view.s; g.by = (p.y - S.view.y) / S.view.s;
      g.mk.style.left = g.bx + 'px'; g.mk.style.top = g.by + 'px';
    } else if (g.mode === 'pinch' && pts.size === 2) {
      const [a, b] = [...pts.values()];
      const s = Math.min(S.maxS, Math.max(S.minS, g.s0 * Math.hypot(a.x - b.x, a.y - b.y) / g.d0));
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      S.view = { s, x: mx - g.wx * s, y: my - g.wy * s }; applyView();
    }
  });
  const up = e => {
    if (!pts.has(e.pointerId)) return;
    const p = local(e);
    pts.delete(e.pointerId);
    if (g?.lp) clearTimeout(g.lp);
    if (g && g.mode === 'drag' && pts.size === 0) { if (g.bx !== undefined) moveMark(g.mk, g.bx, g.by); else drawMarks(); }
    else if (g && g.mode === 'pan' && !g.moved && pts.size === 0 && Date.now() - g.t < 600) onTap(p, g.mk);
    else if (g && g.mode === 'pan' && g.hist?.length > 1 && pts.size === 0) {
      const a = g.hist[0], dt = performance.now() - a.t;
      if (dt > 0 && dt < 120) { const vx = (p.x - a.x) / dt, vy = (p.y - a.y) / dt; if (Math.hypot(vx, vy) > 0.3) fling(vx, vy); }
    }
    if (pts.size === 0 && !fling.raf) moving(false);
    if (pts.size === 1) { // 두 손가락 → 한 손가락: 이어서 이동, 누르기로 치지 않음
      const q = [...pts.values()][0];
      g = { mode: 'pan', sx: q.x, sy: q.y, vx: S.view.x, vy: S.view.y, t: 0, moved: true, hist: [] };
    } else if (pts.size === 0) g = null;
  };
  vw.addEventListener('pointerup', up);
  vw.addEventListener('pointercancel', e => { pts.delete(e.pointerId); if (!pts.size) { g = null; moving(false); } });
  vw.addEventListener('wheel', e => { e.preventDefault(); stopFling(); moving(true); moving(false); const p = local(e); zoomAt(p.x, p.y, S.view.s * Math.exp(-e.deltaY / 400)); }, { passive: false });
  window.addEventListener('resize', () => S.pack && fit());
}

async function moveMark(mk, bx, by) {
  const u = Math.round(Math.min(1, Math.max(0, bx / S.img.w)) * 10000) / 10;
  const v = Math.round(Math.min(1, Math.max(0, by / S.img.h)) * 10000) / 10;
  for (const id of mk.dataset.ids.split(',')) {
    const r = S.records.find(x => x.id === id);
    if (r) { r.u = u; r.v = v; await saveRec(r); }
  }
  drawMarks(); toast('위치를 옮겼습니다');
}

function onTap(p, mk) {
  const u = Math.round((p.x - S.view.x) / S.view.s / S.img.w * 10000) / 10;
  const v = Math.round((p.y - S.view.y) / S.view.s / S.img.h * 10000) / 10;
  if (u < 0 || v < 0 || u > 1000 || v > 1000 || S.setup) return; // 동·층 붙이는 중엔 NO 안 만듦
  if (mk) { openRecFromMark(mk.dataset.ids.split(',')); return; }
  if (S.cur) { closeEditor(); return; } // 편집 중이면 닫기만
  newRec(u, v);
}

// ───────── 표시 ─────────
function drawMarks() {
  const box = $('#marks');
  box.innerHTML = '';
  if (!S.pack) return;
  const groups = new Map();
  for (const r of dongRecs()) {
    if (floorObj(r.floor)?.page !== S.page) continue;
    const k = r.u.toFixed(0) + ',' + r.v.toFixed(0);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  for (const rs of groups.values()) {
    const mine = rs.some(r => r.floor === S.floor);
    const el = document.createElement('div');
    el.className = 'mk' + (mine ? '' : ' other') + (S.cur && rs.includes(S.cur) ? ' sel' : '');
    el.style.left = rs[0].u / 1000 * S.img.w + 'px';
    el.style.top = rs[0].v / 1000 * S.img.h + 'px';
    el.style.transform = 'scale(var(--inv))'; el.style.transformOrigin = '0 0';
    el.dataset.ids = rs.map(r => r.id).join(',');
    // 이 층 NO를 먼저 보이고, 다른 층 복사본은 '+개수'로 줄인다
    const sorted = [...rs.filter(r => r.floor === S.floor), ...rs.filter(r => r.floor !== S.floor)];
    const first = sorted[0];
    const lb = `NO-${pad(first.no)}(${esc(floorObj(first.floor)?.short || first.floor)})` + (sorted.length > 1 ? ` <i>+${sorted.length - 1}</i>` : '');
    el.innerHTML = `<div class="dot"></div><div class="lb">${lb}</div>`;
    box.appendChild(el);
  }
}

// ───────── 기록 ─────────
function saveRec(r) {
  r.updated = Date.now();
  return DB.put('records', r).catch(e => toast('저장 실패: ' + e.message, 5000));
}

function nextPhotoNo() {
  return Math.max(0, ...S.records.filter(r => r.dong === S.dong).map(r => parseInt(r.photoNo, 10) || 0)) + 1;
}

async function newRec(u, v, base) {
  const nextNo = Math.max(0, ...S.records.filter(r => r.dong === S.dong).map(r => r.no)) + 1;
  // 새 NO는 층만 채운다 (개소·진행이 비면 PC 합치기에서 1·정지로 채움)
  const r = Object.assign({
    detail: '', member: '', damage: '', width: '', length: '', area: '',
    count: '', progress: '', cause: '', note: '', photoNo: '', photos: [],
  }, base || {}, {
    id: uid(), dong: S.dong, no: nextNo, floor: base?.floor || S.floor, u, v,
    device: S.device, created: Date.now(), updated: Date.now(),
  });
  S.records.push(r);
  await saveRec(r);
  if (!base) openEditor(r);
  drawMarks();
  return r;
}

async function deleteRec(r) {
  for (const pid of r.photos || []) await DB.del('photos', pid);
  await DB.del('records', r.id);
  S.records = S.records.filter(x => x !== r);
}

function openRecFromMark(ids) {
  const rs = ids.map(id => S.records.find(r => r.id === id)).filter(Boolean);
  const r = rs.find(x => x.floor === S.floor) || rs[0];
  if (r.floor !== S.floor) setFloor(r.floor);
  openEditor(r);
}

// ───────── 결함표 한 줄 편집 ─────────
function openEditor(r) {
  S.cur = r;
  $('#editor').classList.remove('hidden');
  $('#edNo').textContent = `NO-${pad(r.no)} (${floorObj(r.floor)?.short || r.floor})`;
  for (const inp of document.querySelectorAll('#edRow input')) inp.value = r[inp.dataset.f] ?? '';
  closeList();
  renderThumbs();
  drawMarks();
}

async function closeEditor() {
  const r = S.cur;
  if (!r) return;
  document.activeElement?.blur();
  closeList();
  S.cur = null;
  $('#editor').classList.add('hidden');
  if (!r.damage && !(r.photos || []).length && confirm(`NO-${pad(r.no)}에 손상내용이 없습니다. 이 NO를 지울까요?`)) {
    await deleteRec(r);
  } else await saveRec(r);
  drawMarks();
}

function setField(f, v, auto) {
  const r = S.cur;
  r[f] = v;
  const inp = document.querySelector(`#edRow input[data-f="${f}"]`);
  if (inp && inp.value !== v) inp.value = v;
  if (!auto) applyRules(f);
  saveRec(r);
}

// 손상내용·부재를 고르면 원인·비고·규모 칸을 자동으로 채운다 (직접 쓴 값은 덮지 않음)
function applyRules(f) {
  const r = S.cur;
  if (f === 'damage' || f === 'member') {
    const ds = r.damage.split(/\s*,\s*/).filter(Boolean);
    if (f === 'damage' && ds.length && (!r.cause || r._autoCause === r.cause)) {
      const c = [...new Set(ds.map(CAUSE_OF))].join(', ');
      r._autoCause = c; setField('cause', c, true);
    }
    const nonStruct = NONSTRUCT.has(r.member) || ds.some(d => d.startsWith('도장'));
    const note = r.member || ds.length ? (nonStruct ? '비구조체' : '구조체') : '';
    if (!r.note || r._autoNote === r.note) { r._autoNote = note; setField('note', note, true); }
    if (f === 'damage' && ds.length) {
      const crack = ds.some(d => CRACK.has(d)), surf = ds.some(d => !CRACK.has(d));
      if (crack && !surf) { if (!r.area) setField('area', '-', true); if (r.width === '-') setField('width', '', true); if (r.length === '-') setField('length', '', true); }
      if (surf && !crack) { if (!r.width) setField('width', '-', true); if (!r.length) setField('length', '-', true); if (r.area === '-') setField('area', '', true); }
    }
  }
}

// ───────── 칸을 누르면 펼쳐지는 목록 ─────────

const esc = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// 층 이름 → NO 표시 (PC 도구 short_name·SH_PH위치도.exe와 같은 규칙)
const shortName = l => { let m;
  if ((m = l.match(/^옥탑(\d+)층$/))) return `PH${m[1]}F`;
  if ((m = l.match(/^지상(\d+)층$/))) return `${m[1]}F`;
  if ((m = l.match(/^지하(\d+)층$/))) return `B${m[1]}F`;
  return { 지붕층: 'RF', 옥탑지붕: 'PHRF' }[l] || l; };

// [제목, 값 목록, 사용자가 추가한 묶음인지]
function listGroups(f) {
  const r = S.cur;
  if (f === 'floor') {
    const fl = dongObj().floors.filter(x => x.page === floorObj(r.floor).page);
    return [['같은 도면의 층', fl.filter(x => !x.custom).map(x => x.label)], ['추가한 층', fl.filter(x => x.custom).map(x => x.label), true]];
  }
  if (f === 'photoNo') {
    // 비어 있으면 이 동의 마지막 사진 번호 +1 근처를 보여 준다
    const n = parseInt(r.photoNo, 10) || nextPhotoNo();
    return [['카메라 사진 번호', Array.from({ length: 26 }, (_, i) => String(Math.max(1, n - 5) + i))]];
  }
  return [...(CHIPS[f] || []), ['추가한 항목', S.custom[f] || [], true]];
}

// ＋ 목록에 추가: 이 패드에 저장해 다음부터 목록에 계속 나온다
async function addListItem(f) {
  const v = normalize(f, await askText('목록에 추가'));
  if (!v) { openList(f, S.append); return; }
  if (f === 'floor') {
    const page = floorObj(S.cur.floor).page;
    if (!floorObj(v)) {
      const fl = dongObj().floors;
      fl.splice(fl.findIndex(x => x.page === page && x.label === S.cur.floor) + 1, 0, { label: v, short: shortName(v), page, custom: true });
      await DB.put('kv', S.pack, 'pack');
      $('#floorSel').innerHTML = fl.map(x => `<option value="${esc(x.label)}">${esc(x.label)}</option>`).join('');
    }
    onListPick({ dataset: { v } });
    return;
  }
  if (f !== 'photoNo') {
    const all = listGroups(f).flatMap(g => g[1]);
    if (!all.includes(v)) { S.custom[f] = [...(S.custom[f] || []), v]; await DB.put('kv', S.custom, 'custom'); }
  }
  onListPick({ dataset: { v } });
}

async function removeListItem(f, v) {
  if (f === 'floor') {
    if (S.records.some(r => r.dong === S.dong && r.floor === v)) { toast('이 층에 NO가 있어 뺄 수 없습니다'); return; }
    const fl = dongObj().floors;
    fl.splice(fl.findIndex(x => x.label === v && x.custom), 1);
    await DB.put('kv', S.pack, 'pack');
    $('#floorSel').innerHTML = fl.map(x => `<option value="${esc(x.label)}">${esc(x.label)}</option>`).join('');
    $('#floorSel').value = S.floor;
  } else {
    S.custom[f] = (S.custom[f] || []).filter(x => x !== v);
    await DB.put('kv', S.custom, 'custom');
  }
  openList(f, S.append);
}

function openList(f, append) {
  const r = S.cur, dd = $('#dd');
  S.field = f; S.append = !!append;
  document.querySelectorAll('#edRow th, #edRow td').forEach((c, i) => c.classList.toggle('on', ['floor', ...FIELD_ORDER][i % 12] === f));
  const cur = f === 'photoNo' && !r.photoNo ? [String(nextPhotoNo())] : (r[f] || '').split(/\s*,\s*/);
  let html = append ? `<div class="ddcap">덧붙일 것 고르기 · 지금: ${esc(r[f])}</div>` : '';
  for (const [cap, list, mine] of listGroups(f)) {
    if (!list.length) continue;
    html += `<div class="ddcap">${cap}</div>` + list.map(v => `<div class="ddi${cur.includes(v) ? ' on' : ''}" data-v="${esc(v)}">${esc(v)}${
      mine ? `<span class="ddx" data-del="${esc(v)}" aria-label="목록에서 빼기">✕</span>` : ''}</div>`).join('');
  }
  html += `<div class="ddi act" data-act="add">＋ 목록에 추가</div>`;
  if (MULTI.has(f) && r[f] && !append) html += `<div class="ddi act" data-act="append">＋ 다른 것 덧붙이기</div>`;
  if (f !== 'floor') html += `<div class="ddi act" data-act="write">✎ 직접 쓰기</div><div class="ddi act" data-act="clear">지우기</div>`;
  dd.innerHTML = html;
  // 누른 칸 바로 아래(공간이 없으면 위)에 펼친다
  const c = document.querySelector(`#edRow input[data-f="${f}"]`).getBoundingClientRect();
  const below = innerHeight - c.bottom - 8, above = c.top - 70;
  dd.style.left = Math.max(4, Math.min(c.left, innerWidth - 284)) + 'px';
  if (below >= 260 || below >= above) { dd.style.top = c.bottom + 'px'; dd.style.bottom = ''; dd.style.maxHeight = below + 'px'; }
  else { dd.style.top = ''; dd.style.bottom = (innerHeight - c.top) + 'px'; dd.style.maxHeight = above + 'px'; }
  dd.classList.remove('hidden');
  const on = dd.querySelector('.ddi.on');
  dd.scrollTop = on ? on.offsetTop - dd.clientHeight / 2 + 24 : 0;
}

// 큰 입력 창: 애플펜슬(손글씨)·S펜(펜으로 쓰기)이 글자로 바꿔 넣는다. 취소하면 ''.
function askText(title, init = '') {
  return new Promise(res => {
    const dlg = $('#writeDlg'), inp = $('#writeIn');
    $('#writeTitle').textContent = title;
    inp.value = init || '';
    dlg.classList.remove('hidden');
    setTimeout(() => inp.focus(), 50);
    const done = v => { dlg.classList.add('hidden'); inp.blur(); $('#writeOk').onclick = $('#writeCancel').onclick = inp.onkeydown = null; res(v); };
    $('#writeOk').onclick = () => done(inp.value.trim());
    $('#writeCancel').onclick = () => done('');
    inp.onkeydown = e => { if (e.key === 'Enter') done(inp.value.trim()); };
  });
}

function closeList() {
  $('#dd').classList.add('hidden');
  document.querySelectorAll('#edRow th, #edRow td').forEach(c => c.classList.remove('on'));
}

function onListPick(el) {
  const r = S.cur, f = S.field;
  if (!r) return;
  const act = el.dataset.act;
  if (act === 'append') { openList(f, true); return; }
  if (act === 'add') { addListItem(f); return; }
  if (act === 'clear') { setField(f, ''); closeList(); return; }
  if (act === 'write') { // 펜·키보드로 직접 쓰기
    closeList();
    askText('직접 쓰기', S.append ? '' : r[f]).then(t => {
      const v = normalize(f, t);
      if (!v || !S.cur) return;
      setField(f, S.append && r[f] ? r[f] + ', ' + v : v);
    });
    return;
  }
  const v = el.dataset.v;
  if (f === 'floor') {
    if (v !== r.floor) { setField('floor', v); $('#edNo').textContent = `NO-${pad(r.no)} (${floorObj(v).short})`; setFloor(v); }
    closeList(); return;
  }
  if (S.append) {
    const list = r[f].split(/\s*,\s*/).filter(Boolean);
    if (!list.includes(v)) list.push(v);
    setField(f, list.join(', '));
  } else setField(f, v);
  closeList();
}

// ───────── 사진 ─────────
async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise(res => c.toBlob(res, 'image/jpeg', 0.82));
  } finally { URL.revokeObjectURL(url); }
}

async function addPhoto(file) {
  const r = S.cur;
  if (!r || !file) return;
  const blob = await shrinkPhoto(file);
  const p = { id: uid(), recordId: r.id, blob, taken: Date.now() };
  await DB.put('photos', p);
  r.photos = [...(r.photos || []), p.id];
  await saveRec(r);
  renderThumbs();
  drawMarks();
}

const thumbUrls = [];
async function renderThumbs() {
  thumbUrls.splice(0).forEach(u => URL.revokeObjectURL(u));
  const box = $('#thumbs');
  box.innerHTML = '';
  for (const pid of S.cur?.photos || []) {
    const p = await DB.get('photos', pid);
    if (!p) continue;
    const u = URL.createObjectURL(p.blob); thumbUrls.push(u);
    const d = document.createElement('div');
    d.className = 'th';
    d.innerHTML = `<img src="${u}" alt="사진"><button data-pid="${pid}" aria-label="사진 지우기">✕</button>`;
    box.appendChild(d);
  }
}

// ───────── 다른 층에 복사 ─────────
function openCopy() {
  const r = S.cur;
  const page = floorObj(r.floor).page;
  const taken = new Set(dongRecs().filter(x => Math.abs(x.u - r.u) < 1 && Math.abs(x.v - r.v) < 1).map(x => x.floor));
  const fl = dongObj().floors.filter(x => x.page === page && !taken.has(x.label));
  const sel = new Set();
  openPanel(`NO-${pad(r.no)} 다른 층에 복사`, `
    <p>같은 위치·같은 내용으로 새 NO를 만듭니다. 사진은 복사하지 않습니다.</p>
    <div class="floors">${fl.map(x => `<button data-fl="${x.label}">${x.label}</button>`).join('') || '복사할 수 있는 층이 없습니다.'}</div>
    <button id="copyGo" class="primary">복사하기</button>`);
  $('#panelBody').onclick = async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.fl) { sel.has(b.dataset.fl) ? sel.delete(b.dataset.fl) : sel.add(b.dataset.fl); b.classList.toggle('sel'); }
    if (b.id === 'copyGo') {
      if (!sel.size) { toast('층을 고르세요'); return; }
      const base = {};
      for (const k of ['detail', 'member', 'damage', 'width', 'length', 'area', 'count', 'progress', 'cause', 'note']) base[k] = r[k];
      for (const label of fl.map(x => x.label).filter(l => sel.has(l))) await newRec(r.u, r.v, { ...base, floor: label, photoNo: '' });
      closePanel(); drawMarks(); toast(`${sel.size}개 층에 복사했습니다`);
    }
  };
}

// ───────── 목록 / 점검 / 메뉴 ─────────
function openPanel(title, html) {
  $('#panelTitle').textContent = title;
  $('#panelBody').innerHTML = html;
  $('#panelBody').onclick = null;
  $('#panel').classList.remove('hidden');
}
function closePanel() { $('#panel').classList.add('hidden'); }

const missing = r => {
  const m = [];
  if (!r.member) m.push('부재');
  if (!r.damage) m.push('손상내용');
  if (!(r.photos || []).length && !r.photoNo) m.push('사진');
  const sized = [r.width, r.length, r.area].some(x => x && x !== '-');
  if (!sized) m.push('규모');
  return m;
};

function openRecList() {
  const rs = dongRecs();
  openPanel(`${S.dong}동 결함 목록 (${rs.length}개)`, `<table><thead><tr><th>NO</th><th>층</th><th>상세위치</th><th>부재</th><th>손상내용</th><th>폭</th><th>길이</th><th>면적</th><th>개소</th><th>원인</th><th>사진</th></tr></thead><tbody>${
    rs.map(r => `<tr class="click${missing(r).length ? ' warn' : ''}" data-id="${r.id}"><td>${pad(r.no)}</td><td>${r.floor}</td><td>${r.detail}</td><td>${r.member}</td><td>${r.damage}</td><td>${r.width}</td><td>${r.length}</td><td>${r.area}</td><td>${r.count}</td><td>${r.cause}</td><td>${(r.photos || []).length ? '📷' + r.photos.length : ''}${r.photoNo ? ' #' + r.photoNo : ''}</td></tr>`).join('')
  }</tbody></table>`);
  $('#panelBody').onclick = async e => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    const r = S.records.find(x => x.id === tr.dataset.id);
    closePanel();
    if (r.floor !== S.floor) await setFloor(r.floor);
    centerOn(r.u, r.v);
    openEditor(r);
  };
}

function openCheck() {
  const fl = dongObj().floors;
  const rs = dongRecs();
  const notDone = fl.filter(f => !S.done[S.dong + '|' + f.label]);
  const bad = rs.map(r => [r, missing(r)]).filter(([, m]) => m.length);
  openPanel(`${S.dong}동 조사 점검`, `
    <p>층을 눌러 완료 표시를 바꿉니다. 초록색 = 조사 끝.</p>
    <div class="floors">${fl.map(f => `<button data-fl="${f.label}" class="${S.done[S.dong + '|' + f.label] ? 'on' : ''}">${f.label} (${rs.filter(r => r.floor === f.label).length})</button>`).join('')}</div>
    <h3>확인할 것</h3>
    <ul class="warnlist">
      ${notDone.length ? `<li>완료 안 된 층 ${notDone.length}개: ${notDone.map(f => f.label).join(', ')}</li>` : '<li>모든 층 완료</li>'}
      ${bad.map(([r, m]) => `<li><a href="#" data-id="${r.id}">NO-${pad(r.no)} (${r.floor})</a>: ${m.join(', ')} 없음</li>`).join('')}
    </ul>`);
  $('#panelBody').onclick = async e => {
    const b = e.target.closest('[data-fl]');
    if (b) { await toggleDone(b.dataset.fl); openCheck(); return; }
    const a = e.target.closest('a[data-id]');
    if (a) {
      e.preventDefault();
      const r = S.records.find(x => x.id === a.dataset.id);
      closePanel();
      if (r.floor !== S.floor) await setFloor(r.floor);
      centerOn(r.u, r.v); openEditor(r);
    }
  };
}

async function toggleDone(label) {
  const k = S.dong + '|' + label;
  if (S.done[k]) delete S.done[k]; else S.done[k] = true;
  await DB.put('kv', S.done, 'done');
  if (label === S.floor) setFloor(label);
}

async function openMenu() {
  let used = '';
  try { const e = await navigator.storage.estimate(); used = `${(e.usage / 1048576).toFixed(1)}MB 사용 / 약 ${(e.quota / 1048576 / 1024).toFixed(1)}GB 가능`; } catch { }
  openPanel('메뉴', `<div class="menu">
    <label>패드 이름 (조사자) <input id="devName" value="${S.device}" placeholder="예: 홍길동" class="field"></label>
    <div><button id="mPack" class="primary">도면 불러오기</button><p><b>건축도면 PDF</b>를 고릅니다. 그다음 쪽을 넘기며 동·층을 붙입니다. PC 야장도구로 만든 도면묶음 json도 됩니다. 지금 기록은 지워지지 않습니다.</p></div>
    ${S.pack?.pdf ? `<div><button id="mSetup">도면 쪽에 동·층 붙이기</button><p>PDF 쪽마다 어느 동·어느 층 도면인지 붙이거나 고칩니다.</p></div>` : ''}
    <div><button id="mExport" class="primary">기록 내보내기</button><p>사진 포함 전체 기록을 파일 하나로 저장합니다. 조사 중간에도 자주 내보내 두세요.</p></div>
    <div><button id="mImport">기록 파일 불러오기</button><p>내보낸 파일을 다시 넣습니다 (패드 교체·복구용). 같은 기록은 덮어씁니다.</p></div>
    <div><button id="mClear" class="danger">이 패드의 기록 모두 지우기</button><p>내보내기를 먼저 하세요. 되돌릴 수 없습니다.</p></div>
    <p>기록 ${S.records.length}개 · ${used} · 버전 ${VERSION}</p>
  </div>`);
  $('#panelBody').onclick = async e => {
    const id = e.target.closest('button')?.id;
    if (id === 'mPack') $('#packIn').click();
    if (id === 'mSetup') openSetup();
    if (id === 'mExport') exportData();
    if (id === 'mImport') $('#dataIn').click();
    if (id === 'mClear' && confirm('이 패드의 결함 기록과 사진을 모두 지웁니다. 되돌릴 수 없습니다. 계속할까요?') && confirm('정말 지울까요?')) {
      await DB.clear('records'); await DB.clear('photos'); S.records = []; drawMarks(); closePanel(); toast('기록을 지웠습니다');
    }
  };
  $('#devName').onchange = async e => { S.device = e.target.value.trim(); await DB.put('kv', S.device, 'device'); toast('패드 이름 저장'); };
}

// ───────── 파일 입출력 ─────────
const blobToDataURL = b => new Promise(res => { const f = new FileReader(); f.onload = () => res(f.result); f.readAsDataURL(b); });
const dataURLToBlob = async u => (await fetch(u)).blob();

// 도면묶음 json과 건축도면 PDF는 같이 골라도, 하나씩 따로 골라도 된다
async function importPack(files) {
  const isPdf = f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
  const pdf = files.find(isPdf), js = files.find(f => !isPdf(f));
  toast('도면 묶음 읽는 중…', 60000);
  try {
    if (js) {
      const pk = JSON.parse(await js.text());
      if (pk.type !== 'yajang-pack') throw new Error('도면 묶음 파일이 아닙니다');
      await DB.clear('pages');
      for (const [k, u] of Object.entries(pk.pages)) await DB.put('pages', await dataURLToBlob(u), k);
      S.pack = { 단지: pk.단지, dongs: pk.dongs, pdf: pk.pdf || '' };
      await DB.put('kv', S.pack, 'pack');
    } else if (!pdf) throw new Error('건축도면 PDF(또는 도면묶음 json)를 고르세요');
    if (pdf) {
      await DB.put('kv', new Blob([await pdf.arrayBuffer()], { type: 'application/pdf' }), 'pdf');
      if (!js) { S.pack = S.pack || { 단지: '', dongs: [] }; S.pack.pdf = pdf.name; await DB.put('kv', S.pack, 'pack'); } // PDF만: 동·층은 앱에서 붙인다
    }
    pdfDoc?.destroy(); pdfDoc = null; pdfCache.clear();
    S.page = null;
    closePanel();
    if (S.pack.pdf && !(await DB.get('kv', 'pdf'))) { toast(`묶음을 넣었습니다. 이제 같은 메뉴에서 PDF(${S.pack.pdf})를 고르세요`, 8000); return; }
    if (!S.pack.dongs.length) { await openSetup(1); toast('쪽을 넘기며 [동·층 붙이기]를 누르세요', 5000); return; }
    fillDongs();
    await setDong(S.pack.dongs[0].name);
    toast(`${S.pack.단지} ${S.pack.dongs.length}개 동 도면을 넣었습니다`);
  } catch (e) { toast('불러오기 실패: ' + e.message, 6000); }
}

async function exportData() {
  if (!S.device) { toast('메뉴에서 패드 이름을 먼저 적으세요', 4000); return; }
  const t = new Date(), stamp = `${t.getFullYear()}${pad(t.getMonth() + 1)}${pad(t.getDate())}-${pad(t.getHours())}${pad(t.getMinutes())}`;
  const name = `야장_${S.pack?.단지 || ''}_${S.device}_${stamp}.json`;
  // PC 크롬·엣지: 저장 위치·이름을 고르는 창 (누른 직후에 띄워야 해서 파일 만들기 전에 연다)
  let handle = null;
  if (window.showSaveFilePicker) {
    try { handle = await showSaveFilePicker({ suggestedName: name, types: [{ description: '야장 기록', accept: { 'application/json': ['.json'] } }] }); }
    catch (e) { if (e.name === 'AbortError') { toast('취소했습니다'); return; } }
  }
  toast('내보내는 중…', 60000);
  const photos = {};
  for (const r of S.records) for (const pid of r.photos || []) {
    const p = await DB.get('photos', pid);
    if (p) photos[pid] = await blobToDataURL(p.blob);
  }
  const data = { type: 'yajang-data', v: 1, 단지: S.pack?.단지 || '', device: S.device, exported: new Date().toISOString(),
    floors: S.pack ? Object.fromEntries(S.pack.dongs.map(d => [d.name, d.floors])) : {}, done: S.done,
    records: S.records.map(({ _autoCause, _autoNote, ...r }) => r), photos };
  const file = new File([JSON.stringify(data)], name, { type: 'application/json' });
  if (handle) {
    const w = await handle.createWritable(); await w.write(file); await w.close();
    toast('저장했습니다: ' + handle.name, 4000); return;
  }
  // 아이패드·갤럭시탭: 공유 창 (파일에 저장, 에어드롭, 카톡 등)
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); toast('내보냈습니다'); return; }
  } catch (e) { if (e.name === 'AbortError') { toast('취소했습니다'); return; } }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  toast('내보냈습니다: ' + name, 4000);
}

async function importData(file) {
  try {
    const d = JSON.parse(await file.text());
    if (d.type !== 'yajang-data') throw new Error('기록 파일이 아닙니다');
    for (const [id, u] of Object.entries(d.photos || {})) {
      const r = d.records.find(x => (x.photos || []).includes(id));
      await DB.put('photos', { id, recordId: r?.id, blob: await dataURLToBlob(u), taken: 0 });
    }
    for (const r of d.records) await DB.put('records', r);
    S.records = await DB.all('records');
    Object.assign(S.done, d.done || {}); await DB.put('kv', S.done, 'done');
    drawMarks(); closePanel(); toast(`기록 ${d.records.length}개를 넣었습니다`);
  } catch (e) { toast('불러오기 실패: ' + e.message, 6000); }
}

// ───────── 이벤트 연결 ─────────
function bindUI() {
  bindViewer();
  $('#dongSel').onchange = e => { closeEditor(); setDong(e.target.value); };
  $('#floorSel').onchange = e => { closeEditor(); setFloor(e.target.value); };
  $('#floorDoneBtn').onclick = () => dongObj() && !S.setup && toggleDone(S.floor);
  document.querySelectorAll('#top [data-view]').forEach(b => b.onclick = () => {
    if (b.dataset.view === 'menu') return openMenu();
    if (!dongObj() || S.setup) return toast(S.pack ? '동·층 붙이기를 먼저 끝내세요' : '도면을 먼저 불러오세요');
    closeEditor();
    b.dataset.view === 'list' ? openRecList() : openCheck();
  });
  $('#panelClose').onclick = closePanel;
  $('#edClose').onclick = closeEditor;
  $('#edDelete').onclick = async () => {
    const r = S.cur;
    if (!confirm(`NO-${pad(r.no)}을 지울까요? 사진도 같이 지워집니다.`)) return;
    S.cur = null; $('#editor').classList.add('hidden');
    await deleteRec(r); drawMarks(); toast('지웠습니다');
  };
  $('#edCopy').onclick = () => openCopy();
  $('#suPrev').onclick = () => setupGo(S.suN - 1);
  $('#suNext').onclick = () => setupGo(S.suN + 1);
  $('#suPage').onclick = async () => { const n = parseInt(normalize('photoNo', await askText('몇 쪽으로 갈까요?')), 10); if (n) setupGo(n); };
  $('#suAssign').onclick = setupAssign;
  $('#suDone').onclick = setupDone;
  // 위치 옮기기: NO 번호를 누르면 다음에 누른 곳으로 옮김

  const ths = document.querySelectorAll('#edRow th');
  ['floor', ...FIELD_ORDER].forEach((f, i) => { ths[i].onclick = () => S.cur && openList(f); });
  document.querySelectorAll('#edRow td').forEach((td, i) => { td.dataset.l = ths[i].textContent; }); // 핸드폰: 칸 위에 이름
  document.querySelectorAll('#edRow input').forEach(inp => {
    const f = inp.dataset.f;
    inp.readOnly = true;
    inp.addEventListener('click', () => { if (S.cur) openList(f); });
  });
  $('#dd').onclick = e => {
    const x = e.target.closest('[data-del]');
    if (x) { if (confirm(`'${x.dataset.del}'을(를) 목록에서 뺄까요?`)) removeListItem(S.field, x.dataset.del); return; }
    const el = e.target.closest('.ddi'); if (el) onListPick(el);
  };
  // 목록 밖을 누르면 닫기
  document.addEventListener('pointerdown', e => { if (!e.target.closest('#dd, #edRow')) closeList(); }, true);
  $('#camIn').onchange = async e => { for (const f of e.target.files) await addPhoto(f); e.target.value = ''; };
  $('#thumbs').onclick = async e => {
    const pid = e.target.dataset.pid;
    if (!pid || !confirm('이 사진을 지울까요?')) return;
    await DB.del('photos', pid);
    S.cur.photos = S.cur.photos.filter(x => x !== pid);
    await saveRec(S.cur); renderThumbs();
  };
  $('#packIn').onchange = e => { if (e.target.files.length) importPack([...e.target.files]); e.target.value = ''; };
  $('#dataIn').onchange = e => { if (e.target.files[0]) importData(e.target.files[0]); e.target.value = ''; };
}

init().catch(e => toast('시작 오류: ' + e.message, 8000));
