'use strict';
// 현장야장: 도면을 눌러 NO를 만들고 결함표 한 줄을 입력한다. 모든 데이터는 이 기기(IndexedDB)에만 저장된다.

const VERSION = '1.16.0';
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
const steps = (n, d = 0.1) => Array.from({ length: n }, (_, i) => ((i + 1) * d).toFixed(1)); // 0.1, 0.2 … (n개)
const CHIPS = {
  // 실제 결함표 39개에서 자주 쓴 것 (그 밖은 ＋ 목록에 추가 / 덧붙이기)
  detail: [['위치', ['계단실', 'PS실', 'EPS실', 'EV홀', '복도', '주차장', 'PIT', '대피공간', '옥상', '외벽']]],
  member: [['부재', ['벽체', '슬래브', '기둥', '보', '조적벽체', '블록벽체', '파라펫', '마감재']]],
  damage: [
    ['균열 (폭·길이)', ['균열', '수직균열', '수평균열', '경사균열', '수직/수평균열', '망상균열', '이질부위 균열']],
    ['콘크리트 (면적)', ['콘크리트 박리', '콘크리트 박락', '콘크리트 박리/박락', '철근노출', '철근노출/부식']],
    ['누수 (면적)', ['누수', '누수흔적', '누수/백태', '누수흔적/백태']],
    ['마감재 (면적)', ['도장 박리', '도장 박리/박락']],
  ],
  width: [['폭(㎜)', ['-', ...steps(15)]]],   // 0.1 ~ 1.5
  length: [['길이(m)', ['-', ...steps(25)]]], // 0.1 ~ 2.5
  area: [['면적 — 가로(m)를 고르면 세로(m)를 고름', ['-', ...steps(25)]]], // 가로×세로(0.1~2.5) → ㎡로 넣음
  count: [['개소', ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '12', '15', '20']]],
  progress: [['진행여부', ['신규', '정지', '진행', '보수']]],
  cause: [['원인', ['조인트', '우수유입', '철근부식', '노후화', '건조수축', '온도변화', '시공불량', '외력충격', '배관누수', '방수불량']]],
  note: [['비고', ['구조체', '비구조체']]],
};
const MULTI = new Set(['damage', 'cause']); // 여러 개 고르기 가능 (", "로 잇는다)
const CRACK = new Set(CHIPS.damage[0][1]);
const NONSTRUCT = new Set(['조적벽체', '블록벽체', '파라펫', '마감재', '바닥 마감재', '천장 마감재', '슬래브+벽체']); // 뒤 셋은 옛 기록·추가 항목용
const CAUSE_OF = d => CRACK.has(d) ? '조인트' : d.startsWith('누수') ? '우수유입'
  : d.startsWith('철근') || d.includes('철근노출') ? '철근부식' : '노후화';
const FIELD_ORDER = ['detail', 'member', 'damage', 'width', 'length', 'area', 'count', 'progress', 'cause', 'note'];

// 손글씨 약어 → 결함표 용어
const ABBR = {
  damage: [[/V\s*\+\s*H(\s*[·.\s]?\s*C)?/gi, '수직/수평균열'], [/H\s*[·.\s]?\s*C/gi, '수평균열'], [/V\s*[·.\s]?\s*C/gi, '수직균열'],
    [/누흔\s*\+\s*백태/g, '누수흔적/백태'], [/누흔/g, '누수흔적'], [/박리\s*\+\s*박락/g, '박리/박락']],
  member: [[/^W$/i, '벽체'], [/^S$/i, '슬래브'], [/^C$/i, '기둥'], [/^B$/i, '보']],
};
const NUMERIC = new Set(['width', 'length', 'area', 'count']);
function normalize(f, v) {
  v = (v || '').trim();
  for (const [re, to] of ABBR[f] || []) v = v.replace(re, to);
  if (f === 'floor') v = expandFloors(v)[0] || '';
  if (NUMERIC.has(f)) v = v.replace(/[，,]/g, '.').replace(/[０-９．]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/\s/g, '');
  return v;
}

// ───────── 상태 ─────────
const S = {
  pack: null,          // {단지, pdf: 파일 이름}
  records: [],         // {id, dong, no, page:'p12', u, v, floor(선택), 결함표 칸들, photos}
  dong: null,          // [동 시작]한 동 (끝내면 null)
  page: null,          // 보고 있는 PDF 쪽 'p12'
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
const recsOf = dong => S.records.filter(r => r.dong === dong).sort((a, b) => a.no - b.no);
const dongRecs = () => recsOf(S.dong);
const saveState = () => DB.put('kv', { dong: S.dong, page: S.page, cur: S.cur?.id || null }, 'state');
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const bld = d => /^\d+$/.test(d) ? d + '동' : d; // '101' → 101동, '본관'·'A동'·'전체'는 그대로
const shown = (r, f) => f === 'area' && r.areaWH && r.area ? `${r.area} (${r.areaWH})` : (r[f] ?? ''); // 칸에 보이는 글자
const noLabel = r => `NO-${pad(r.no)}` + (r.floor ? `(${esc(shortName(r.floor))})` : '');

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
  S.custom = await DB.get('kv', 'custom') || {}; // 사용자가 목록에 추가한 항목 {칸: [값]}
  S.device = await DB.get('kv', 'device') || '';
  S.exported = await DB.get('kv', 'exported') || 0;
  S.trash = await DB.get('kv', 'trash') || null;
  S.ptrash = await DB.get('kv', 'ptrash') || null;
  S.opt = { wake: true, cam: false, wheel: false, ...(await DB.get('kv', 'opt') || {}) }; // 화면 켜 두기 · 새 NO에서 바로 카메라
  const st = await DB.get('kv', 'state') || {};
  bindUI();
  S.dong = st.dong || null;
  updateTop();
  wake();
  if (!S.pack?.pdf) { showEmpty(true); if (!S.device) openMenu(); return; }
  await goPage(st.page ? +st.page.slice(1) : 1);
  const open = st.cur && S.records.find(r => r.id === st.cur); // 카메라 쓰는 동안 아이폰이 앱을 닫았다 열어도 입력창 그대로
  if (open) { await showRec(open); toast(`${noLabel(open)} 입력 중이던 것을 다시 열었습니다. 사진이 없으면 다시 찍으세요`, 5000); }
  if (!S.device) openMenu();
}

function showEmpty(on) {
  $('#empty').classList.toggle('hidden', !on);
  $('#board').classList.toggle('hidden', on);
  $('#hint').classList.toggle('hidden', on);
}

// 5. [시작]한 동안만 화면 켜 둠. 3분 안 만지면 풀어서 폰이 평소처럼 꺼지게 (배터리). 앱을 내리면 폰이 알아서 풂
async function wake() {
  clearTimeout(wake.t);
  const want = S.opt?.wake && S.dong && document.visibilityState === 'visible' && 'wakeLock' in navigator;
  if (!want) { wake.lock?.release().catch(() => {}); wake.lock = null; return; }
  if (!wake.lock || wake.lock.released) wake.lock = await navigator.wakeLock.request('screen').catch(() => null);
  wake.t = setTimeout(() => { wake.lock?.release().catch(() => {}); wake.lock = null; }, 180000);
}

function updateTop() {
  const b = $('#dongBtn');
  b.textContent = S.dong ? `${bld(S.dong)} · 끝내기` : '시작';
  b.classList.toggle('on', !!S.dong);
  wake();
}

// 그리는 동안 ▶를 여러 번 눌러도 동시에 여러 쪽을 그리지 않음 (아이폰 메모리). 마지막에 고른 쪽 하나만 그림
async function goPage(n) {
  // 이미 열렸으면 기다리지 않음 → 연타한 쪽 수가 바로 쌓임
  if (!pdfDoc && !(await openPdf())) { toast(`메뉴 → 도면 불러오기에서 PDF${S.pack?.pdf ? `(${S.pack.pdf})` : ''}를 고르세요`, 6000); return; }
  S.want = Math.min(pdfDoc.numPages, Math.max(1, n || 1));
  $('#pgNo').textContent = `${S.want} / ${pdfDoc.numPages}쪽`;
  if (S.loading) return S.loading;
  S.loading = (async () => {
    while (S.page !== 'p' + S.want) {
      const w = S.want;
      if (!(await loadPage('p' + w)) && S.want === w) break; // 못 그리면 멈춤
    }
    S.loading = null;
    if (S.page) $('#pgNo').textContent = `${S.page.slice(1)} / ${pdfDoc.numPages}쪽`;
    saveState();
    drawMarks();
  })();
  return S.loading;
}
const curPage = () => S.want || +(S.page || 'p1').slice(1);

async function loadPage(page) {
  const blob = await pdfPage(+page.slice(1));
  if (!blob) return false;
  S.page = page;
  if (S.img.url) URL.revokeObjectURL(S.img.url);
  S.img.url = URL.createObjectURL(blob);
  const img = $('#plan');
  $('#sharp').style.display = 'none';
  await new Promise(res => { img.onload = res; img.onerror = res; img.src = S.img.url; });
  S.img.w = img.naturalWidth; S.img.h = img.naturalHeight;
  $('#board').style.width = S.img.w + 'px'; $('#board').style.height = S.img.h + 'px';
  showEmpty(false);
  fit();
  sharpen();
  return true;
}

// [동 시작] → 동 이름만. [○○동 · 끝내기] → 사진 없는 NO를 보여 주고 닫는다
async function startDong() {
  if (!S.pack?.pdf) { toast('메뉴 → 도면 불러오기에서 건축도면 PDF를 먼저 고르세요', 4000); return; }
  // 숫자만 쓰면 'NNN동'으로 봄 ('101동'→'101'), 글자가 있으면 그대로 (본관·체육관·A동). 결함표는 건물마다 따로 만들어짐
  let dong = normalize('', await askText('시작할 건물 (예: 101동, 본관) — 건물이 하나면 비워 두고 넣기', '')).replace(/^(\d+)\s*동$/, '$1');
  if (!dong) {
    if (!confirm('건물 이름 없이 시작할까요?\n건물이 하나인 현장이면 "전체"로 NO를 이어서 매기고 결함표도 하나만 만듭니다.')) return;
    dong = '전체';
  }
  S.dong = dong; saveState(); updateTop(); drawMarks();
  const n = recsOf(dong).length;
  toast(n ? `${bld(dong)} 이어서 — 지금 NO ${n}개` : `${bld(dong)} 시작 — 도면을 누르면 NO-01`, 3000);
}

function endDong() {
  const rs = dongRecs(), bad = rs.filter(r => missing(r).length);
  openPanel(`${bld(S.dong)} 끝내기`, `
    <p>NO ${rs.length}개${rs.length ? ` (NO-01 ~ NO-${pad(rs.at(-1).no)})` : ''}. 끝낸 뒤에도 [시작]에 같은 건물을 쓰면 이어서 할 수 있습니다.</p>
    <h3>확인할 것</h3>
    <ul class="warnlist">${bad.length ? bad.map(r => `<li><a href="#" data-id="${r.id}">${noLabel(r)}</a>: ${missing(r).join(', ')} 없음</li>`).join('') : '<li>빈칸 있는 NO 없음</li>'}</ul>
    ${(np => np.length ? `<p>사진 없는 NO ${np.length}개 (결함표 사진번호 '-'): ${np.map(r => `<a href="#" data-id="${r.id}">${noLabel(r)}</a>`).join(', ')}</p>` : '')(rs.filter(r => !r.copy && !(r.photos || []).length))}
    <p style="margin-top:18px"><button id="endExport" class="primary">내보내고 끝내기</button> <button id="endGo">그냥 끝내기</button></p>
    <p>내보내기: 공유 창에서 카카오톡 '나와의 채팅'·파일(iCloud Drive) 등을 고르면 PC에서 받습니다.</p>`);
  $('#panelBody').onclick = async e => {
    const a = e.target.closest('a[data-id]');
    if (a) { e.preventDefault(); closePanel(); await showRec(S.records.find(x => x.id === a.dataset.id)); return; }
    if (e.target.id === 'endExport' && !(await exportData(S.dong))) return; // 취소하면 안 끝냄
    if (e.target.id === 'endGo' || e.target.id === 'endExport') { const d = S.dong; S.dong = null; saveState(); updateTop(); drawMarks(); closePanel(); toast(`${bld(d)}을 끝냈습니다${sinceExport() ? ` · 내보낸 뒤 바뀐 NO ${sinceExport()}개 — 메뉴에서 내보내세요` : ''}`, 5000); }
  };
}

async function showRec(r) {
  if (r.page && r.page !== S.page) await goPage(+r.page.slice(1));
  centerOn(r.u, r.v);
  openEditor(r);
}

// ───────── PDF 도면 ─────────
const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
// shortcut: 아이폰 메모리 한도는 실제 기기로 안 재 봄(추정), 큰 PDF에서 꺼지면 더 줄이기
const PDF_W = IOS ? 3072 : 4096, PDF_PX = IOS ? 10e6 : 16e6, PDF_CACHE = IOS ? 2 : 4;
const pdfCache = new Map(); // 쪽 번호 → 그린 그림. 최근 4장만
let pdfDoc = null;
async function openPdf() {
  if (pdfDoc) return pdfDoc;
  const file = await DB.get('kv', 'pdf');
  if (!file) return null;
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';
  // 230MB PDF도 통째로 메모리에 올리지 않게 저장된 파일에서 필요한 조각만 읽음 (pdf.js 부분 읽기)
  const head = new Uint8Array(await file.slice(0, Math.min(file.size, 1 << 20)).arrayBuffer());
  const tr = new pdfjsLib.PDFDataRangeTransport(file.size, head);
  tr.requestDataRange = (b, e) => file.slice(b, e).arrayBuffer().then(buf => tr.onDataRange(b, new Uint8Array(buf)));
  return (pdfDoc = await pdfjsLib.getDocument({ range: tr, rangeChunkSize: 1 << 18, disableAutoFetch: true, disableStream: true }).promise);
}
const pageKey = n => `${S.pack?.pdf}|${S.pack?.size || ''}|${n}`;
async function pdfPage(n) {
  if (pdfCache.has(n)) return pdfCache.get(n);
  if (!(await openPdf())) { toast(`메뉴 → 도면 불러오기에서 PDF(${S.pack.pdf})를 고르세요`, 6000); return null; }
  if (n > pdfDoc.numPages) { toast(`PDF에 ${n}쪽이 없습니다 (전체 ${pdfDoc.numPages}쪽)`, 6000); return null; }
  const saved = await DB.get('pages', pageKey(n)).catch(() => null); // 한 번 그린 쪽은 다시 안 그림
  if (saved) { pdfCache.set(n, saved); if (pdfCache.size > PDF_CACHE) pdfCache.delete(pdfCache.keys().next().value); return saved; }
  toast('도면 그리는 중… (쪽마다 처음 한 번만)', 60000);
  try { return await renderPage(n); }
  catch (e) { toast(`${n}쪽을 그리지 못했습니다: ${e.message || e}`, 6000); return null; }
}
async function renderPage(n) {
  const page = await pdfDoc.getPage(n);
  const v1 = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: Math.min(PDF_W / v1.width, Math.sqrt(PDF_PX / (v1.width * v1.height))) });
  const c = document.createElement('canvas');
  c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  page.cleanup();
  const blob = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.85)); // PNG보다 작아 저장·메모리 덜 씀
  c.width = c.height = 0; // 아이패드 캔버스 메모리 바로 돌려주기
  if (!blob) throw new Error('그림 만들기 실패 (메모리 부족 추정)');
  DB.put('pages', blob, pageKey(n)).catch(() => {});
  pdfCache.set(n, blob);
  if (pdfCache.size > PDF_CACHE) pdfCache.delete(pdfCache.keys().next().value);
  $('#toast').classList.add('hidden');
  return blob;
}

// '22층' → '지상22층', '기준층(2~5층)'·'2~5층' → 여러 층, 'B1' → '지하1층' (PC 야장도구 expand_frame과 같은 결과)
function expandFloors(t) {
  const out = [];
  for (const tok of t.split(/[,，]/).map(s => s.trim()).filter(Boolean)) {
    let m;
    if ((m = tok.match(/^(?:기준층)?\(?(\d+)\s*~\s*(\d+)층?\)?$/))) {
      for (let n = Math.max(+m[1], +m[2]); n >= Math.min(+m[1], +m[2]); n--) out.push(`지상${n}층`);
    } else if ((m = tok.match(/^(\d+)(?:F|층)?$/i))) out.push(`지상${m[1]}층`); // PC floor_label과 같은 규칙
    else if ((m = tok.match(/^B(\d+)(?:F|층)?$/i))) out.push(`지하${m[1]}층`);
    else if ((m = tok.match(/^PH(\d+)(?:F|층)?$/i))) out.push(`옥탑${m[1]}층`);
    else out.push({ RF: '지붕층', PHRF: '옥탑지붕' }[tok.toUpperCase()] || tok);
  }
  return [...new Set(out)];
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
  if (on) { $('#board').classList.add('moving'); clearTimeout(sharpen.t); sharpen.task?.cancel(); }
  else { moving.t = setTimeout(() => $('#board').classList.remove('moving'), 150); sharpen(); }
}
// 확대하면 화면에 보이는 부분만 PDF에서 화면 해상도로 다시 그려 겹친다 (저장된 그림은 쪽 전체라 확대하면 흐림)
function sharpen() {
  clearTimeout(sharpen.t);
  sharpen.t = setTimeout(async () => {
    const cv = $('#sharp'), n = +(S.page || '').slice(1), v = S.view;
    sharpen.task?.cancel();
    const k = v.s * Math.min(devicePixelRatio || 1, 3); // 저장 그림 1px이 화면 몇 픽셀인지
    if (!n || k <= 1.1 || !(await openPdf())) { cv.style.display = 'none'; return; }
    const r = $('#viewer').getBoundingClientRect();
    const x0 = Math.max(0, -v.x / v.s), y0 = Math.max(0, -v.y / v.s);
    const x1 = Math.min(S.img.w, (r.width - v.x) / v.s), y1 = Math.min(S.img.h, (r.height - v.y) / v.s);
    if (x1 <= x0 || y1 <= y0) return;
    const page = await pdfDoc.getPage(n);
    const base = S.img.w / page.getViewport({ scale: 1 }).width;
    const c = document.createElement('canvas');
    c.width = Math.ceil((x1 - x0) * k); c.height = Math.ceil((y1 - y0) * k);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    const task = sharpen.task = page.render({ canvasContext: ctx, viewport: page.getViewport({ scale: base * k, offsetX: -x0 * k, offsetY: -y0 * k }) });
    try { await task.promise; } catch { c.width = c.height = 0; return; } // 다시 움직여서 취소됨
    if (S.page !== 'p' + n) { c.width = c.height = 0; return; }
    cv.width = c.width; cv.height = c.height; cv.getContext('2d').drawImage(c, 0, 0);
    c.width = c.height = 0;
    Object.assign(cv.style, { display: 'block', left: x0 + 'px', top: y0 + 'px', width: (x1 - x0) + 'px', height: (y1 - y0) + 'px' });
  }, 250);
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
  if (u < 0 || v < 0 || u > 1000 || v > 1000) return;
  if (mk) { openRecFromMark(mk.dataset.ids.split(',')); return; }
  if (S.cur) { closeEditor(); return; } // 편집 중이면 닫기만
  if (!S.dong) { toast('위 [시작]을 먼저 누르세요'); return; }
  const bad = dongRecs().find(x => missing(x).length); // 앞 NO를 다 채워야 새 NO
  if (bad) { toast(`${noLabel(bad)} 먼저 채우세요: ${missing(bad).join(', ')}`, 4000); showRec(bad); return; }
  if (S.opt.cam) $('#camIn').click(); // shortcut: 사진은 고른 뒤 S.cur(곧 만들어질 NO)에 들어감
  newRec(u, v);
}

// ───────── 표시 ─────────
function drawMarks() {
  const box = $('#marks');
  box.innerHTML = '';
  if (!S.page) return;
  const groups = new Map();
  for (const r of S.records) {
    if (r.page !== S.page) continue;
    const k = r.dong + '|' + r.u.toFixed(0) + ',' + r.v.toFixed(0);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  for (const rs of groups.values()) {
    rs.sort((a, b) => a.no - b.no);
    const mine = rs[0].dong === S.dong;
    const el = document.createElement('div');
    el.className = 'mk' + (mine ? '' : ' other') + (S.cur && rs.includes(S.cur) ? ' sel' : '');
    el.style.left = rs[0].u / 1000 * S.img.w + 'px';
    el.style.top = rs[0].v / 1000 * S.img.h + 'px';
    el.style.transform = 'scale(var(--inv))'; el.style.transformOrigin = '0 0';
    el.dataset.ids = rs.map(r => r.id).join(',');
    const lb = (mine ? '' : `${esc(bld(rs[0].dong))} `) + noLabel(rs[0]) + (rs.length > 1 ? ` <i>+${rs.length - 1}</i>` : '');
    el.innerHTML = `<div class="dot"></div><div class="lb">${lb}</div>`;
    box.appendChild(el);
  }
}

// ───────── 기록 ─────────
function saveRec(r) {
  r.updated = Date.now();
  return DB.put('records', r).catch(e => toast('저장 실패: ' + e.message, 5000));
}


// 3. 층 한 칸 위·아래 (지상1층 아래는 지하1층)
function stepFloor(d) {
  const r = S.cur, f = r?.floor || '';
  let m, n;
  if ((m = f.match(/^지상(\d+)층$/))) n = +m[1] + d;
  else if ((m = f.match(/^지하(\d+)층$/))) n = -m[1] + d;
  else { toast(f ? `${f}은 ▲▼로 못 바꿉니다. 층 칸을 누르세요` : '층 칸을 먼저 고르세요'); return; }
  if (n === 0) n = d > 0 ? 1 : -1;
  setField('floor', n > 0 ? `지상${n}층` : `지하${-n}층`);
}

// 2. 최근에 쓴 조합 (상세위치·부재·손상·폭) — 한 번 누르면 네 칸이 같이 들어감
function recentCombos() {
  const seen = new Set(), out = [];
  for (const r of [...S.records].sort((a, b) => b.updated - a.updated)) {
    if (r === S.cur || !r.detail || !r.member || !r.damage) continue;
    const c = { detail: r.detail, member: r.member, damage: r.damage, width: r.width || '' }, k = JSON.stringify(c);
    if (!seen.has(k)) { seen.add(k); out.push(c); }
    if (out.length >= 4) break;
  }
  return out;
}
function renderCombos() {
  S.combos = recentCombos();
  $('#combos').innerHTML = S.combos.map((c, i) => `<button data-i="${i}">${esc([c.detail, c.member, c.damage, c.width && c.width !== '-' ? c.width + '㎜' : ''].filter(Boolean).join(' · '))}</button>`).join('');
  $('#combos').classList.toggle('hidden', !S.combos.length);
}

async function newRec(u, v, base) {
  const dong = base?.dong || S.dong;
  const no = Math.max(0, ...S.records.filter(r => r.dong === dong).map(r => r.no)) + 1;
  // 새 NO는 이 동 마지막 NO의 부재·손상·원인·진행·비고를 이어받음 (층·상세위치는 같은 쪽일 때만 — 다른 층 도면이면 틀린 층이 그대로 통과되므로).
  // 개소는 늘 1, 규모·사진은 결함마다 달라 비워 둠. 자동으로 채운 원인·비고는 자동 표시도 넘겨 손상을 바꾸면 다시 자동으로 바뀜
  const prev = base ? null : recsOf(dong).at(-1);
  const keepKeys = ['member', 'damage', 'cause', 'progress', 'note', '_autoCause', '_autoNote', ...(prev?.page === S.page ? ['floor', 'detail'] : [])];
  const keep = prev ? Object.fromEntries(keepKeys.filter(k => prev[k] !== undefined).map(k => [k, prev[k]])) : {};
  const r = Object.assign({
    detail: '', member: '', damage: '', width: '', length: '', area: '',
    count: '1', progress: '정지', cause: '', note: '', photos: [], floor: '',
  }, keep, base || {}, {
    id: uid(), dong, no, page: base?.page || S.page, u, v,
    device: S.device, created: Date.now(), updated: Date.now(),
  });
  S.records.push(r);
  await saveRec(r);
  drawMarks();
  if (!base) openEditor(r);
  return r;
}

async function deleteRec(r) {
  const photos = [];
  for (const pid of r.photos || []) { const p = await DB.get('photos', pid); if (p) photos.push(p); await DB.del('photos', pid); }
  S.trash = { rec: r, photos }; await DB.put('kv', S.trash, 'trash'); // 마지막 하나만 (메뉴 → 되살리기)
  await DB.del('records', r.id);
  S.records = S.records.filter(x => x !== r);
  for (const x of recsOf(r.dong).filter(x => x.no > r.no)) { x.no--; await saveRec(x); } // 뒤 번호 당김 (결함표 번호가 빈틈없이)
}

async function undelete() {
  const { rec, photos } = S.trash;
  for (const x of recsOf(rec.dong).filter(x => x.no >= rec.no).reverse()) { x.no++; await saveRec(x); } // 원래 번호 자리로 (뒤 번호 한 칸씩 밂)
  for (const p of photos) await DB.put('photos', p);
  S.records.push(rec); await saveRec(rec);
  S.trash = null; await DB.del('kv', 'trash');
  drawMarks(); toast(`${bld(rec.dong)} ${noLabel(rec)} 되살렸습니다`);
}

function openRecFromMark(ids) {
  const rs = ids.map(id => S.records.find(r => r.id === id)).filter(Boolean);
  openEditor(rs.find(x => x.dong === S.dong) || rs[0]);
}

// ───────── 결함표 한 줄 편집 ─────────
function openEditor(r) {
  S.cur = r;
  $('#editor').classList.remove('hidden');
  $('#edNo').innerHTML = `${esc(bld(r.dong))} ${noLabel(r)}`;
  for (const inp of document.querySelectorAll('#edRow input')) inp.value = shown(r, inp.dataset.f);
  closeList();
  renderThumbs();
  renderCombos();
  drawMarks();
  saveState();
}

async function closeEditor() {
  const r = S.cur;
  if (!r) return;
  document.activeElement?.blur();
  closeList();
  S.cur = null;
  $('#editor').classList.add('hidden');
  saveState();
  await saveRec(r); // 결함표는 따로 쓰므로 빈 NO도 남긴다 (지우기는 [삭제])
  drawMarks();
}

function setField(f, v, auto) {
  const r = S.cur;
  r[f] = v;
  if (f === 'area') r.areaWH = ''; // 가로×세로로 고르면 onListPick이 다시 채움
  const inp = document.querySelector(`#edRow input[data-f="${f}"]`);
  if (inp && inp.value !== shown(r, f)) inp.value = shown(r, f);
  if (f === 'floor') { $('#edNo').innerHTML = `${esc(bld(r.dong))} ${noLabel(r)}`; drawMarks(); }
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
    const used = [...new Set(recsOf(r.dong).map(x => x.floor).filter(Boolean))];
    return [['이 동에서 쓴 층', used], ['추가한 층', (S.custom.floor || []).filter(x => !used.includes(x)), true]];
  }
  if (f === 'area' && S.areaW) return [[`세로(m) — 가로 ${S.areaW}m × ?`, steps(25)]];
  return [...(CHIPS[f] || []), ['추가한 항목', S.custom[f] || [], true]];
}

// ＋ 목록에 추가: 이 패드에 저장해 다음부터 목록에 계속 나온다
async function addListItem(f) {
  const v = normalize(f, await askText('목록에 추가'));
  if (!v) { openList(f, S.append); return; }
  const all = listGroups(f).flatMap(g => g[1]);
  if (!all.includes(v)) { S.custom[f] = [...(S.custom[f] || []), v]; await DB.put('kv', S.custom, 'custom'); }
  onListPick({ dataset: { v } });
}

async function removeListItem(f, v) {
  {
    S.custom[f] = (S.custom[f] || []).filter(x => x !== v);
    await DB.put('kv', S.custom, 'custom');
  }
  openList(f, S.append);
}

function openList(f, append) {
  const r = S.cur, dd = $('#dd');
  S.field = f; S.append = !!append;
  document.querySelectorAll('#edRow th, #edRow td').forEach((c, i) => c.classList.toggle('on', ['floor', ...FIELD_ORDER][i % 11] === f));
  const [aw, ah] = (r.areaWH || '').split('×');
  const cur = f === 'area' && r.areaWH ? [S.areaW ? (S.areaW === aw ? ah : '') : aw] : S.areaW ? [] : (r[f] || '').split(/\s*,\s*/);
  const wheelable = WHEEL.includes(f) && !append && !S.areaW;
  if (wheelable && S.opt.wheel) return showList(f, wheelHtml(f), 'wheel');
  let html = append ? `<div class="ddcap">덧붙일 것 고르기 · 지금: ${esc(r[f])}</div>` : '';
  for (const [cap, list, mine] of listGroups(f)) {
    if (!list.length) continue;
    html += `<div class="ddcap">${cap}</div>` + list.map(v => `<div class="ddi${cur.includes(v) ? ' on' : ''}" data-v="${esc(v)}">${esc(v)}${
      mine ? `<span class="ddx" data-del="${esc(v)}" aria-label="목록에서 빼기">✕</span>` : ''}</div>`).join('');
  }
  html += `<div class="ddi act" data-act="add">＋ 목록에 추가</div>`;
  if (MULTI.has(f) && r[f] && !append) html += `<div class="ddi act" data-act="append">＋ 다른 것 덧붙이기</div>`;
  if (wheelable) html += `<div class="ddi act" data-act="mode">⟳ 숫자 바퀴로 바꾸기</div>`;
  html += `<div class="ddi act" data-act="write">✎ 직접 쓰기</div><div class="ddi act" data-act="clear">지우기</div>`;
  showList(f, html, ['width', 'length', 'area', 'count'].includes(f) ? 'grid' : ''); // 4. 숫자는 5열 버튼 판 (스크롤 없이)
}
function showList(f, html, kind) {
  const dd = $('#dd');
  dd.innerHTML = html;
  dd.classList.toggle('grid', kind === 'grid'); dd.classList.toggle('wheel', kind === 'wheel');
  dd.style.width = kind ? `min(340px, calc(100vw - 8px))` : '';
  dd.classList.remove('hidden'); // 숨긴 채로는 폭이 0이라 오른쪽 칸에서 목록이 화면 밖으로 잘림
  // 누른 칸 바로 아래(공간이 없으면 위)에 펼친다
  const c = document.querySelector(`#edRow input[data-f="${f}"]`).getBoundingClientRect();
  const below = innerHeight - c.bottom - 8, above = c.top - 70;
  dd.style.left = Math.max(4, Math.min(c.left, innerWidth - dd.offsetWidth - 4)) + 'px';
  if (below >= 260 || below >= above) { dd.style.top = c.bottom + 'px'; dd.style.bottom = ''; dd.style.maxHeight = below + 'px'; }
  else { dd.style.top = ''; dd.style.bottom = (innerHeight - c.top) + 'px'; dd.style.maxHeight = above + 'px'; }
  const on = dd.querySelector('.ddi.on');
  dd.scrollTop = on ? on.offsetTop - dd.clientHeight / 2 + 24 : 0;
  if (kind === 'wheel') wheelInit();
}

// 숫자 바퀴: 0~9가 끝없이 돌아가는 자리 2개(면적은 가로·세로 4개). 지금 값, 없으면 지난 NO 값에서 시작
const WHEEL = ['width', 'length', 'area'], WH = 44, REP = 21; // 칸 높이, 0~9 반복 횟수
function lastVal(k) {
  const r = S.cur, prev = S.records.filter(x => x !== r && x.dong === r.dong && x[k]).sort((a, b) => (b.updated || 0) - (a.updated || 0))[0];
  return prev ? prev[k] : '';
}
function digits(t) { // '0.25' → [0, 3], 'abc' → [0, 0]
  const n = Math.min(9.9, Math.round(parseFloat(t) * 10) / 10 || 0);
  return [Math.floor(n), Math.round(n * 10) % 10];
}
function wheelHtml(f) {
  const r = S.cur, col = d => `<div class="wc" data-d="${d}">${Array.from({ length: 10 * REP }, (_, i) => `<div>${i % 10}</div>`).join('')}</div>`;
  const pair = t => { const [a, b] = digits(t); return `${col(a)}<span class="wdot">.</span>${col(b)}`; };
  let body, from;
  if (f === 'area') {
    const wh = r.areaWH || lastVal('areaWH'); from = r.areaWH ? '' : wh ? ' · 지난 NO 값에서 시작' : '';
    const [w, h] = (wh || '0×0').split('×');
    body = `${pair(w)}<span class="wdot">×</span>${pair(h)}`;
  } else {
    const t = r[f] || lastVal(f); from = r[f] ? '' : t ? ' · 지난 NO 값에서 시작' : '';
    body = pair(t);
  }
  return `<div class="ddcap">${{ width: '폭(㎜)', length: '길이(m)', area: '면적 가로×세로(m)' }[f]} — 굴려서 고르기${from}</div>
    <div class="whl">${body}</div><div class="wout" id="wOut"></div>
    <div class="ddi act wok" data-act="wheelOk">넣기</div><div class="ddi act" data-act="mode">▦ 버튼판으로 바꾸기</div>
    <div class="ddi act" data-act="write">✎ 직접 쓰기</div><div class="ddi act" data-act="clear">지우기</div>`;
}
const wheelVals = () => [...document.querySelectorAll('#dd .wc')].map(c => Math.round(c.scrollTop / WH) % 10);
function wheelOut() {
  const d = wheelVals(), w = `${d[0]}.${d[1]}`;
  $('#wOut').textContent = d.length > 2 ? `= ${Math.round(w * `${d[2]}.${d[3]}` * 100) / 100}㎡` : `${w}${S.field === 'width' ? '㎜' : 'm'}`;
}
function wheelInit() {
  const mid = Math.floor(REP / 2) * 10;
  document.querySelectorAll('#dd .wc').forEach(c => {
    c.scrollTop = (mid + +c.dataset.d) * WH;
    c.addEventListener('scroll', () => {
      clearTimeout(c.t);
      c.t = setTimeout(() => { // 끝 가까이 가면 같은 숫자의 가운데 칸으로 몰래 옮겨 끝없이 돌게
        const i = Math.round(c.scrollTop / WH);
        if (i < 30 || i > 10 * REP - 30) c.scrollTop = (mid + i % 10) * WH;
        wheelOut();
      }, 120);
    }, { passive: true });
  });
  wheelOut();
}
function setArea(w, h) {
  const r = S.cur, a = String(Math.round(w * h * 100) / 100), wh = `${w}×${h}`;
  closeList(); setField('area', a); r.areaWH = wh; saveRec(r);
  $('#edRow input[data-f="area"]').value = shown(r, 'area'); toast(`면적 ${a}㎡ (${wh})`, 1500); nextEmpty('area');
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
    inp.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) done(inp.value.trim()); }; // 한글 조합 중 엔터 무시
  });
}

function closeList() {
  S.areaW = null; // 면적 가로만 고르고 닫으면 버림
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
  if (act === 'mode') { S.opt.wheel = !S.opt.wheel; DB.put('kv', S.opt, 'opt'); openList(f); return; } // 고른 방식은 다음에도 그대로
  if (act === 'wheelOk') {
    const d = wheelVals(), w = `${d[0]}.${d[1]}`;
    if (f === 'area') { const h = `${d[2]}.${d[3]}`; if (+w && +h) setArea(w, h); else { setField(f, ''); closeList(); } return; }
    setField(f, +w ? w : ''); closeList(); nextEmpty(f); return; // 0.0은 비움
  }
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
  if (f === 'area' && v !== '-' && !S.append) { // 가로 → 세로 → 두 값을 곱한 ㎡ (결함표 H열은 ㎡ 숫자)
    if (!S.areaW && (CHIPS.area[0][1].includes(v))) { S.areaW = v; openList('area'); return; }
    if (S.areaW) { setArea(S.areaW, v); return; }
  }
  if (S.append) {
    const list = r[f].split(/\s*,\s*/).filter(Boolean);
    if (!list.includes(v)) list.push(v);
    setField(f, list.join(', '));
  } else setField(f, v);
  closeList();
  if (!S.append) nextEmpty(f);
}
// 1. 하나 고르면 다음 빈칸 목록을 바로 엶 (다 찼으면 안 엶)
function nextEmpty(f) {
  const r = S.cur; if (!r) return;
  const order = ['floor', ...FIELD_ORDER];
  const n = order.slice(order.indexOf(f) + 1).find(k => !r[k]);
  if (n) setTimeout(() => S.cur === r && openList(n), 120);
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
  let blob;
  try { blob = await shrinkPhoto(file); if (!blob) throw new Error('줄이기 실패'); }
  catch (e) { toast('사진을 넣지 못했습니다 (다시 찍어 보세요): ' + (e.message || '읽기 실패'), 5000); return; }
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

// ───────── 같은 자리에 복사 (다른 층 같은 결함) ─────────
async function openCopy() {
  const r = S.cur;
  const t = await askText(`${noLabel(r)} 같은 자리에 복사 — 층을 쉼표로 (예: 21층,20층) 또는 개수 (예: 3)`);
  if (!t) return;
  const floors = /^\d+$/.test(t.trim()) ? Array(+t.trim()).fill('') : expandFloors(t);
  const base = { dong: r.dong, page: r.page, copy: true };
  for (const k of ['detail', 'member', 'damage', 'width', 'length', 'area', 'areaWH', 'count', 'progress', 'cause', 'note']) base[k] = r[k];
  for (const floor of floors) await newRec(r.u, r.v, { ...base, floor });
  drawMarks(); toast(`${floors.length}개 복사했습니다`);
}

// ───────── 목록 / 점검 / 메뉴 ─────────
function openPanel(title, html) {
  $('#panelTitle').textContent = title;
  $('#panelBody').innerHTML = html;
  $('#panelBody').onclick = null;
  $('#panel').classList.remove('hidden');
}
function closePanel() { $('#panel').classList.add('hidden'); }

// 비고만 빼고 다 채워야 한다 (쓸 게 없으면 '-'). 같은 자리 복사본은 사진 없어도 됨 (결함표 M열 '-')
const missing = r => {
  const m = [['floor', '층'], ['detail', '상세위치'], ['member', '부재'], ['damage', '손상내용']].filter(([k]) => !r[k]).map(x => x[1]);
  if (![r.width, r.length, r.area].some(x => x && x !== '-')) m.push('규모');
  for (const [k, n] of [['count', '개소'], ['progress', '진행'], ['cause', '원인']]) if (!r[k]) m.push(n);
  return m;
};

function openRecList() {
  const dong = S.dong || (S.records.length ? S.records.reduce((a, b) => (a.created > b.created ? a : b)).dong : '');
  const rs = recsOf(dong);
  openPanel(`${bld(dong)} NO 목록 (${rs.length}개)`, `<table><thead><tr><th>NO</th><th>쪽</th><th>층</th><th>손상내용</th><th>규모</th><th>사진</th></tr></thead><tbody>${
    rs.map(r => `<tr class="click${missing(r).length ? ' warn' : ''}" data-id="${r.id}"><td>${pad(r.no)}</td><td>${(r.page || '').slice(1)}</td><td>${esc(r.floor || '')}</td><td>${esc(r.damage)}</td><td>${esc([r.width, r.length, r.area && r.area !== '-' ? `${r.area}㎡${r.areaWH ? ` (${r.areaWH})` : ''}` : ''].filter(x => x && x !== '-').join(' / '))}</td><td>${(r.photos || []).length ? '📷' + r.photos.length : '-'}</td></tr>`).join('')
  }</tbody></table>`);
  $('#panelBody').onclick = async e => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    closePanel();
    await showRec(S.records.find(x => x.id === tr.dataset.id));
  };
}

async function openMenu() {
  let used = '';
  try { const e = await navigator.storage.estimate(); used = `${(e.usage / 1048576).toFixed(1)}MB 사용 / 약 ${(e.quota / 1048576 / 1024).toFixed(1)}GB 가능`; } catch { }
  openPanel('메뉴', `<div class="menu">
    <label>패드 이름 (조사자) <input id="devName" value="${S.device}" placeholder="예: 홍길동" class="field"></label>
    <div><button id="mPack" class="primary">도면 불러오기</button><p><b>건축도면 PDF</b>를 고릅니다. 지금 기록은 지워지지 않습니다.</p></div>
    ${standalone() ? '' : `<p class="warn">⚠ 홈 화면에 추가하지 않고 브라우저로 쓰는 중입니다. 아이폰은 7일 동안 안 열면 사진·기록이 지워질 수 있습니다. 공유 버튼 → 홈 화면에 추가 후 그 아이콘으로 여세요.</p>`}
    <div><button id="mExport" class="primary">기록 내보내기 (전체)</button><p>사진 포함 전체 기록을 파일 하나로 저장합니다. ${sinceExport() ? `<b>내보낸 뒤 바뀐 NO ${sinceExport()}개</b>` : '바뀐 것 없음'}.</p></div>
    ${S.dong ? `<div><button id="mExportDong">${esc(bld(S.dong))}만 내보내기</button><p>사진이 많아 전체 파일이 너무 클 때 동마다 나눠 저장합니다.</p></div>` : ''}
    ${S.trash ? `<div><button id="mUndel">지운 ${esc(bld(S.trash.rec.dong))} ${noLabel(S.trash.rec)} 되살리기</button><p>마지막으로 지운 NO 하나를 사진까지 되살립니다.</p></div>` : ''}
    ${S.ptrash && S.records.some(r => r.id === S.ptrash.recordId) ? `<div><button id="mUnphoto">지운 사진 되살리기</button><p>${(r => `${esc(bld(r.dong))} ${noLabel(r)}`)(S.records.find(r => r.id === S.ptrash.recordId))}에서 마지막으로 지운 사진 한 장.</p></div>` : ''}
    <label class="opt"><input type="checkbox" id="oWake" ${S.opt.wake ? 'checked' : ''}> [시작]한 동안 화면 켜 두기 (3분 안 만지면 꺼짐)</label>
    <label class="opt"><input type="checkbox" id="oCam" ${S.opt.cam ? 'checked' : ''}> 새 NO를 만들면 바로 카메라 열기</label>
    <label class="opt"><input type="checkbox" id="oWheel" ${S.opt.wheel ? 'checked' : ''}> 폭·길이·면적을 숫자 바퀴로 고르기 (끄면 버튼판)</label>
    <div><button id="mImport">기록 파일 불러오기</button><p>내보낸 파일을 다시 넣습니다 (패드 교체·복구용). 같은 기록은 더 최근에 고친 쪽만 남깁니다.</p></div>
    <div><button id="mClear" class="danger">이 패드의 기록 모두 지우기</button><p>내보내기를 먼저 하세요. 되돌릴 수 없습니다.</p></div>
    <p>기록 ${S.records.length}개 · ${used} · 버전 ${VERSION}</p>
  </div>`);
  $('#panelBody').onclick = async e => {
    const id = e.target.closest('button')?.id;
    if (id === 'mPack') $('#packIn').click();
    if (id === 'mExport') exportData();
    if (id === 'mExportDong') exportData(S.dong);
    if (id === 'mUndel') { await undelete(); closePanel(); }
    if (id === 'mUnphoto') {
      const r = S.records.find(x => x.id === S.ptrash.recordId);
      await DB.put('photos', S.ptrash.p); r.photos = [...(r.photos || []), S.ptrash.p.id]; await saveRec(r);
      S.ptrash = null; await DB.del('kv', 'ptrash'); closePanel(); drawMarks(); toast(`${bld(r.dong)} ${noLabel(r)} 사진을 되살렸습니다`);
    }
    if (id === 'mImport') $('#dataIn').click();
    if (id === 'mClear' && confirm('이 패드의 결함 기록과 사진을 모두 지웁니다. 되돌릴 수 없습니다. 계속할까요?') && confirm('정말 지울까요?')) {
      await DB.clear('records'); await DB.clear('photos'); S.records = []; drawMarks(); closePanel(); toast('기록을 지웠습니다');
    }
  };
  $('#oWake').onchange = $('#oCam').onchange = $('#oWheel').onchange = async () => { S.opt = { wake: $('#oWake').checked, cam: $('#oCam').checked, wheel: $('#oWheel').checked }; await DB.put('kv', S.opt, 'opt'); wake(); };
  $('#devName').onchange = async e => { S.device = e.target.value.trim(); await DB.put('kv', S.device, 'device'); toast('패드 이름 저장'); };
}

// ───────── 파일 입출력 ─────────
const blobToDataURL = b => new Promise(res => { const f = new FileReader(); f.onload = () => res(f.result); f.readAsDataURL(b); });
const dataURLToBlob = async u => (await fetch(u)).blob();

async function importPack(files) {
  const pdf = files.find(f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
  if (!pdf) { toast('건축도면 PDF를 고르세요', 4000); return; }
  toast('도면 읽는 중…', 60000);
  try {
    await DB.put('kv', new Blob([pdf], { type: 'application/pdf' }), 'pdf'); // 메모리에 읽지 않고 그대로 저장
    await DB.clear('pages'); // 옛 도면의 그린 쪽
    S.pack = { pdf: pdf.name, size: pdf.size };
    await DB.put('kv', S.pack, 'pack');
    pdfDoc?.destroy(); pdfDoc = null; pdfCache.clear();
    S.page = null; S.want = null;
    closePanel();
    await goPage(1);
    toast(`도면 ${pdfDoc.numPages}쪽을 넣었습니다. 위 [시작]을 누르세요${pdf.size > 80 * 1048576 ? ' (큰 PDF라 쪽마다 처음 열 때 느릴 수 있음)' : ''}`, 5000);
  } catch (e) { toast('불러오기 실패: ' + e.message, 6000); }
}

// dong을 주면 그 동만 (사진이 많아 파일이 너무 커질 때)
async function exportData(dong) {
  if (!S.device) { toast('메뉴에서 패드 이름을 먼저 적으세요', 4000); return; }
  const t = new Date(), stamp = `${t.getFullYear()}${pad(t.getMonth() + 1)}${pad(t.getDate())}-${pad(t.getHours())}${pad(t.getMinutes())}`;
  const site = (S.pack?.pdf || '').replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|]/g, '');
  const name = `야장_${site}_${dong ? bld(dong) + '_' : ''}${S.device}_${stamp}.json`; // 용역명 대신 넣은 도면 PDF 이름
  const recs = dong ? recsOf(dong) : S.records;
  // PC 크롬·엣지: 저장 위치·이름을 고르는 창 (누른 직후에 띄워야 해서 파일 만들기 전에 연다)
  let handle = null;
  if (window.showSaveFilePicker) {
    try { handle = await showSaveFilePicker({ suggestedName: name, types: [{ description: '야장 기록', accept: { 'application/json': ['.json'] } }] }); }
    catch (e) { if (e.name === 'AbortError') { toast('취소했습니다'); return; } }
  }
  toast('내보내는 중…', 60000);
  // 사진은 조각마다 바로 Blob에 넣음 (전체를 글자 하나로 만들면 사진 많을 때 아이폰 메모리가 모자람)
  const head = { type: 'yajang-data', v: 1, 단지: '', device: S.device, exported: new Date().toISOString(),
    floors: {}, done: {}, records: recs.map(({ _autoCause, _autoNote, ...r }) => r) };
  const parts = [JSON.stringify(head).slice(0, -1) + ',"photos":{'];
  let first = true;
  for (const r of recs) for (const pid of r.photos || []) {
    const p = await DB.get('photos', pid);
    if (!p) continue;
    parts.push(new Blob([(first ? '' : ',') + JSON.stringify(pid) + ':"' + (await blobToDataURL(p.blob)) + '"']));
    first = false;
  }
  parts.push('}}');
  const file = new File(parts, name, { type: 'application/json' });
  if (handle) {
    const w = await handle.createWritable(); await w.write(file); await w.close();
    await markExported(); toast('저장했습니다: ' + handle.name, 4000); return true;
  }
  // 아이패드·갤럭시탭: 공유 창 (파일에 저장, 에어드롭, 카톡 등)
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    const share = () => navigator.share({ files: [file], title: name }).then(() => true, e => e.name === 'AbortError' ? false : Promise.reject(e));
    let ok;
    try { ok = await share(); }
    catch (e) { // 사진을 읽는 동안 시간이 지나 아이폰이 공유 창을 막음 → 한 번 더 누르게
      ok = await new Promise(res => {
        $('#writeDlg').classList.add('hidden');
        openPanel('내보내기', `<p>파일이 준비됐습니다 (${(file.size / 1048576).toFixed(1)}MB).</p><p><button id="shareGo" class="primary">공유 창 열기</button></p>`);
        $('#panelBody').onclick = ev => { if (ev.target.id === 'shareGo') share().then(res, () => res(false)); };
        $('#panelClose').addEventListener('click', () => res(false), { once: true });
      });
      closePanel();
    }
    if (!ok) { toast('취소했습니다'); return false; }
    await markExported(); toast('내보냈습니다'); return true;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  await markExported(); toast('내보냈습니다: ' + name, 4000);
  return true;
}

async function markExported() { S.exported = Date.now(); await DB.put('kv', S.exported, 'exported'); }
const sinceExport = () => S.records.filter(r => r.updated > (S.exported || 0)).length; // 마지막 내보내기 뒤 바뀐 NO 수

async function importData(file) {
  try {
    const d = JSON.parse(await file.text());
    if (d.type !== 'yajang-data') throw new Error('기록 파일이 아닙니다');
    // 이 패드에 더 최근에 고친 같은 기록이 있으면 그대로 둠 (옛 백업을 넣어도 새 내용이 안 지워지게)
    const mine = new Map(S.records.map(r => [r.id, r]));
    const take = d.records.filter(r => !mine.has(r.id) || (r.updated || 0) > (mine.get(r.id).updated || 0));
    for (const r of take) for (const id of r.photos || []) {
      if (d.photos?.[id]) await DB.put('photos', { id, recordId: r.id, blob: await dataURLToBlob(d.photos[id]), taken: 0 });
    }
    for (const r of take) await DB.put('records', r);
    S.records = await DB.all('records');
    drawMarks(); closePanel(); toast(`기록 ${take.length}개를 넣었습니다${d.records.length > take.length ? ` (이 패드가 더 최근인 ${d.records.length - take.length}개는 그대로 둠)` : ''}`, 5000);
  } catch (e) { toast('불러오기 실패: ' + e.message, 6000); }
}

// ───────── 이벤트 연결 ─────────
function bindUI() {
  bindViewer();
  $('#dongBtn').onclick = async () => { await closeEditor(); S.dong ? endDong() : startDong(); };
  addEventListener('pointerdown', () => { if (S.opt?.wake && S.dong && !wake.busy) { wake.busy = true; wake().finally(() => setTimeout(() => wake.busy = false, 5000)); } }, true);
  document.addEventListener('visibilitychange', wake);
  $('#flUp').onclick = () => stepFloor(1);
  $('#flDn').onclick = () => stepFloor(-1);
  $('#combos').onclick = e => {
    const c = S.combos?.[e.target.closest('button')?.dataset.i];
    if (!c || !S.cur) return;
    closeList();
    for (const k of ['detail', 'member', 'damage', 'width']) setField(k, c[k]);
    nextEmpty('width');
  };
  $('#pgPrev').onclick = () => S.page && goPage(curPage() - 1);
  $('#pgNext').onclick = () => S.page && goPage(curPage() + 1);
  $('#pgNo').onclick = async () => { if (!S.page) return; const n = parseInt(normalize('count', await askText('몇 쪽으로 갈까요?')), 10); if (n) goPage(n); };
  document.querySelectorAll('#top [data-view]').forEach(b => b.onclick = async () => {
    if (b.dataset.view === 'menu') return openMenu();
    await closeEditor();
    openRecList();
  });
  $('#panelClose').onclick = closePanel;
  $('#edClose').onclick = closeEditor;
  $('#edDelete').onclick = async () => {
    const r = S.cur;
    const after = recsOf(r.dong).filter(x => x.no > r.no).length;
    if (!confirm(`NO-${pad(r.no)}을 지울까요? 사진도 같이 지워집니다.${after ? `\n뒤 NO ${after}개는 번호가 하나씩 당겨집니다.` : ''}`)) return;
    S.cur = null; $('#editor').classList.add('hidden');
    await deleteRec(r); drawMarks(); toast('지웠습니다 (메뉴에서 되살리기 가능)');
  };
  $('#edCopy').onclick = () => openCopy();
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
    const p = await DB.get('photos', pid);
    if (p) { S.ptrash = { p, recordId: S.cur.id }; await DB.put('kv', S.ptrash, 'ptrash'); } // 메뉴 → 되살리기
    await DB.del('photos', pid);
    S.cur.photos = S.cur.photos.filter(x => x !== pid);
    await saveRec(S.cur); renderThumbs();
  };
  $('#packIn').onchange = e => { if (e.target.files.length) importPack([...e.target.files]); e.target.value = ''; };
  $('#dataIn').onchange = e => { if (e.target.files[0]) importData(e.target.files[0]); e.target.value = ''; };
}

init().catch(e => toast('시작 오류: ' + e.message, 8000));
