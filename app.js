// Clody — C2C 패션 렌탈 웹앱 (Team 16 · 소프트웨어공학)
// 구조는 SSAD v1.0을 따릅니다: 화면(UI) / 도메인 서비스 / Firestore 저장소.
import { firebaseConfig } from './firebase-config.js';

const FB = 'https://www.gstatic.com/firebasejs/10.12.2/';
let fs = null;           // Firestore 함수 모음 (동적 import)
let db = null, auth = null, uid = null;

/* ===== 정책 상수 (IR 덱의 시연용 가정값) ===== */
const SERVICE_FEE = 8000;   // 배송·세탁 서비스비
const COMMISSION = 0.2;     // 플랫폼 수수료 20%
const MAX_DAYS = 14, MAX_PRICE = 100000;
const CATS = ['원피스', '상의', '하의', '아우터', '셋업', '기타'];
const SIZES = ['XS', 'S', 'M', 'L', 'XL', 'FREE'];
const OCC = ['데이트', '모임', '행사', '면접', '여행'];
const MOODS = ['단정한', '포근한', '시크한', '캐주얼', '화사한'];
const BUDGETS = [
  { k: 'any', t: '상관없음', lo: 0, hi: 1e9 }, { k: 'b1', t: '~3만원', lo: 0, hi: 30000 },
  { k: 'b2', t: '3~5만원', lo: 30000, hi: 50000 }, { k: 'b3', t: '5~8만원', lo: 50000, hi: 80000 },
  { k: 'b4', t: '8만원~', lo: 80000, hi: 1e9 }
];
const WASH = ['드라이클리닝', '손세탁', '세탁기(울코스)', '세탁기(일반)'];

/* ===== 대여 상태 모델 (SSAD 2.2.1) ===== */
const FLOW = ['pending', 'approved', 'in_transit', 'in_use', 'returning', 'completed'];
const LABEL = { pending: '승인 대기', approved: '승인됨', in_transit: '배송 중', in_use: '착용 중', returning: '반납 중', completed: '완료', rejected: '거절됨', cancelled: '취소됨' };
const SHORT = { pending: '신청', approved: '승인', in_transit: '전달', in_use: '이용', returning: '반납', completed: '완료' };
const LOCKING = ['approved', 'in_transit', 'in_use', 'returning'];   // Inventory Lock 대상 상태
const NEXT = {   // 허용된 상태 전이 → 수행 주체
  pending: { approved: 'owner', rejected: 'owner', cancelled: 'borrower' },
  approved: { in_transit: 'owner', cancelled: 'borrower' },
  in_transit: { in_use: 'borrower' },
  in_use: { returning: 'borrower' },
  returning: { completed: 'owner' }
};
const ACTION = { approved: '승인하기', rejected: '거절하기', cancelled: '신청 취소', in_transit: '발송 처리', in_use: '수령 확인', returning: '반납 보내기', completed: '반납 확인 · 거래 완료' };

/* ===== 화면 상태 ===== */
let listings = [], rentalsB = [], rentalsO = [], rentals = [];
let loaded = false, conn = 'connecting';   // connecting | ok | slow | config | error
let myName = '';
const names = {}, photoCache = {};
let route = { v: 'home', id: null }, busy = false, toastT = null, photoSel = 0;
const crit = { occ: '', mood: '', size: '', budget: 'any', start: '', end: '' };
const ex = { q: '', cat: '전체', size: '전체' };
let req = null, reg = null, backStack = [], lastTab = 'home', delArm = null;

const $v = document.getElementById('view'), $tab = document.getElementById('tabbar');
const $cta = document.getElementById('cta'), $toast = document.getElementById('toast');

/* ===== 유틸 ===== */
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const img = s => typeof s === 'string' && /^data:image\/(jpeg|png|webp)[;,]/.test(s) ? s : '';
const won = n => Math.round(Number(n) || 0).toLocaleString('ko-KR') + '원';
function toast(m, bad) { $toast.textContent = m; $toast.className = 'toast' + (bad ? ' bad' : ''); $toast.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { $toast.hidden = true; }, bad ? 4500 : 2600); }
function today() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }
const ymd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
function pd(s) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; }
function add(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
const WD = ['일', '월', '화', '수', '목', '금', '토'];
function kd(s) { const d = pd(s); return d ? (d.getMonth() + 1) + '월 ' + d.getDate() + '일 (' + WD[d.getDay()] + ')' : ''; }
const range = (a, b) => kd(a) + ' – ' + kd(b);
const overlap = (a1, a2, b1, b2) => a1 <= b2 && b1 <= a2;
const nid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const L = id => listings.find(x => x.id === id);
const R = id => rentals.find(x => x.id === id);
const nm = id => id === uid ? '나' : (names[id] || '다른 사용자');
function dbErr(e) {
  const c = e && e.code;
  if (c === 'permission-denied') return '권한이 없는 작업이에요. 새로고침 후 다시 시도해 주세요.';
  if (c === 'resource-exhausted') return '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.';
  if (c === 'invalid-argument') return '저장할 수 없는 형식이에요. 사진 수를 줄이거나 다른 사진으로 바꿔 주세요.';
  if (c === 'unavailable') return '서버에 연결할 수 없어요. 네트워크를 확인해 주세요.';
  return '저장하지 못했어요. 잠시 후 다시 시도해 주세요.';
}

/* ===== 도메인 서비스 (SSAD 3.4 Class Model) ===== */
// RentalService.validatePeriod
function validatePeriod(s, e) {
  const a = pd(s), b = pd(e), t = today();
  if (!a || !b) return { err: '이용 시작일과 반납일을 모두 골라 주세요.' };
  if (a < add(t, 1)) return { err: '이용 시작일은 내일부터 고를 수 있어요.' };
  if (a > add(t, 90)) return { err: '90일 이내의 날짜만 신청할 수 있어요.' };
  if (b < a) return { err: '반납일은 시작일과 같거나 그 이후여야 해요.' };
  const days = Math.round((b - a) / 86400000) + 1;
  if (days > MAX_DAYS) return { err: '한 번에 최대 ' + MAX_DAYS + '일까지 빌릴 수 있어요.' };
  return { days };
}
// SettlementService.quote
function quote(price, days) {
  const rent = price * days, fee = Math.round(rent * COMMISSION);
  return { rent, service: SERVICE_FEE, total: rent + SERVICE_FEE, commission: fee, payout: rent - fee };
}
// Inventory Lock: 의류 문서의 locks 배열에 승인된 기간을 기록
const locksOf = (it, exceptRid) => (it && it.locks || []).filter(l => l.rid !== exceptRid);
const isFree = (it, s, e, exceptRid) => !locksOf(it, exceptRid).some(l => overlap(s, e, l.start, l.end));
const sizeOk = (it, size) => !size || it.size === size || it.size === 'FREE';
// RecommendationService.recommend — 조건 기반 규칙 추천 (AI 모델 미연동 시 대체 경로)
function recommend(c) {
  const b = BUDGETS.find(x => x.k === c.budget) || BUDGETS[0];
  const per = validatePeriod(c.start, c.end);
  const pool = listings.filter(it => it.status === 'active' && it.ownerId !== uid);
  const scoreOf = it => {
    const why = []; let s = 0;
    if (c.occ && (it.occasions || []).includes(c.occ)) { s += 2; why.push(c.occ + ' 자리에 어울린다고 등록된 옷이에요'); }
    if (c.mood && (it.moods || []).includes(c.mood)) { s += 2; why.push(c.mood + ' 분위기로 등록됐어요'); }
    if (it.laundry && it.laundry.date) { s += 0.5; why.push('세탁 기록이 있어요'); }
    if (it.measure && it.measure.length) s += 0.3;
    return { it, s, why };
  };
  const hard = pool.filter(it => {
    if (!sizeOk(it, c.size)) return false;
    if (per.days) {
      if (!isFree(it, c.start, c.end)) return false;
      const q = quote(it.price, per.days);
      if (q.total < b.lo || q.total > b.hi) return false;
    }
    return true;
  }).map(scoreOf);
  const strict = hard.filter(x => (!c.occ || (x.it.occasions || []).includes(c.occ)) && (!c.mood || (x.it.moods || []).includes(c.mood)));
  const list = strict.length ? strict : hard;
  list.sort((a, b2) => b2.s - a.s || a.it.price - b2.it.price);
  return { list: list.slice(0, 12), relaxed: !strict.length && hard.length > 0, days: per.days || 0, total: pool.length };
}

/* ===== 라우팅 ===== */
const TABS = ['home', 'explore', 'closet', 'rentals'];
function go(v, id) {
  route = { v, id: id || null }; busy = false; photoSel = 0;
  if (v === 'register' && !reg) reg = newReg();
  if (TABS.includes(v)) { try { history.replaceState(null, '', '#' + v); } catch (e) { /* 무시 */ } }
  render(); window.scrollTo(0, 0);
}
const newReg = () => ({ main: null, cond: [], name: '', cat: '원피스', size: 'M', occ: [], mood: [], price: '10000', wdate: '', wmethod: '드라이클리닝', ml: '', ms: '', mc: '', memo: '' });

/* ===== 공통 조각 ===== */
const scopeLine = () => '<div class="scope"><span class="on">회원·의류·신청·승인 실제 저장</span><span class="off">AI 추천 → 조건 기반 대체</span><span class="off">결제·배송·세탁 미연동</span></div>';
function connNote() {
  if (conn === 'config') return '<div class="setup"><b>Firebase 연결 설정이 필요해요.</b><ol><li><code>firebase-config.js</code>에 내 Firebase 프로젝트 값을 붙여 넣으세요.</li><li>Firebase 콘솔에서 익명 로그인과 Firestore를 켜 주세요.</li><li>자세한 방법은 <code>README.md</code>에 있어요.</li></ol></div>';
  if (conn === 'error') return '<div class="notice">서버에 연결하지 못했어요. 새로고침하거나 Firebase 설정을 확인해 주세요.</div>';
  if (conn === 'slow') return '<div class="notice">서버 응답이 늦어요. 보이는 내용이 최신이 아닐 수 있어요.</div>';
  return '';
}
const ph = (src, alt) => { const s = img(src); return s ? '<img src="' + s + '" alt="' + esc(alt || '') + '">' : '<div class="ph" role="img" aria-label="사진 없음"></div>'; };
const tagsOf = it => [it.size, ...(it.moods || []), ...(it.occasions || [])].filter(Boolean).join(' · ');
function progress(status) {
  const i = FLOW.indexOf(status);
  return '<div class="prog">' + FLOW.map((s, k) => '<div class="' + (k < i ? 'done' : k === i ? 'cur done' : '') + '">' + SHORT[s] + '</div>').join('') + '</div>';
}
const ICON = {
  home: '<svg viewBox="0 0 24 24"><path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/></svg>',
  explore: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>',
  closet: '<svg viewBox="0 0 24 24"><path d="M12 6a2 2 0 1 1 2 2c-1 0-2 .6-2 1.6V10l8.5 6.2c.8.6.4 1.8-.6 1.8H4.1c-1 0-1.4-1.2-.6-1.8L12 10"/></svg>',
  rentals: '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4-6 4z"/></svg>'
};
function tabbar() {
  const pend = rentals.filter(r => r.ownerId === uid && r.status === 'pending').length;
  const mine = rentals.filter(r => r.borrowerId === uid && FLOW.includes(r.status) && r.status !== 'completed').length;
  const t = [['home', '홈', 0], ['explore', '탐색', 0], ['closet', '내 옷장', pend], ['rentals', '내 대여', mine]];
  $tab.innerHTML = '<div class="in">' + t.map(x => '<button type="button" data-go="' + x[0] + '"' + (route.v === x[0] ? ' aria-current="page"' : '') + '><span class="' + (x[2] ? 'dot' : '') + '" data-n="' + x[2] + '">' + ICON[x[0]] + '</span>' + x[1] + '</button>').join('') + '</div>';
  $tab.hidden = false; $cta.hidden = true;
}
function cta(html) { $cta.innerHTML = '<div class="in pad">' + html + '</div>'; $cta.hidden = false; $tab.hidden = true; }
function chipGroup(name, opts, val, multi) {
  return '<div class="chips" role="group">' + opts.map(o => {
    const on = multi ? val.includes(o) : val === o;
    return '<button type="button" class="chip" data-chip="' + name + '" data-val="' + esc(o) + '" aria-pressed="' + on + '">' + esc(o) + '</button>';
  }).join('') + '</div>';
}

/* ===== 닉네임 (첫 방문) ===== */
function vNick() {
  $v.innerHTML = '<header class="band pad"><div class="row"><span class="logo">Clody</span></div><h1>필요한 스타일,<br>누군가의 옷장에서</h1><p>다른 사용자에게 보일 닉네임을 정해 주세요.</p></header>' +
    '<form class="pad" id="nickf" novalidate><div class="q"><label for="nick">닉네임</label><input class="inp" id="nick" maxlength="12" placeholder="예: 말린곶감" value="' + esc(myName) + '" autocomplete="nickname"><p class="help">2~12자. 대여 신청과 승인 화면에 표시돼요.</p><p class="err" id="e_nick"></p></div>' +
    '<button class="btn wide" type="submit"' + (busy ? ' disabled' : '') + '>' + (busy ? '저장 중…' : (myName ? '닉네임 바꾸기' : '시작하기')) + '</button></form>';
  $tab.hidden = true; $cta.hidden = true;
  document.getElementById('nickf').addEventListener('submit', async e => {
    e.preventDefault();
    const v = document.getElementById('nick').value.trim();
    if (v.length < 2 || v.length > 12) { document.getElementById('e_nick').textContent = '닉네임은 2~12자로 입력해 주세요.'; return; }
    busy = true; vNick();
    try {
      await fs.setDoc(fs.doc(db, 'users', uid), { nickname: v, updatedAt: Date.now() });
      myName = v; names[uid] = v; busy = false;
      go(backStack.length ? backStack.pop().v : 'home'); toast(v + ' 님, 반가워요.');
    } catch (err) { busy = false; vNick(); toast(dbErr(err), true); }
  });
}

/* ===== S01 홈: 상황 기반 추천 조건 ===== */
function vHome() {
  const t = today();
  if (!crit.start) { crit.start = ymd(add(t, 7)); crit.end = ymd(add(t, 9)); }
  const per = validatePeriod(crit.start, crit.end);
  $v.innerHTML =
    '<header class="band pad"><div class="row"><span class="logo">Clody</span><button class="pillbtn" type="button" data-go="register">내 옷장 올리기</button></div>' +
    '<h1>옷 이름을 검색하기 전에,<br>입을 상황부터 말하세요.</h1></header>' +
    '<div class="pad">' + connNote() + scopeLine() +
    '<div class="q"><span class="lab">어떤 자리인가요?</span>' + chipGroup('occ', OCC, crit.occ) + '</div>' +
    '<div class="q"><span class="lab">원하는 분위기</span>' + chipGroup('mood', MOODS, crit.mood) + '</div>' +
    '<div class="q"><span class="lab">언제 필요하세요?</span><div class="two">' +
    '<div class="field"><label for="cs">시작일</label><input class="inp" type="date" id="cs" min="' + ymd(add(t, 1)) + '" value="' + esc(crit.start) + '"></div>' +
    '<div class="field"><label for="ce">반납일</label><input class="inp" type="date" id="ce" min="' + ymd(add(t, 1)) + '" value="' + esc(crit.end) + '"></div></div>' +
    (per.err ? '<p class="err">' + per.err + '</p>' : '<p class="help">' + per.days + '일 이용</p>') + '</div>' +
    '<div class="q"><span class="lab">총 예산</span><div class="chips" role="group">' + BUDGETS.map(b => '<button type="button" class="chip" data-chip="budget" data-val="' + b.k + '" aria-pressed="' + (crit.budget === b.k) + '">' + b.t + '</button>').join('') + '</div><p class="help">배송·세탁 서비스비 ' + won(SERVICE_FEE) + '을 포함한 총액 기준이에요.</p></div>' +
    '<div class="q"><span class="lab">내 사이즈</span>' + chipGroup('size', SIZES.filter(s => s !== 'FREE'), crit.size) + '</div>' +
    '<button class="btn wide" type="button" data-reco="1"' + (per.err ? ' disabled' : '') + '>이 조건으로 추천받기</button>' +
    '<p class="help" style="text-align:center">선택한 날짜에 빌릴 수 있고, 내 사이즈가 있는 옷만 보여드려요.</p></div>';
  tabbar();
  ['cs', 'ce'].forEach(k => { const el = document.getElementById(k); el.addEventListener('change', () => { crit[k === 'cs' ? 'start' : 'end'] = el.value; vHome(); }); });
}

/* ===== S02 추천 결과 ===== */
function vReco() {
  const reco = recommend(crit);
  const b = BUDGETS.find(x => x.k === crit.budget);
  const chips = [crit.occ, crit.mood].filter(Boolean).join(' · ');
  let h = '<header class="band pad"><div class="row"><button class="back" type="button" data-go="home" aria-label="뒤로">‹</button><h2>추천 결과</h2><button class="pillbtn" type="button" data-go="home">조건 수정</button></div>' +
    '<div class="chips">' + [chips, range(crit.start, crit.end), crit.size, b.k === 'any' ? '' : '총 ' + b.t].filter(Boolean).map(c => '<span class="chip">' + esc(c) + '</span>').join('') + '</div>' +
    '<h1 style="font-size:19px">조건에 맞는 옷 ' + reco.list.length + '벌</h1><p>조건 기반 추천이에요. AI 모델은 아직 연결되지 않았어요.</p></header><div class="pad">' + connNote();
  if (!loaded) h += '<div class="empty" style="margin-top:16px">옷 목록을 불러오는 중이에요…</div>';
  else if (!reco.list.length) h += '<div class="empty" style="margin-top:16px">' + (reco.total ? '조건에 맞는 옷이 없어요. 날짜나 예산을 바꿔 보세요.' : '아직 등록된 옷이 없어요.<br>첫 옷을 올려 Clody 옷장을 채워 주세요.') + '</div>';
  else {
    if (reco.relaxed) h += '<div class="notice">자리·분위기까지 맞는 옷이 없어서, 날짜·사이즈·예산만 맞는 옷을 보여드려요.</div>';
    h += '<ul class="list" style="margin-top:16px">' + reco.list.map((x, i) => {
      const q = quote(x.it.price, reco.days);
      return '<li><button class="item" type="button" data-open="' + esc(x.it.id) + '">' + ph(x.it.img, x.it.name) + '<span class="b">' +
        (i === 0 && x.s >= 2 ? '<span class="badge">가장 잘 맞아요</span>' : '') +
        '<span class="t">' + esc(x.it.name) + '</span><span class="meta">' + esc(nm(x.it.ownerId)) + ' · ' + esc(x.it.size) + '</span>' +
        '<span class="why"><b>추천 이유</b>' + esc(x.why.length ? x.why.join(', ') + '.' : '선택한 날짜에 빌릴 수 있고 사이즈가 맞아요.') + '</span>' +
        '<span class="total">총 ' + won(q.total) + '<small>대여료 ' + won(q.rent) + ' + 배송·세탁 ' + won(q.service) + '</small></span></span></button></li>';
    }).join('') + '</ul>';
  }
  $v.innerHTML = h + '</div>';
  tabbar();
}

/* ===== 탐색 ===== */
function vExplore() {
  const q = ex.q.trim().toLowerCase();
  const list = listings.filter(it => it.status === 'active' && (ex.cat === '전체' || it.category === ex.cat) && (ex.size === '전체' || it.size === ex.size) &&
    (!q || (it.name + ' ' + tagsOf(it)).toLowerCase().includes(q)));
  $v.innerHTML = '<header class="band pad"><div class="row"><span class="logo">탐색</span><button class="pillbtn" type="button" data-go="register">내 옷장 올리기</button></div><p>등록된 옷 전체를 둘러봐요.</p></header><div class="pad">' + connNote() +
    '<div class="q"><input class="inp" type="search" id="exq" placeholder="옷 이름, 분위기, 자리로 찾기" value="' + esc(ex.q) + '" aria-label="검색"></div>' +
    '<div class="q" style="margin-top:12px">' + chipGroup('excat', ['전체', ...CATS], ex.cat) + '</div>' +
    '<div class="q" style="margin-top:8px">' + chipGroup('exsize', ['전체', ...SIZES], ex.size) + '</div>' +
    '<h3 class="sec">대여 가능한 옷 <span class="c">' + list.length + '벌</span></h3>' +
    (!loaded ? '<div class="empty">옷 목록을 불러오는 중이에요…</div>' :
      !list.length ? '<div class="empty">' + (listings.length ? '조건에 맞는 옷이 없어요.' : '아직 등록된 옷이 없어요.<br>"내 옷장 올리기"로 첫 옷을 등록해 보세요.') + '</div>' :
        '<ul class="grid">' + list.map(it => '<li><button class="gcard" type="button" data-open="' + esc(it.id) + '">' + ph(it.img, it.name) + '<span class="b"><span class="t">' + esc(it.name) + '</span><span class="meta">' + esc(it.category) + ' · ' + esc(it.size) + '</span><span class="price">' + won(it.price) + ' / 일</span></span></button></li>').join('') + '</ul>') + '</div>';
  tabbar();
  const el = document.getElementById('exq');
  el.addEventListener('input', () => { ex.q = el.value; const p = el.selectionStart; vExplore(); const n = document.getElementById('exq'); n.focus(); try { n.setSelectionRange(p, p); } catch (e) { /* 무시 */ } });
}

/* ===== S04 상품 상세 ===== */
function loadPhotos(id) {
  if (photoCache[id] !== undefined || !db) return;
  photoCache[id] = null;
  fs.getDoc(fs.doc(db, 'listingPhotos', id))
    .then(s => { photoCache[id] = s.exists() ? (s.data().photos || []).map(img).filter(Boolean) : []; if (route.id === id) render(); })
    .catch(() => { photoCache[id] = []; });
}
function vDetail() {
  const it = L(route.id);
  if (!it) { go('explore'); toast('이 옷은 삭제되었거나 볼 수 없어요.', true); return; }
  if (it.condCount) loadPhotos(it.id); else photoCache[it.id] = [];
  const cond = photoCache[it.id] || [];
  const all = [it.img, ...cond].map(img).filter(Boolean);
  const cur = all[photoSel] || all[0];
  const mine = it.ownerId === uid;
  if (!req || req.itemId !== it.id) req = { itemId: it.id, start: crit.start || ymd(add(today(), 7)), end: crit.end || ymd(add(today(), 9)), msg: '', agree: false, rid: nid('r') };
  const per = validatePeriod(req.start, req.end), q = per.days ? quote(it.price, per.days) : null;
  const free = per.days ? isFree(it, req.start, req.end) : false;
  const la = it.laundry || {}, m = it.measure || {};
  let h = '<div class="pad"><div class="hero">' + (cur ? '<img src="' + cur + '" alt="' + esc(it.name) + '">' : '<div class="ph"></div>') + '<button class="back" type="button" data-go="back" aria-label="뒤로">‹</button></div>' +
    (all.length > 1 ? '<div class="thumbs">' + all.map((s, i) => '<button type="button" data-ph="' + i + '" aria-pressed="' + (i === photoSel) + '"><img src="' + s + '" alt="' + (i ? '상태 사진 ' + i : '착용컷') + '"></button>').join('') + '</div>' : '') +
    '<div class="title">' + esc(it.name) + '</div><div class="meta">' + esc(it.category) + ' · ' + esc(tagsOf(it)) + '</div>' +
    '<div class="meta" style="margin-top:4px">소유자 <b>' + esc(nm(it.ownerId)) + '</b> · 신청하면 소유자가 확인한 뒤 승인해요.</div>' +
    (it.status !== 'active' ? '<div class="notice">소유자가 대여를 잠시 중지한 옷이에요.</div>' : '') +
    '<h3 class="sec">대여 전에 확인하세요</h3>' +
    '<div class="box"><h3>위생' + (la.date ? '<span class="ok">✓ 세탁 기록 있음</span>' : '<span class="no">세탁 기록 없음</span>') + '</h3><p>' + (la.date ? '마지막 세탁 ' + esc(kd(la.date)) + ' · ' + esc(la.method || '') : '소유자가 세탁 기록을 남기지 않았어요.') + '</p><p class="help">반납 후에는 세탁을 거쳐 다음 대여자에게 가요.</p></div>' +
    '<div class="box"><h3>사이즈' + (crit.size && sizeOk(it, crit.size) ? '<span class="ok">✓ 내 사이즈 ' + esc(crit.size) + '과 맞아요</span>' : '') + '</h3>' +
    '<div class="measure"><div>표기<b>' + esc(it.size) + '</b></div><div>총장<b>' + (m.length ? esc(m.length) + 'cm' : '–') + '</b></div><div>어깨<b>' + (m.shoulder ? esc(m.shoulder) + 'cm' : '–') + '</b></div><div>가슴<b>' + (m.chest ? esc(m.chest) + 'cm' : '–') + '</b></div></div><p class="help">소유자가 직접 잰 실측이에요.</p></div>' +
    '<div class="box"><h3>상태</h3><p>' + esc(it.condition || '소유자가 남긴 상태 메모가 없어요.') + '</p>' + (cond.length ? '<div class="cond">' + cond.map((s, i) => '<img src="' + s + '" alt="상태 사진 ' + (i + 1) + '">').join('') + '</div>' : (photoCache[it.id] === null ? '<p class="help">상태 사진을 불러오는 중…</p>' : '<p class="help">상태 사진이 없어요.</p>')) + '</div>' +
    '<div class="box"><h3>파손·분실 책임</h3><p>전달 전과 반납 후 사진이 거래 기록에 남고, 문제가 생기면 신고해 처리 상태를 볼 수 있어요. 보상 범위와 처리 절차는 정책 확정 전이에요.</p></div>';
  if (mine) {
    $v.innerHTML = h + '<div class="notice">내가 올린 옷이에요. 받은 신청은 "내 옷장"에서 확인해요.</div></div>';
    cta('<button class="btn ghost" type="button" data-pause="' + esc(it.id) + '">' + (it.status === 'active' ? '대여 중지' : '대여 재개') + '</button><button class="btn" type="button" data-go="closet">내 옷장으로</button>');
    return;
  }
  h += '<h3 class="sec">일정과 금액</h3><div class="two"><div class="field"><label for="ds">시작일</label><input class="inp" type="date" id="ds" min="' + ymd(add(today(), 1)) + '" value="' + esc(req.start) + '"></div><div class="field"><label for="de">반납일</label><input class="inp" type="date" id="de" min="' + ymd(add(today(), 1)) + '" value="' + esc(req.end) + '"></div></div>' +
    (per.err ? '<p class="err">' + per.err + '</p>' : '<div class="avail ' + (free ? 'ok' : 'bad') + '">' + (free ? '✓ 이 기간에 빌릴 수 있어요.' : '✕ 이 기간에는 이미 확정된 대여가 있어요. 다른 날짜를 골라 주세요.') + '</div>' +
      '<div class="money"><div class="r"><span>대여료 (' + per.days + '일 × ' + won(it.price) + ')</span><span>' + won(q.rent) + '</span></div><div class="r"><span>배송·세탁 서비스비</span><span>' + won(q.service) + '</span></div><div class="r sum"><span>총 예상 금액</span><span>' + won(q.total) + '</span></div></div>') + '</div>';
  $v.innerHTML = h;
  const can = !per.err && free && it.status === 'active' && uid;
  cta('<div class="sum">총 예상 금액<b>' + (q ? won(q.total) : '–') + '</b></div><button class="btn" type="button" data-go="request"' + (can ? '' : ' disabled') + '>대여 신청하기</button>');
  ['ds', 'de'].forEach(k => { const el = document.getElementById(k); el.addEventListener('change', () => { req[k === 'ds' ? 'start' : 'end'] = el.value; vDetail(); }); });
}

/* ===== S05~S06 대여 신청 ===== */
function vRequest() {
  const it = req && L(req.itemId);
  if (!it) { go('explore'); return; }
  const per = validatePeriod(req.start, req.end), q = per.days ? quote(it.price, per.days) : null, free = per.days && isFree(it, req.start, req.end);
  $v.innerHTML = '<header class="band pad"><div class="row"><button class="back" type="button" data-go="back" aria-label="뒤로">‹</button><h2>대여 신청</h2></div>' +
    '<div class="steps"><span class="s on"><span class="n">1</span>신청</span><span class="line"></span><span class="s"><span class="n">2</span>소유자 승인</span><span class="line"></span><span class="s"><span class="n">3</span>확정</span></div></header>' +
    '<div class="pad"><ul class="list" style="margin-top:16px"><li><div class="item" style="cursor:default;grid-template-columns:64px minmax(0,1fr)">' + ph(it.img, it.name).replace('<img', '<img style="width:64px;height:80px"') + '<span class="b"><span class="t">' + esc(it.name) + '</span><span class="meta">' + esc(nm(it.ownerId)) + ' · ' + esc(it.size) + '</span></span></div></li></ul>' +
    '<div class="q"><span class="lab">이용 기간</span><div class="box" style="margin:0;display:flex;justify-content:space-between;align-items:center"><span>' + esc(range(req.start, req.end)) + '</span><button class="small" type="button" data-go="back">변경</button></div>' + (per.err ? '<p class="err">' + per.err + '</p>' : !free ? '<p class="err">이 기간에는 이미 확정된 대여가 있어요.</p>' : '<p class="help">기간을 바꾸면 아래 금액도 바로 바뀌어요.</p>') + '</div>' +
    (q ? '<div class="q"><span class="lab">결제 예상 금액</span><div class="money" style="margin:0"><div class="r"><span>대여료 (' + per.days + '일)</span><span>' + won(q.rent) + '</span></div><div class="r"><span>배송·세탁 서비스비</span><span>' + won(q.service) + '</span></div><div class="r sum"><span>총 예상 금액</span><span>' + won(q.total) + '</span></div></div></div>' : '') +
    '<div class="q"><label for="msg">소유자에게 전할 말 <span class="meta">(선택)</span></label><textarea class="inp" id="msg" maxlength="200" placeholder="예: 11월 14일 데이트에 입을 예정이에요.">' + esc(req.msg) + '</textarea></div>' +
    '<div class="callout"><b>ⓘ 신청은 예약 확정이 아니에요</b>아직 결제되지 않아요. 소유자가 승인하면 "내 대여"에 표시되고, 그때 확정돼요.</div>' +
    '<label class="agree"><input type="checkbox" id="agree"' + (req.agree ? ' checked' : '') + '><span>상태 사진을 확인했고, 파손·분실 책임 기준에 동의해요.</span></label><p class="err" id="agreeErr"></p></div>';
  const ok = !per.err && free;
  cta('<div class="sum">총 예상 금액<b>' + (q ? won(q.total) : '–') + '</b></div><button class="btn" type="button" data-submitreq="1"' + (ok && !busy ? '' : ' disabled') + '>' + (busy ? '신청 중…' : '소유자에게 신청하기') + '</button>');
  document.getElementById('msg').addEventListener('input', e => { req.msg = e.target.value; });
  document.getElementById('agree').addEventListener('change', e => { req.agree = e.target.checked; document.getElementById('agreeErr').textContent = ''; });
}
// RentalRequest.submit (BH-03): 트랜잭션 안에서 재고 재검사 + 같은 신청 ID 중복 차단(멱등성)
async function submitRequest() {
  if (busy) return;
  const it = L(req.itemId);
  if (!it) return;
  if (!req.agree) { document.getElementById('agreeErr').textContent = '상태와 책임 기준을 확인하고 체크해 주세요.'; return; }
  const per = validatePeriod(req.start, req.end);
  if (per.err) { toast(per.err, true); return; }
  if (it.ownerId === uid) { toast('내가 올린 옷은 빌릴 수 없어요.', true); return; }
  if (rentals.some(r => r.itemId === it.id && r.borrowerId === uid && r.status === 'pending' && overlap(req.start, req.end, r.start, r.end))) {
    toast('같은 기간에 이미 신청한 옷이에요. "내 대여"에서 확인해 주세요.', true); return;
  }
  busy = true; vRequest();
  const rid = req.rid, r0 = { ...req };
  try {
    await fs.runTransaction(db, async tx => {
      const lRef = fs.doc(db, 'listings', it.id), rRef = fs.doc(db, 'rentals', rid);
      const ls = await tx.get(lRef), rs = await tx.get(rRef);
      if (rs.exists()) throw { mine: '이미 접수된 신청이에요.' };
      if (!ls.exists() || ls.data().status !== 'active') throw { mine: '소유자가 대여를 중지한 옷이에요.' };
      const d = ls.data();
      if ((d.locks || []).some(l => overlap(r0.start, r0.end, l.start, l.end))) throw { mine: '방금 이 기간에 다른 대여가 확정됐어요. 다른 날짜를 골라 주세요.' };
      const q = quote(d.price, per.days), now = Date.now();
      tx.set(rRef, {
        itemId: it.id, itemName: d.name, ownerId: d.ownerId, borrowerId: uid,
        start: r0.start, end: r0.end, days: per.days, price: d.price,
        rentFee: q.rent, serviceFee: q.service, total: q.total, commission: q.commission, payout: q.payout,
        message: String(r0.msg || '').trim().slice(0, 200), agreed: true,
        status: 'pending', history: [{ s: 'pending', at: now, by: 'borrower' }], createdAt: now, updatedAt: now
      });
    });
    req = null; busy = false; backStack = [{ v: 'rentals' }];
    go('rental', rid); toast('신청했어요. 소유자가 승인하면 확정돼요.');
  } catch (e) { busy = false; toast(e && e.mine ? e.mine : dbErr(e), true); vRequest(); }
}

/* ===== 상태 전이 (RentalService.updateStatus) — 트랜잭션으로 원자적 처리 ===== */
async function transition(rid, to) {
  if (busy) return;
  busy = true; render();
  try {
    await fs.runTransaction(db, async tx => {
      const rRef = fs.doc(db, 'rentals', rid);
      const rs = await tx.get(rRef);
      if (!rs.exists()) throw { mine: '신청을 찾을 수 없어요.' };
      const cur = rs.data();
      const who = cur.ownerId === uid ? 'owner' : cur.borrowerId === uid ? 'borrower' : null;
      if (!who || !NEXT[cur.status] || NEXT[cur.status][to] !== who) throw { mine: '상태가 방금 바뀌었거나 지금 할 수 없는 작업이에요.' };
      const lRef = fs.doc(db, 'listings', cur.itemId);
      const touchLock = to === 'approved' || (LOCKING.includes(cur.status) && (to === 'cancelled' || to === 'completed'));
      const ls = touchLock ? await tx.get(lRef) : null;   // 읽기는 모두 쓰기 전에
      const now = Date.now();
      if (to === 'approved') {
        if (!ls.exists()) throw { mine: '옷이 삭제되어 승인할 수 없어요.' };
        const locks = ls.data().locks || [];
        if (locks.some(l => l.rid !== rid && overlap(cur.start, cur.end, l.start, l.end))) throw { mine: '이 기간에 이미 승인된 대여가 있어서 승인할 수 없어요. 거절해 주세요.' };
        tx.update(lRef, { locks: [...locks.filter(l => l.rid !== rid), { rid, start: cur.start, end: cur.end }], updatedAt: now });
      } else if (touchLock && ls.exists()) {
        tx.update(lRef, { locks: (ls.data().locks || []).filter(l => l.rid !== rid), updatedAt: now });
      }
      tx.update(rRef, { status: to, history: [...(cur.history || []), { s: to, at: now, by: who }], updatedAt: now });
    });
    toast(LABEL[to] + ' 상태로 바꿨어요.');
  } catch (e) { toast(e && e.mine ? e.mine : dbErr(e), true); }
  busy = false; render();
}

/* ===== 내 대여 (Borrower) ===== */
function rentalCard(r, mode) {
  const it = L(r.itemId);
  return '<li><button class="item" type="button" data-go="rental" data-id="' + esc(r.id) + '">' + ph(it && it.img, r.itemName) + '<span class="b"><span class="st ' + esc(r.status) + '">' + LABEL[r.status] + '</span><span class="t">' + esc(r.itemName) + '</span><span class="meta">' + esc(range(r.start, r.end)) + ' · ' + esc(r.days) + '일</span>' +
    (mode === 'owner' ? '<span class="meta">신청자 ' + esc(nm(r.borrowerId)) + ' · 정산 예상 ' + won(r.payout) + '</span>' : '<span class="meta">총 ' + won(r.total) + '</span>') + '</span></button></li>';
}
function vRentals() {
  const mine = rentals.filter(r => r.borrowerId === uid);
  const live = mine.filter(r => FLOW.includes(r.status) && r.status !== 'completed');
  const done = mine.filter(r => !live.includes(r));
  $v.innerHTML = '<header class="band pad"><div class="row"><span class="logo">내 대여</span></div><p>내가 신청한 옷과 진행 상태예요.</p></header><div class="pad">' + connNote() +
    '<h3 class="sec">진행 중 <span class="c">' + live.length + '</span></h3>' + (live.length ? '<ul class="list">' + live.map(r => rentalCard(r)).join('') + '</ul>' : '<div class="empty">진행 중인 대여가 없어요. 홈에서 상황에 맞는 옷을 추천받아 보세요.</div>') +
    (done.length ? '<h3 class="sec">지난 신청 <span class="c">' + done.length + '</span></h3><ul class="list">' + done.map(r => rentalCard(r)).join('') + '</ul>' : '') + '</div>';
  tabbar();
}

/* ===== S07 거래 상세 (양측 공통) ===== */
function dayStrip(r) {
  const it = L(r.itemId), locks = locksOf(it, r.id), out = [];
  let n = 0;
  for (let d = add(pd(r.start), -2), b = add(pd(r.end), 2); d <= b && n < 18; d = add(d, 1), n++) {
    const s = ymd(d), inReq = s >= r.start && s <= r.end, locked = locks.some(x => s >= x.start && s <= x.end);
    out.push('<div class="day ' + (inReq && locked ? 'clash' : inReq ? 'req' : locked ? 'lock' : '') + '">' + WD[d.getDay()] + '<b>' + d.getDate() + '</b></div>');
  }
  const clash = locks.some(x => overlap(r.start, r.end, x.start, x.end));
  return '<div class="days">' + out.join('') + '</div><div class="legend"><span>■ 신청 기간</span><span>— 다른 확정 대여</span></div>' +
    (r.status === 'pending' ? '<div class="avail ' + (clash ? 'bad' : 'ok') + '">' + (clash ? '✕ 이 기간에 이미 승인된 대여가 있어요. 승인할 수 없어요.' : '✓ 이 기간에 겹치는 확정 대여가 없어요. 승인하면 이 날짜는 다른 사람이 신청할 수 없게 잠겨요.') + '</div>' : '');
}
function vRental() {
  const r = R(route.id);
  if (!r) { if (loaded) go('rentals'); else $v.innerHTML = '<div class="pad"><div class="empty" style="margin-top:24px">불러오는 중이에요…</div></div>'; return; }
  const it = L(r.itemId), owner = r.ownerId === uid, who = owner ? 'owner' : 'borrower';
  const acts = Object.keys(NEXT[r.status] || {}).filter(k => NEXT[r.status][k] === who);
  let h = '<header class="band pad"><div class="row"><button class="back" type="button" data-go="' + (owner ? 'closet' : 'rentals') + '" aria-label="뒤로">‹</button><h2>' + (owner ? '받은 대여 신청' : '내 대여 상세') + '</h2><span class="pillbtn" style="cursor:default">' + LABEL[r.status] + '</span></div></header><div class="pad">' +
    '<div class="box" style="margin-top:16px"><div style="display:grid;grid-template-columns:64px minmax(0,1fr);gap:12px">' + ph(it && it.img, r.itemName).replace('<img', '<img style="width:64px;height:80px;border-radius:8px;object-fit:cover"') +
    '<div><div style="font-weight:800">' + esc(r.itemName) + '</div><div class="meta">' + (owner ? '내가 올린 옷' : '소유자 ' + esc(nm(r.ownerId))) + (it ? ' · ' + esc(it.size) : '') + '</div></div></div>' +
    '<div class="money" style="border:0;padding:10px 0 0;margin:0"><div class="r"><span class="meta">' + (owner ? '신청자' : '소유자') + '</span><span>' + esc(nm(owner ? r.borrowerId : r.ownerId)) + '</span></div><div class="r"><span class="meta">이용 기간</span><span>' + esc(range(r.start, r.end)) + ' · ' + esc(r.days) + '일</span></div></div>' +
    (r.message ? '<div class="box" style="background:var(--bg);border:0;margin-top:8px"><p class="meta">신청자의 말</p><p>' + esc(r.message) + '</p></div>' : '') + '</div>';
  if (owner) {
    h += '<h3 class="sec">일정 확인</h3>' + dayStrip(r) +
      '<h3 class="sec">내 정산 예상</h3><div class="money" style="margin:0"><div class="r"><span>대여료</span><span>' + won(r.rentFee) + '</span></div><div class="r minus"><span>플랫폼 수수료 ' + Math.round(COMMISSION * 100) + '%</span><span>−' + won(r.commission) + '</span></div><div class="r sum"><span>정산 예상</span><span>' + won(r.payout) + '</span></div><p class="help" style="margin:0">수수료율은 시안용 가정값이에요. 배송·세탁 서비스비는 정산에 포함되지 않아요.</p></div>';
  } else {
    h += '<h3 class="sec">결제 예상 금액</h3><div class="money" style="margin:0"><div class="r"><span>대여료</span><span>' + won(r.rentFee) + '</span></div><div class="r"><span>배송·세탁 서비스비</span><span>' + won(r.serviceFee) + '</span></div><div class="r sum"><span>총 예상 금액</span><span>' + won(r.total) + '</span></div><p class="help" style="margin:0">결제는 아직 연결되지 않았어요.</p></div>';
  }
  h += '<h3 class="sec">거래 진행 단계</h3>' + (FLOW.includes(r.status) ? progress(r.status) : '<span class="st ' + r.status + '">' + LABEL[r.status] + '</span>') +
    (['in_transit', 'returning'].includes(r.status) ? '<p class="help">배송 단계는 실제 물류와 연결되지 않은 모의 처리예요.</p>' : '') +
    '<h3 class="sec">상태 기록</h3><ul class="log">' + (r.history || []).map(x => '<li><b>' + LABEL[x.s] + '</b> · ' + (x.by === 'owner' ? '소유자' : '대여자') + ' · ' + new Date(x.at).toLocaleString('ko-KR') + '</li>').join('') + '</ul>';
  if (owner && r.status === 'pending') h += '<div class="callout"><b>승인하면 이렇게 지켜드려요</b>전달 전 상태 사진을 거래 기록에 남기고, 반납 후 사진과 비교할 수 있어요. 파손·분실은 신고해 처리 상태를 확인해요.</div>';
  $v.innerHTML = h + '</div>';
  if (!acts.length) { tabbar(); return; }
  const btns = acts.map(a => ({ a, ghost: a === 'rejected' || a === 'cancelled' })).sort((x, y) => (y.ghost ? 1 : 0) - (x.ghost ? 1 : 0));
  cta(btns.map(b => '<button class="btn' + (b.ghost ? ' ghost' : '') + '" type="button" data-tr="' + b.a + '" data-id="' + esc(r.id) + '"' + (busy ? ' disabled' : '') + '>' + ACTION[b.a] + '</button>').join(''));
}

/* ===== S08 내 옷장 (Owner) ===== */
function vCloset() {
  const inbox = rentals.filter(r => r.ownerId === uid && r.status === 'pending');
  const live = rentals.filter(r => r.ownerId === uid && LOCKING.includes(r.status));
  const mine = listings.filter(it => it.ownerId === uid);
  const earned = rentals.filter(r => r.ownerId === uid && r.status === 'completed').reduce((s, r) => s + (r.payout || 0), 0);
  $v.innerHTML = '<header class="band pad"><div class="row"><span class="logo">내 옷장</span><button class="pillbtn" type="button" data-go="register">옷 올리기</button></div><p>' + esc(myName || '나') + ' 님 · 올린 옷 ' + mine.length + '벌 · 완료된 거래 정산 예상 ' + won(earned) + ' · <button class="small" type="button" data-go="nick" style="padding:2px 10px">닉네임 변경</button></p></header><div class="pad">' + connNote() +
    '<h3 class="sec">받은 대여 신청 <span class="c">' + inbox.length + '</span></h3>' + (inbox.length ? '<ul class="list">' + inbox.map(r => rentalCard(r, 'owner')).join('') + '</ul>' : '<div class="empty">승인을 기다리는 신청이 없어요.</div>') +
    (live.length ? '<h3 class="sec">진행 중인 거래 <span class="c">' + live.length + '</span></h3><ul class="list">' + live.map(r => rentalCard(r, 'owner')).join('') + '</ul>' : '') +
    '<h3 class="sec">내가 올린 옷 <span class="c">' + mine.length + '</span></h3>' + (mine.length ? '<ul class="list">' + mine.map(it =>
      '<li class="item" style="cursor:default">' + ph(it.img, it.name) + '<span class="b"><span class="st ' + (it.status === 'active' ? 'active' : 'paused') + '">' + (it.status === 'active' ? '게시 중' : '대여 중지') + '</span><span class="t">' + esc(it.name) + '</span><span class="meta">' + esc(it.category) + ' · ' + esc(it.size) + ' · ' + won(it.price) + ' / 일</span>' +
      '<span class="minirow"><button class="small" type="button" data-open="' + esc(it.id) + '">보기</button><button class="small" type="button" data-pause="' + esc(it.id) + '"' + (busy ? ' disabled' : '') + '>' + (it.status === 'active' ? '대여 중지' : '대여 재개') + '</button><button class="small danger" type="button" data-del="' + esc(it.id) + '"' + (busy ? ' disabled' : '') + '>삭제</button></span></span></li>'
    ).join('') + '</ul>' : '<div class="empty">아직 올린 옷이 없어요.<br>자주 입지 않는 옷을 올리고 대여 수익을 받아 보세요.</div>') + '</div>';
  tabbar();
}
// Listing.setAvailability
async function togglePause(id) {
  const it = L(id); if (!it || it.ownerId !== uid || busy) return;
  busy = true; render();
  try {
    await fs.updateDoc(fs.doc(db, 'listings', id), { status: it.status === 'active' ? 'paused' : 'active', updatedAt: Date.now() });
    toast(it.status === 'active' ? '대여를 중지했어요. 탐색과 추천에서 빠져요.' : '다시 게시했어요.');
  } catch (e) { toast(dbErr(e), true); }
  busy = false; render();
}
async function delListing(id) {
  const it = L(id); if (!it || it.ownerId !== uid || busy) return;
  if ((it.locks || []).length || rentals.some(r => r.itemId === id && r.status === 'pending')) {
    toast('처리 중인 신청이나 진행 중인 거래가 있어서 삭제할 수 없어요. 먼저 대여를 중지해 주세요.', true); return;
  }
  if (delArm !== id) { delArm = id; toast('한 번 더 누르면 "' + it.name + '"이(가) 삭제돼요.'); setTimeout(() => { if (delArm === id) delArm = null; }, 4000); return; }
  delArm = null; busy = true; render();
  try {
    if (it.condCount) await fs.deleteDoc(fs.doc(db, 'listingPhotos', id));
    await fs.deleteDoc(fs.doc(db, 'listings', id));
    toast('삭제했어요.');
  } catch (e) { toast(dbErr(e), true); }
  busy = false; render();
}

/* ===== S09 의류 등록 (BH-06) ===== */
function vRegister() {
  const r = reg, t = today();
  $v.innerHTML = '<header class="band pad"><div class="row"><button class="back" type="button" data-go="back" aria-label="뒤로">‹</button><h2>내 옷장 올리기</h2></div><p>대여자가 가장 걱정한 위생·사이즈·상태 정보를 함께 남겨 주세요.</p></header>' +
    '<form class="pad" id="regf" novalidate>' +
    '<div class="q"><span class="lab">대표 사진 (착용컷)</span><label class="drop" for="pmain">' + (r.main ? '<img src="' + r.main + '" alt="대표 사진">' : '') + '<span' + (r.main ? ' hidden' : '') + '><b>사진 올리기</b>JPG·PNG·WEBP, 10MB 이하</span><input type="file" id="pmain" accept="image/jpeg,image/png,image/webp"></label><p class="err" id="e_main"></p></div>' +
    '<div class="q"><span class="lab">상태 사진 <span class="meta">(최대 3장 · 보풀·얼룩·흠집이 잘 보이게)</span></span><div class="condup">' + r.cond.map((s, i) => '<div class="cell"><img src="' + s + '" alt="상태 사진 ' + (i + 1) + '"><button type="button" data-rmcond="' + i + '" aria-label="삭제">✕</button></div>').join('') +
    (r.cond.length < 3 ? '<label class="add" for="pcond">+<input type="file" id="pcond" accept="image/jpeg,image/png,image/webp"></label>' : '') + '</div><p class="err" id="e_cond"></p></div>' +
    '<div class="q"><label for="rname">옷 이름</label><input class="inp" id="rname" maxlength="40" placeholder="예: 미디 원피스" value="' + esc(r.name) + '"><p class="err" id="e_name"></p></div>' +
    '<div class="q two"><div class="field"><label for="rcat">카테고리</label><select class="inp" id="rcat">' + CATS.map(c => '<option' + (c === r.cat ? ' selected' : '') + '>' + c + '</option>').join('') + '</select></div><div class="field"><label for="rsize">표기 사이즈</label><select class="inp" id="rsize">' + SIZES.map(c => '<option' + (c === r.size ? ' selected' : '') + '>' + c + '</option>').join('') + '</select></div></div>' +
    '<div class="q"><span class="lab">어울리는 자리 <span class="meta">(여러 개 선택)</span></span>' + chipGroup('rocc', OCC, r.occ, true) + '</div>' +
    '<div class="q"><span class="lab">분위기 <span class="meta">(여러 개 선택)</span></span>' + chipGroup('rmood', MOODS, r.mood, true) + '<p class="err" id="e_tags"></p></div>' +
    '<div class="q"><label for="rprice">1일 대여료 (원)</label><input class="inp" id="rprice" type="number" inputmode="numeric" min="1000" max="' + MAX_PRICE + '" step="500" value="' + esc(r.price) + '"><p class="help" id="h_price"></p><p class="err" id="e_price"></p></div>' +
    '<div class="q"><span class="lab">세탁 기록</span><div class="two"><div class="field"><label for="rwd">마지막 세탁일</label><input class="inp" type="date" id="rwd" max="' + ymd(t) + '" value="' + esc(r.wdate) + '"></div><div class="field"><label for="rwm">세탁 방법</label><select class="inp" id="rwm">' + WASH.map(c => '<option' + (c === r.wmethod ? ' selected' : '') + '>' + c + '</option>').join('') + '</select></div></div><p class="err" id="e_wash"></p></div>' +
    '<div class="q"><span class="lab">실측 (cm) <span class="meta">(선택 · 사이즈 걱정을 줄여 줘요)</span></span><div class="three"><div class="field"><label for="rml">총장</label><input class="inp" id="rml" type="number" inputmode="decimal" min="1" max="250" value="' + esc(r.ml) + '"></div><div class="field"><label for="rms">어깨</label><input class="inp" id="rms" type="number" inputmode="decimal" min="1" max="100" value="' + esc(r.ms) + '"></div><div class="field"><label for="rmc">가슴</label><input class="inp" id="rmc" type="number" inputmode="decimal" min="1" max="100" value="' + esc(r.mc) + '"></div></div><p class="err" id="e_meas"></p></div>' +
    '<div class="q"><label for="rmemo">상태 메모</label><textarea class="inp" id="rmemo" maxlength="300" placeholder="착용 횟수, 보풀·얼룩 여부, 소재 등">' + esc(r.memo) + '</textarea></div>' +
    '</form>';
  cta('<button class="btn ghost" type="button" data-go="back">취소</button><button class="btn" type="button" data-savereg="1"' + (busy ? ' disabled' : '') + '>' + (busy ? '올리는 중…' : '내 옷장에 올리기') + '</button>');
  const map = { rname: 'name', rcat: 'cat', rsize: 'size', rprice: 'price', rwd: 'wdate', rwm: 'wmethod', rml: 'ml', rms: 'ms', rmc: 'mc', rmemo: 'memo' };
  Object.keys(map).forEach(k => {
    const el = document.getElementById(k);
    el.addEventListener('input', () => { reg[map[k]] = el.value; if (k === 'rprice') priceHint(); });
    el.addEventListener('change', () => { reg[map[k]] = el.value; });
  });
  document.getElementById('regf').addEventListener('submit', e => e.preventDefault());
  document.getElementById('pmain').addEventListener('change', e => readImg(e.target.files[0], 640, 95000, 'e_main', d => { reg.main = d; vRegister(); }));
  const pc = document.getElementById('pcond');
  if (pc) pc.addEventListener('change', e => readImg(e.target.files[0], 420, 45000, 'e_cond', d => { reg.cond.push(d); vRegister(); }));
  priceHint();
}
function priceHint() {
  const p = Number(reg.price), el = document.getElementById('h_price'); if (!el) return;
  el.textContent = Number.isFinite(p) && p > 0 ? '3일 대여 시 대여자 총액 ' + won(quote(p, 3).total) + ', 내 정산 예상 ' + won(quote(p, 3).payout) : '';
}
// 사진은 브라우저에서 줄여 Firestore 문서에 저장합니다 (문서 1개 최대 1MB).
function readImg(file, max, budget, errId, cb) {
  const er = document.getElementById(errId);
  if (!file) return;
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { er.textContent = 'JPG, PNG, WEBP 사진만 올릴 수 있어요.'; return; }
  if (file.size > 10 * 1024 * 1024) { er.textContent = '10MB 이하 사진을 올려 주세요.'; return; }
  er.textContent = '사진을 준비하는 중…';
  const fr = new FileReader();
  fr.onerror = () => { er.textContent = '사진을 읽지 못했어요.'; };
  fr.onload = () => {
    const im = new Image();
    im.onerror = () => { er.textContent = '사진을 읽지 못했어요. 다른 사진을 골라 주세요.'; };
    im.onload = () => {
      const k = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas');
      c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0, c.width, c.height);
      let q = 0.82, out = c.toDataURL('image/jpeg', q);
      while (out.length > budget && q > 0.35) { q -= 0.1; out = c.toDataURL('image/jpeg', q); }
      if (out.length > budget * 1.4) { er.textContent = '사진을 충분히 줄이지 못했어요. 다른 사진을 골라 주세요.'; return; }
      er.textContent = ''; cb(out);
    };
    im.src = fr.result;
  };
  fr.readAsDataURL(file);
}
async function saveReg() {
  if (busy) return;
  const r = reg, t = ymd(today());
  let ok = true;
  const E = (id, m) => { const el = document.getElementById(id); if (el) el.textContent = m; if (m) ok = false; };
  const price = Number(r.price), name = r.name.trim();
  E('e_main', r.main ? '' : '대표 사진을 올려 주세요.');
  E('e_name', name.length >= 2 ? '' : '옷 이름을 2자 이상 입력해 주세요.');
  E('e_tags', r.occ.length || r.mood.length ? '' : '추천에 쓰이도록 자리나 분위기를 하나 이상 골라 주세요.');
  E('e_price', Number.isInteger(price) && price >= 1000 && price <= MAX_PRICE ? '' : '대여료는 1,000원~' + won(MAX_PRICE) + ' 사이 정수로 입력해 주세요.');
  E('e_wash', !r.wdate || (pd(r.wdate) && r.wdate <= t) ? '' : '세탁일은 오늘이나 그 이전 날짜여야 해요.');
  const ms = [r.ml, r.ms, r.mc].map(v => v === '' ? null : Number(v));
  E('e_meas', ms.every(v => v === null || (Number.isFinite(v) && v > 0 && v <= 250)) ? '' : '실측은 0보다 큰 숫자(cm)로 입력해 주세요.');
  if (!CATS.includes(r.cat) || !SIZES.includes(r.size)) ok = false;
  if (!ok) { toast('입력한 내용을 확인해 주세요.', true); const f = document.querySelector('.err:not(:empty)'); if (f) f.scrollIntoView({ block: 'center' }); return; }
  busy = true; vRegister();
  const id = nid('l'), now = Date.now();
  try {
    if (r.cond.length) await fs.setDoc(fs.doc(db, 'listingPhotos', id), { ownerId: uid, photos: r.cond.slice(0, 3) });
    await fs.setDoc(fs.doc(db, 'listings', id), {
      ownerId: uid, name, category: r.cat, size: r.size, occasions: [...r.occ], moods: [...r.mood], price,
      laundry: { date: r.wdate || '', method: r.wdate ? r.wmethod : '' },
      measure: { length: ms[0] || 0, shoulder: ms[1] || 0, chest: ms[2] || 0 },
      condition: r.memo.trim().slice(0, 300), img: r.main, condCount: r.cond.length,
      status: 'active', locks: [], createdAt: now, updatedAt: now
    });
    reg = null; busy = false; backStack = []; go('closet'); toast('"' + name + '"을(를) 올렸어요. 이제 추천과 탐색에 보여요.');
  } catch (e) { busy = false; toast(dbErr(e), true); vRegister(); }
}

/* ===== 렌더 & 이벤트 ===== */
function render() {
  const v = route.v;
  if (TABS.includes(v)) lastTab = v;
  if (v === 'nick') vNick();
  else if (v === 'reco') vReco();
  else if (v === 'explore') vExplore();
  else if (v === 'detail') vDetail();
  else if (v === 'request') vRequest();
  else if (v === 'rentals') vRentals();
  else if (v === 'rental') vRental();
  else if (v === 'closet') vCloset();
  else if (v === 'register') vRegister();
  else vHome();
}
// 실시간 데이터가 바뀌었을 때: 입력 중인 화면은 그대로 두고 나머지만 다시 그림
function refresh() {
  if (['register', 'request', 'nick'].includes(route.v)) return;
  if (route.v === 'home') { tabbar(); return; }
  render();
}
document.addEventListener('click', e => {
  const t = e.target.closest('[data-go],[data-open],[data-chip],[data-reco],[data-submitreq],[data-tr],[data-pause],[data-del],[data-savereg],[data-ph],[data-rmcond]');
  if (!t || t.disabled) return;
  const d = t.dataset;
  if (d.go) {
    if (d.go === 'back') { const p = backStack.pop(); go(p ? p.v : lastTab, p && p.id); return; }
    if (d.go === 'request' && !uid) return;
    if (['detail', 'request', 'rental', 'register', 'reco', 'nick'].includes(d.go)) backStack.push({ v: route.v, id: route.id });
    else backStack = [];
    go(d.go, d.id);
  } else if (d.open) { backStack.push({ v: route.v, id: route.id }); go('detail', d.open); }
  else if (d.chip) {
    const n = d.chip, val = d.val;
    if (n === 'occ' || n === 'mood' || n === 'size') { crit[n] = crit[n] === val ? '' : val; vHome(); }
    else if (n === 'budget') { crit.budget = val; vHome(); }
    else if (n === 'excat') { ex.cat = val; vExplore(); }
    else if (n === 'exsize') { ex.size = val; vExplore(); }
    else if (n === 'rocc' || n === 'rmood') {
      const arr = reg[n === 'rocc' ? 'occ' : 'mood'], i = arr.indexOf(val);
      if (i >= 0) arr.splice(i, 1); else arr.push(val);
      t.setAttribute('aria-pressed', String(i < 0));
      const et = document.getElementById('e_tags'); if (et) et.textContent = '';
    }
  }
  else if (d.reco) { backStack = [{ v: 'home' }]; go('reco'); }
  else if (d.submitreq) submitRequest();
  else if (d.tr) transition(d.id, d.tr);
  else if (d.pause) togglePause(d.pause);
  else if (d.del) delListing(d.del);
  else if (d.savereg) saveReg();
  else if (d.ph) { photoSel = Number(d.ph); vDetail(); }
  else if (d.rmcond) { reg.cond.splice(Number(d.rmcond), 1); vRegister(); }
});

/* ===== 데이터 연결 (Firebase) ===== */
function loadNames() {
  const ids = new Set();
  listings.forEach(x => ids.add(x.ownerId));
  rentals.forEach(x => { ids.add(x.ownerId); ids.add(x.borrowerId); });
  ids.forEach(k => {
    if (!k || k === uid || k in names) return;
    names[k] = '';
    fs.getDoc(fs.doc(db, 'users', k)).then(s => { if (s.exists() && s.data().nickname) { names[k] = s.data().nickname; refresh(); } }).catch(() => {});
  });
}
const rows = s => s.docs.map(d => ({ ...d.data(), id: d.id }));
function mergeRentals() {
  const m = new Map();
  [...rentalsB, ...rentalsO].forEach(r => m.set(r.id, r));
  rentals = [...m.values()].sort((a, b) => b.createdAt - a.createdAt);
}

async function boot() {
  const h0 = (location.hash || '').slice(1);
  if (TABS.includes(h0)) route.v = h0;
  render();
  if (!firebaseConfig || !firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith('YOUR')) { conn = 'config'; loaded = true; render(); return; }
  let appM, authM;
  try {
    [appM, authM, fs] = await Promise.all([import(FB + 'firebase-app.js'), import(FB + 'firebase-auth.js'), import(FB + 'firebase-firestore.js')]);
    const app = appM.initializeApp(firebaseConfig);
    auth = authM.getAuth(app); db = fs.getFirestore(app);
  } catch (e) { console.error(e); conn = 'error'; loaded = true; render(); return; }

  const tm = setTimeout(() => { if (conn === 'connecting') { conn = 'slow'; refresh(); } }, 10000);
  const fail = err => { console.error(err); clearTimeout(tm); conn = 'error'; loaded = true; render(); };

  authM.onAuthStateChanged(auth, async u => {
    if (!u) { authM.signInAnonymously(auth).catch(fail); return; }
    if (uid === u.uid) return;
    uid = u.uid;
    try {
      const me = await fs.getDoc(fs.doc(db, 'users', uid));
      myName = me.exists() ? me.data().nickname || '' : '';
      names[uid] = myName;
    } catch (e) { fail(e); return; }

    fs.onSnapshot(fs.query(fs.collection(db, 'listings'), fs.orderBy('createdAt', 'desc'), fs.limit(500)), s => {
      listings = rows(s); loaded = true; if (conn !== 'error') conn = 'ok'; clearTimeout(tm);
      loadNames(); refresh();
    }, fail);
    // 보안 규칙상 본인이 대여자이거나 소유자인 신청만 읽을 수 있어 두 개로 나눠 구독
    fs.onSnapshot(fs.query(fs.collection(db, 'rentals'), fs.where('borrowerId', '==', uid)), s => { rentalsB = rows(s); mergeRentals(); loadNames(); refresh(); }, fail);
    fs.onSnapshot(fs.query(fs.collection(db, 'rentals'), fs.where('ownerId', '==', uid)), s => { rentalsO = rows(s); mergeRentals(); loadNames(); refresh(); }, fail);

    if (!myName) { backStack = [{ v: route.v }]; go('nick'); } else render();
  });
}
boot();
