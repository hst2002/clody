// Clody · Cycle 3 — 팀원 UI(대여하기·내 대여·의상 관리) + Firebase Firestore 저장 + 닉네임 로그인
import { firebaseConfig } from './firebase-config.js';

const FB = 'https://www.gstatic.com/firebasejs/10.12.2/';
const SESSION_KEY = 'clody-nickname';
const SERVICE_FEE = 8000;
const PLATFORM_RATE = 0.2;
const DAY_MS = 86400000;
const NICK_RULE = /^[가-힣A-Za-z0-9_]{2,12}$/;
const situations = ['데이트', '졸업식', '공연', '모임', '직접 입력'];
const moods = ['단정한', '포근한', '시크한'];
const sizes = ['S', 'M', 'L'];
const statusLabels = {pending:'승인 대기', approved:'예약 확정', rejected:'거절됨', cancelled:'취소됨', delivered:'전달 완료', returned:'반납 완료'};
const transitions = {pending:['approved','rejected','cancelled'], approved:['delivered'], delivered:['returned']};
const actorOf = {approved:'owner', rejected:'owner', delivered:'owner', returned:'owner', cancelled:'renter'};
const loginRequired = ['trips','status','owner','review','listing','preview','request'];

const app = document.querySelector('#app');
let fs = null, db = null;                 // Firestore 모듈과 인스턴스
let me = null;                            // 로그인한 사용자 {key, nickname}
let listings = [], rentalsR = [], rentalsO = [];
let loaded = false, mineLoaded = false, conn = 'connecting', checkingSession = !!readSession();
let unsubMine = [];
let criteria = defaults();
let listingDraft = null, afterLogin = '', toastTimer = null;

/* ===== 세션 (이 브라우저에 로그인한 닉네임 기억) ===== */
function readSession() { try { return localStorage.getItem(SESSION_KEY) || ''; } catch { return ''; } }
function writeSession(key) { try { localStorage.setItem(SESSION_KEY, key); } catch { /* 저장 불가 시 새로고침하면 다시 로그인 */ } }
function clearSession() { try { localStorage.removeItem(SESSION_KEY); } catch { /* 무시 */ } }

/* ===== 데이터 조회 ===== */
function allItems() { return listings; }
function getItem(id) { return listings.find(item => item.id === id); }
function allRequests() {
  const map = new Map();
  [...rentalsR, ...rentalsO].forEach(r => map.set(r.id, r));
  return [...map.values()].sort((a,b) => (b.createdAt||0) - (a.createdAt||0));
}
function requestById(id) { return allRequests().find(r => r.id === id); }
function itemFor(r) { return getItem(r.itemId) ?? {id:r.itemId, name:r.itemName, image:'', size:'', ownerName:r.ownerName}; }
function nextId() { return (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9-]/g,''); }

/* ===== 날짜·금액 ===== */
function dateOffset(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}
function defaults() { return {occasion:'데이트', mood:'단정한', from:dateOffset(2), to:dateOffset(4), min:30000, max:50000, size:'M', custom:''}; }
function parseDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const stamp = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0,10) === value ? stamp : NaN;
}
function daysOf(from,to) { return (parseDay(to)-parseDay(from))/DAY_MS+1; }
function validateDates(from,to) {
  const days = daysOf(from,to);
  if (!Number.isInteger(days) || days < 1 || days > 30) throw new Error('시작일부터 반납일까지 1~30일 이내로 선택해 주세요.');
  if (from < dateOffset(0)) throw new Error('지난 날짜에는 대여를 신청할 수 없어요.');
  return days;
}
function dateLabel(from,to) {
  const short = date => `${Number(date.slice(5,7))}.${Number(date.slice(8,10))}`;
  return `${short(from)}–${short(to)} · ${daysOf(from,to)}일`;
}
function overlaps(a,b) { return a.from <= b.to && b.from <= a.to; }
// 예약 잠금(Inventory Lock): 승인된 기간은 의류 문서의 locks 배열에 기록
function isOccupied(itemId, period, skipId) {
  return (getItem(itemId)?.locks ?? []).some(l => l.rid !== skipId && overlaps(period,l));
}
function quote(item, period) {
  const days = daysOf(period.from,period.to);
  const rental = item.daily * days;
  const fee = Math.round(rental * PLATFORM_RATE);
  return {rental, service:SERVICE_FEE, total:rental+SERVICE_FEE, fee, net:rental-fee};
}
function recommendation(item) {
  const exactOccasion = item.occasions.includes(criteria.occasion);
  const exactMood = item.moods.includes(criteria.mood);
  const input = criteria.custom.toLowerCase();
  const customMatch = criteria.occasion === '직접 입력' && input &&
    [item.name,...item.occasions,...item.moods].some(word => input.includes(word.toLowerCase()));
  const score = (exactOccasion ? 4 : 0) + (exactMood ? 2 : 0) + (customMatch ? 4 : 0);
  const why = exactOccasion && exactMood ? `${criteria.occasion}에 어울리는 ${criteria.mood} 분위기의 옷이에요.`
    : exactOccasion ? `${criteria.occasion}에 입기 좋은 옷이에요.`
    : exactMood ? `${criteria.mood} 분위기에 맞는 옷이에요.`
    : customMatch ? '입력한 상황과 맞는 상품이에요.' : '선택한 날짜·사이즈·총액 조건에 맞아요.';
  return {score,why};
}

/* ===== 화면 조각 ===== */
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const won = amount => `${new Intl.NumberFormat('ko-KR').format(amount)}원`;
const href = (name,id) => `#${name}${id ? '/'+encodeURIComponent(id) : ''}`;
function route() {
  const [name,id] = location.hash.slice(1).split('/');
  try { return [name || 'home', decodeURIComponent(id || '')]; }
  catch { return ['home','']; }
}
function go(name,id) { const target = href(name,id); if (location.hash === target) render(); else location.hash = target; }
function announce(text) { document.querySelector('#announcement').textContent = text; }
function toast(text, bad=false) {
  const el = document.querySelector('#toast');
  el.textContent = text; el.className = 'toast' + (bad ? ' bad' : ''); el.hidden = false; announce(text);
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, bad ? 4500 : 2800);
}
function pill(text,type='') { return `<span class="pill ${type}">${esc(text)}</span>`; }
function statusPill(status) { return pill(statusLabels[status], ['approved','delivered','returned'].includes(status) ? 'good' : 'pink'); }
function safeSrc(src) { return typeof src === 'string' && (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(src) || /^\.\/assets\/[\w.-]+$/.test(src)) ? src : ''; }
function picture(item,klass='') {
  const src = safeSrc(item.image);
  return src ? `<img class="${klass}" src="${src}" alt="${esc(item.name)}">` : `<div class="${klass} img-ph" role="img" aria-label="${esc(item.name)} 사진 없음"></div>`;
}
function button(text,target,variant='primary') { return `<a class="button ${variant}" href="${target}">${text}</a>`; }
function intro(title,sub='',back='',backText='돌아가기') {
  return `${back ? `<a class="back" href="${back}">‹ ${backText}</a>` : ''}
    <div class="intro"><h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</div>`;
}
function field(label,name,type,value='',attrs='') {
  return `<label class="field">${label}<input name="${name}" type="${type}" value="${esc(value)}" ${attrs}></label>`;
}
function dateFields(period) {
  return `<div class="field-grid">${field('이용 시작일','from','date',period.from,`required min="${dateOffset(0)}"`)}
    ${field('반납일','to','date',period.to,`required min="${dateOffset(0)}"`)}</div>`;
}
function chips(label,name,options,selected) {
  return `<fieldset><legend>${label}</legend><div class="chips">${options.map(value => `<label class="chip"><input type="radio" name="${name}" value="${esc(value)}" ${value === selected ? 'checked' : ''} required><span>${esc(value)}</span></label>`).join('')}</div></fieldset>`;
}
const formError = '<p class="error" data-error hidden role="alert"></p>';
const loading = (text='불러오는 중이에요…') => `<section class="panel empty"><p class="muted">${text}</p></section>`;
function connNotice() {
  if (conn === 'config') return `<div class="notice conn-notice"><strong>Firebase 연결 설정이 필요해요.</strong><p><code>firebase-config.js</code>에 Firebase 프로젝트 값을 넣고, 익명 로그인과 Firestore를 켜 주세요. 자세한 방법은 README.md에 있어요.</p></div>`;
  if (conn === 'error') return `<div class="notice conn-notice"><strong>서버에 연결하지 못했어요.</strong><p>새로고침하거나 Firebase 설정(익명 로그인, 보안 규칙 게시)을 확인해 주세요.</p></div>`;
  if (conn === 'slow') return `<div class="notice conn-notice"><strong>서버 응답이 늦어요.</strong><p>보이는 내용이 최신이 아닐 수 있어요.</p></div>`;
  return '';
}

/* ===== 로그인 ===== */
function login() {
  return intro('로그인','닉네임만 입력하면 바로 시작할 수 있어요.')+
  `<div class="split"><form id="login-form" class="panel stack">
    <h2>닉네임으로 로그인</h2>
    ${field('닉네임','nickname','text','','required maxlength="12" autocomplete="nickname" placeholder="예: 말린꽃감"')}
    <p class="small">한글, 영문, 숫자, 밑줄(_)로 2~12자</p>
    ${formError}<button class="button primary full">로그인</button>
  </form><section class="panel stack"><h2>이렇게 동작해요</h2>
    <div class="notice"><strong>처음 쓰는 닉네임이면</strong><p>새 계정이 만들어져요.</p></div>
    <div class="notice green"><strong>이미 있는 닉네임이면</strong><p>그 닉네임으로 등록한 옷과 대여 신청 정보를 불러와요.</p></div>
    <p class="small">비밀번호가 없는 시연용 로그인이에요. 같은 닉네임을 입력하면 누구나 그 계정을 쓸 수 있어요.</p>
  </section></div>`;
}

/* ===== 대여자 화면 ===== */
function home() {
  return `<div class="cover-grid">
    <section class="hero"><span class="eyebrow">CLODY · 옷을 빌리는 방법</span>
      <h1>필요한 스타일,<br>누군가의 옷장에서</h1>
      <p>데이트, 졸업식, 공연. 입을 상황부터 알려주세요.</p>
      <div class="hero-photo"><img src="./assets/dress.webp" alt="미디 원피스 착용 예시"><div class="hero-caption"><b>미디 원피스</b><span>3일 대여 예시 · 38,000원</span></div></div>
    </section>
    <section class="panel"><form id="search-form" class="find-form stack">
      <h2>어떤 옷을 찾으세요?</h2>
      ${chips('어떤 자리인가요?','occasion',situations,criteria.occasion)}
      <div data-custom ${criteria.occasion === '직접 입력' ? '' : 'hidden'}>${field('입을 상황','custom','text',criteria.custom,'maxlength="50" placeholder="예: 친구 졸업식"')}</div>
      ${chips('원하는 분위기','mood',moods,criteria.mood)}
      ${dateFields(criteria)}
      <div class="field-grid">
        ${field('최소 예산 (원)','min','number',criteria.min,'min="0" max="10000000" required')}
        ${field('최대 예산 (원)','max','number',criteria.max,'min="0" max="10000000" required')}
      </div>
      ${chips('내 사이즈','size',sizes,criteria.size)}
      ${formError}<button class="button primary full">이 조건으로 추천받기 →</button>
      <p class="small">예산은 배송·세탁비를 포함한 총액 기준이에요.</p>
    </form></section>
  </div>`;
}
function results() {
  if (!loaded) return intro('옷을 불러오는 중이에요','',href('home'),'조건 수정')+loading();
  const valid = criteria.from >= dateOffset(0);
  const items = valid ? allItems().filter(item => {
    const cost = quote(item,criteria).total;
    return item.size === criteria.size && cost >= criteria.min && cost <= criteria.max && !isOccupied(item.id,criteria);
  }).map(item => ({item,...recommendation(item)})).sort((a,b) => b.score-a.score) : [];
  const empty = allItems().length
    ? `<section class="panel empty"><h2>조건에 맞는 옷이 없어요</h2><p>예산을 넓히거나 날짜와 사이즈를 바꿔보세요.</p>${button('조건 다시 선택',href('home'))}</section>`
    : `<section class="panel empty"><h2>아직 등록된 옷이 없어요</h2><p>의상 관리에서 첫 옷을 등록해 보세요.</p>${button('빌려줄 옷 등록',href('listing'))}</section>`;
  return intro(`조건에 맞는 옷 ${items.length}벌`,'입력한 날짜·사이즈·예산을 기준으로, 상황과 분위기에 가까운 옷을 먼저 보여드려요.',href('home'),'조건 수정')+
  `<div class="chips" style="margin-bottom:16px">${pill(criteria.occasion === '직접 입력' ? criteria.custom : criteria.occasion)}${pill(criteria.mood)}${pill(dateLabel(criteria.from,criteria.to))}${pill(criteria.size)}${pill(won(criteria.min)+' – '+won(criteria.max))}</div>`+
  (items.length ? `<div class="result-grid">${items.map(({item,score,why},i) => {
    const price = quote(item,criteria);
    return `<article class="item-card"><a class="item-photo" href="${href('item',item.id)}" aria-label="${esc(item.name)} 상세">${picture(item)}${i === 0 && score > 0 ? pill('가장 잘 맞아요','pink') : ''}</a>
    <div class="item-copy"><h2>${esc(item.name)}</h2><span class="small">${esc(item.ownerName)} · ${esc(item.size)} 사이즈</span>
    <p>${esc(why)}</p><strong class="money">총 ${won(price.total)}</strong><span class="small">대여료 ${won(price.rental)} + 배송·세탁 ${won(price.service)}</span>
    ${button('상품 상세 보기',href('item',item.id),'secondary')}</div></article>`;
  }).join('')}</div>` : empty);
}
function measurements(item) {
  const labels = {length:'총장',shoulder:'어깨',chest:'가슴 단면'};
  const rows = Object.entries(item.measurements ?? {}).filter(([,value]) => value);
  return rows.length ? rows.map(([k,v]) => `<div><dt>${labels[k]}</dt><dd>${esc(v)} cm</dd></div>`).join('') : '<div><dt>실측</dt><dd>미등록</dd></div>';
}
function borrowerPrice(price) {
  return `<dl class="price-list"><div><dt>대여료</dt><dd>${won(price.rental)}</dd></div><div><dt>배송·세탁 서비스비</dt><dd>${won(price.service)}</dd></div><div class="total"><dt>총 예상 금액</dt><dd data-total>${won(price.total)}</dd></div></dl>`;
}
function detail(item) {
  const mine = me && item.ownerKey === me.key;
  return intro(esc(item.name),`${esc(item.ownerName)} · 표기 사이즈 ${esc(item.size)}`,href('results'),'추천 결과')+
  `<div class="split"><section>${picture(item,'product-image')}</section>
  <section class="panel stack"><h2>대여 전에 확인하세요</h2>
  <div class="notice green"><strong>${esc(item.clean)}</strong><p>${esc(item.condition)}</p></div>
  <div><h3>의류 실측</h3><dl class="price-list" style="margin-top:10px">${measurements(item)}</dl></div>
  <hr class="divider"><details><summary>파손·분실 책임 기준</summary><p>전달 전과 반납 후 상태를 사진으로 비교합니다. 새 얼룩, 훼손 또는 분실이 발생하면 양쪽이 사진과 상황을 공유하고 처리 범위를 협의합니다.</p></details>
  <div class="hero-price">${borrowerPrice(quote(item,criteria))}</div>
  <p class="small">${dateLabel(criteria.from,criteria.to)} 기준 · 신청 후 소유자 승인 필요</p>
  ${mine ? `<div class="notice"><strong>내가 등록한 옷이에요.</strong><p>받은 신청은 의상 관리에서 확인할 수 있어요.</p></div>${button('의상 관리로',href('owner'),'secondary')}` : button(me ? '대여 신청하기' : '로그인하고 대여 신청하기',href('request',item.id))}</section></div>`;
}
function requestForm(item) {
  return intro('대여 신청',`${esc(item.name)} · 사이즈 ${esc(item.size)}`,href('item',item.id),'상품 상세')+
  `<div class="split"><form id="request-form" data-id="${esc(item.id)}" class="panel stack">
    <h2>이용 기간과 신청 내용</h2>${dateFields(criteria)}
    <label class="field">소유자에게 전할 말 (선택)<textarea name="note" maxlength="250" rows="3" placeholder="예: 주말 모임에 입을 예정이에요."></textarea></label>
    <label class="confirm-checkbox"><input name="confirm" type="checkbox" required>상품 상태와 파손·분실 책임 기준을 확인했어요.</label>
    ${formError}<button class="button primary full">소유자에게 신청하기</button>
  </form><section class="panel stack"><h2>예상 결제 금액</h2><div id="request-quote" class="hero-price">${borrowerPrice(quote(item,criteria))}</div>
  <div class="notice"><strong>신청하면 먼저 승인 대기 상태가 돼요.</strong><p>소유자가 승인하면 예약 상태가 바뀝니다. 이 데모에서는 실제 결제가 이루어지지 않아요.</p></div></section></div>`;
}
function requestList(records, role) {
  if (!mineLoaded) return loading();
  return records.length ? `<div class="request-list">${records.map(r => {
    const item = itemFor(r);
    const who = role === 'owner' ? `신청자 ${esc(r.renterName)} · ` : '';
    return `<a class="request-row" href="${href(role === 'owner' ? 'review' : 'status',r.id)}">${picture(item)}<span><strong>${esc(item.name)}</strong><span class="small">${who}${dateLabel(r.from,r.to)} · ${won(role === 'owner' ? r.price.net : r.price.total)}</span></span>${statusPill(r.status)}</a>`;
  }).join('')}</div>` : `<div class="empty"><p class="muted">${role === 'owner' ? '다른 사용자가 내 옷을 신청하면 여기에 표시돼요.' : '아직 대여 신청이 없어요.'}</p>${role === 'renter' ? button('옷 찾아보기',href('home'),'secondary') : ''}</div>`;
}
function trips() {
  const mine = allRequests().filter(r => r.renterKey === me.key);
  return intro('내 대여',`${esc(me.nickname)} 님이 신청한 대여예요. 신청부터 승인, 반납까지 현재 상태를 확인하세요.`)+`<section class="panel">${requestList(mine,'renter')}</section>`;
}
function stateTitle(status) {
  return {pending:'소유자 승인 대기 중',approved:'대여가 확정됐어요',rejected:'대여가 거절됐어요',cancelled:'대여 신청이 취소됐어요',delivered:'옷 전달을 완료했어요',returned:'반납을 완료했어요'}[status];
}
function historyList(r) {
  return (r.history ?? []).length ? `<ul class="history">${r.history.map(h => `<li><b>${esc(statusLabels[h.status])}</b> · ${esc(h.by)} · ${new Date(h.at).toLocaleString('ko-KR')}</li>`).join('')}</ul>` : '';
}
function requestStatus(r) {
  const item = itemFor(r);
  const steps = ['신청 접수','소유자 확인','예약 결과'];
  const current = r.status === 'pending' ? 1 : 2;
  return intro(stateTitle(r.status),`${esc(item.name)} · ${dateLabel(r.from,r.to)} · 소유자 ${esc(r.ownerName)}`,href('trips'),'내 대여')+
  `<div class="split"><section class="panel stack"><h2>대여 진행 상태</h2><div class="steps">${steps.map((s,i)=>`<span class="${i === current ? 'active' : ''}">${i+1}. ${s}</span>`).join('')}</div>
    <div>${statusPill(r.status)}</div>
    <p class="muted">${r.status === 'pending' ? '소유자가 이 신청에 응답하면 여기에 결과가 바로 표시돼요.' : '이 신청의 최신 상태예요.'}</p>
    ${historyList(r)}
    ${r.status === 'pending' ? `<div class="actions"><button class="text-button" data-action="cancelled" data-id="${esc(r.id)}">신청 취소</button></div>` : button('다른 옷 찾아보기',href('home'),'secondary')}${formError}
  </section><section class="panel"><h2>대여 금액</h2>${borrowerPrice(r.price)}</section></div>`;
}

/* ===== 소유자 화면 ===== */
function owner() {
  const received = allRequests().filter(r => r.ownerKey === me.key);
  const wardrobe = allItems().filter(item => item.ownerKey === me.key);
  return intro('의상 관리',`${esc(me.nickname)} 님의 옷장과 받은 신청을 확인하세요.`)+
  `<div class="split"><section class="panel"><h2>받은 대여 신청</h2>${requestList(received,'owner')}</section>
    <section class="panel stack"><h2>내 옷장</h2>
    ${!loaded ? loading() : wardrobe.length ? `<div class="wardrobe-grid">${wardrobe.map(item => `<a class="wardrobe" href="${href('item',item.id)}">${picture(item)}<strong>${esc(item.name)}</strong><p class="small">${esc(item.size)} · 하루 ${won(item.daily)}</p></a>`).join('')}</div>` : '<p class="muted">아직 등록한 옷이 없어요.</p>'}
    ${button('빌려줄 옷 등록',href('listing'))}</section></div>`;
}
function ownerReview(r) {
  const item = itemFor(r);
  const conflict = isOccupied(r.itemId,r,r.id);
  let actions = '';
  if (r.status === 'pending') actions = `<button class="button secondary" data-action="rejected" data-id="${esc(r.id)}">거절</button><button class="button primary" data-action="approved" data-id="${esc(r.id)}" ${conflict ? 'disabled' : ''}>대여 승인</button>`;
  if (r.status === 'approved') actions = `<button class="button primary" data-action="delivered" data-id="${esc(r.id)}">전달 완료 표시</button>`;
  if (r.status === 'delivered') actions = `<button class="button primary" data-action="returned" data-id="${esc(r.id)}">반납 완료 표시</button>`;
  return intro('받은 대여 신청',`${esc(item.name)} · ${dateLabel(r.from,r.to)} · 신청자 ${esc(r.renterName)}`,href('owner'),'의상 관리')+
  `<div class="split"><section class="panel stack"><h2>일정 확인</h2><div>${statusPill(r.status)}</div>
   ${r.status === 'pending' ? `<div class="notice ${conflict ? '' : 'green'}"><strong>${conflict ? '같은 기간에 다른 예약이 있어요.' : '겹치는 확정 예약이 없어요.'}</strong><p>${dateLabel(r.from,r.to)}</p></div>` : ''}
   <p class="muted">${r.note ? `대여자 메시지 · ${esc(r.note)}` : '대여자 메시지가 없어요.'}</p>
   ${historyList(r)}
   ${actions ? `<div class="actions">${actions}</div>` : ''}${formError}</section>
   <section class="panel stack"><h2>예상 정산액</h2><dl class="price-list"><div><dt>대여료</dt><dd>${won(r.price.rental)}</dd></div><div><dt>플랫폼 수수료 (20%)</dt><dd>−${won(r.price.fee)}</dd></div><div class="total"><dt>소유자 정산 예정</dt><dd>${won(r.price.net)}</dd></div></dl><p class="small">배송·세탁비는 정산에 포함되지 않아요.</p></section></div>`;
}
function listingForm() {
  const d = listingDraft ?? {};
  return intro('빌려줄 옷 등록','대여자가 신청 전에 볼 상품 정보를 입력하세요.',href('owner'),'의상 관리')+
  `<div class="split"><form id="listing-form" class="panel stack">
    <h2>의류 정보</h2>
    <label class="field">대표 사진 ${d.image ? '(교체하려면 선택)' : ''}<input type="file" name="photo" accept="image/jpeg,image/png,image/webp" ${d.image ? '' : 'required'}></label>
    ${d.image ? picture(d,'upload-preview') : ''}
    ${field('상품명','name','text',d.name,'required maxlength="35" placeholder="예: 미디 원피스"')}
    <div class="field-grid"><label class="field">사이즈<select name="size">${sizes.map(s=>`<option ${s === (d.size ?? 'M') ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
    ${field('하루 대여료 (원)','daily','number',d.daily,'required min="1" max="1000000" placeholder="10000"')}</div>
    ${chips('어울리는 상황','occasion',situations.slice(0,-1),d.occasions?.[0] ?? '모임')}
    ${chips('분위기','mood',moods,d.moods?.[0] ?? '단정한')}
    <div class="field-grid three">${field('총장 (cm)','length','number',d.measurements?.length || '','min="1" max="250"')}
    ${field('어깨 (cm)','shoulder','number',d.measurements?.shoulder || '','min="1" max="250"')}
    ${field('가슴 단면 (cm)','chest','number',d.measurements?.chest || '','min="1" max="250"')}</div>
    ${field('세탁 기록','clean','text',d.clean,'maxlength="45" placeholder="예: 드라이클리닝 완료"')}
    ${field('옷 상태','condition','text',d.condition,'maxlength="90" placeholder="얼룩이나 사용감 등을 입력하세요"')}
    ${formError}<button class="button primary full">등록 내용 미리보기</button>
  </form><section class="panel stack"><h2>등록 전에 확인하세요</h2><p class="muted">실측과 세탁 기록을 적어두면 대여자가 신청 전에 옷 상태를 판단할 수 있어요.</p><p class="muted">신청이 들어오면 이용 기간과 수수료를 뺀 예상 정산액을 확인하고 승인 여부를 정할 수 있어요.</p></section></div>`;
}
function listingPreview(item) {
  return intro('등록 미리보기','대여자에게 보일 상품 정보를 확인하세요.',href('listing'),'등록 정보 수정')+
  `<div class="split"><section>${picture(item,'product-image')}</section><section class="panel stack"><h2>${esc(item.name)}</h2>
  <div class="chips">${pill(item.size)}${pill(item.occasions[0])}${pill(item.moods[0])}</div>
  <p class="muted">${esc(item.clean)} · ${esc(item.condition)}</p>
  <dl class="price-list">${measurements(item)}<div class="total"><dt>하루 대여료</dt><dd>${won(item.daily)}</dd></div></dl>${formError}
  <button class="button primary" data-action="publish-listing">이대로 등록하기</button></section></div>`;
}
async function resizePhoto(file) {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 8_000_000) {
    throw new Error('8MB 이하 JPG, PNG 또는 WebP 사진을 넣어 주세요.');
  }
  const link = URL.createObjectURL(file);
  const img = new Image();
  try {
    img.src = link;
    await img.decode();
    const ratio = Math.min(1,720/Math.max(img.width,img.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1,Math.round(img.width*ratio));
    canvas.height = Math.max(1,Math.round(img.height*ratio));
    const context = canvas.getContext('2d');
    context.fillStyle = '#fbf7f9';
    context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(img,0,0,canvas.width,canvas.height);
    // Firestore 문서 한 개는 1MB까지라 사진을 약 300KB 이하로 줄입니다.
    let quality = 0.83, out = canvas.toDataURL('image/jpeg',quality);
    while (out.length > 300_000 && quality > 0.4) { quality -= 0.1; out = canvas.toDataURL('image/jpeg',quality); }
    return out;
  } catch {
    throw new Error('사진을 열 수 없어요. 다른 파일을 선택해 주세요.');
  } finally { URL.revokeObjectURL(link); }
}
function dbMessage(error) {
  const code = error?.code ?? '';
  if (code === 'permission-denied') return '권한이 없는 작업이에요. Firebase 보안 규칙이 최신인지 확인해 주세요.';
  if (code === 'unavailable') return '서버에 연결할 수 없어요. 네트워크를 확인해 주세요.';
  if (code === 'resource-exhausted') return '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.';
  if (code === 'invalid-argument') return '저장할 수 없는 형식이에요. 사진을 더 작은 것으로 바꿔 보세요.';
  if (code) return '저장하지 못했어요. 잠시 후 다시 시도해 주세요.';
  return error?.message || '알 수 없는 오류가 났어요.';
}
function errorAt(root,error) {
  const output = root.querySelector('[data-error]');
  const message = dbMessage(error);
  if (output) { output.textContent = message; output.hidden = false; }
  else toast(message, true);
}
function missing() {
  return intro('이 화면은 열 수 없어요','삭제된 정보이거나, 지금 로그인한 닉네임으로는 볼 수 없는 화면이에요.')+button('홈으로 이동',href('home'));
}

/* ===== 렌더링 ===== */
function header(name) {
  const ownerMode = ['owner','review','listing','preview'].includes(name);
  const tripsMode = ['trips','status'].includes(name);
  const tab = (label,target,active) => `<a href="${href(target)}" ${active ? 'aria-current="page"' : ''}>${label}</a>`;
  // "내 대여"는 항상 보이고, 로그아웃 상태에서 누르면 로그인 화면으로 이동 (render의 loginRequired 처리)
  const tabs = tab('대여하기','home',!ownerMode && !tripsMode && name !== 'login') + tab('내 대여','trips',tripsMode) + tab('의상 관리','owner',ownerMode);
  const auth = me
    ? `<span class="who" title="로그인한 닉네임">${esc(me.nickname)} 님</span><button type="button" class="auth-button" data-action="logout">로그아웃</button>`
    : `<a class="auth-button primary" href="#login" ${name === 'login' ? 'aria-current="page"' : ''}>로그인</a>`;
  document.querySelector('#header-nav').innerHTML = `<nav class="role-switch" aria-label="이용 역할">${tabs}</nav>${auth}`;
}
function render({preserveScroll=false}={}) {
  const [name,id] = route(), item = getItem(id), entry = requestById(id);
  header(name);
  let body;
  if (name === 'login') body = me ? intro(`${esc(me.nickname)} 님으로 로그인되어 있어요`)+button('홈으로 이동',href('home')) : login();
  else if (loginRequired.includes(name) && !me) {
    if (checkingSession) body = loading('로그인 정보를 확인하는 중이에요…');
    else { afterLogin = location.hash; body = login(); }
  } else {
    const ownEntry = entry && entry.renterKey === me?.key, ownedEntry = entry && entry.ownerKey === me?.key;
    const views = {home,results,trips,owner,listing:listingForm,preview:()=>listingDraft ? listingPreview(listingDraft) : listingForm(),
      item:()=>item ? detail(item) : (loaded ? missing() : loading()),
      request:()=>item ? (item.ownerKey === me.key ? missing() : requestForm(item)) : (loaded ? missing() : loading()),
      status:()=>ownEntry ? requestStatus(entry) : (mineLoaded ? missing() : loading()),
      review:()=>ownedEntry ? ownerReview(entry) : (mineLoaded ? missing() : loading())};
    body = Object.hasOwn(views,name) ? views[name]() : missing();
  }
  app.innerHTML = connNotice() + body;
  if (!preserveScroll) { window.scrollTo(0,0); if (document.activeElement !== document.body) app.focus({preventScroll:true}); }
}
// 실시간 데이터가 바뀌었을 때: 입력 중인 화면은 건드리지 않고 메뉴만 갱신
function refresh() {
  if (app.querySelector('#search-form, #login-form, #request-form, #listing-form')) { header(route()[0]); return; }
  render({preserveScroll:true});
}

/* ===== 입력 이벤트 ===== */
app.addEventListener('change', event => {
  const form = event.target.form;
  if (form?.id === 'search-form' && event.target.name === 'occasion') {
    const custom = form.querySelector('[data-custom]');
    custom.hidden = event.target.value !== '직접 입력';
    form.elements.custom.required = !custom.hidden;
  }
  if (form?.id === 'request-form' && ['from','to'].includes(event.target.name)) {
    const item = getItem(form.dataset.id);
    const period = {from:form.elements.from.value,to:form.elements.to.value};
    const target = document.querySelector('#request-quote');
    try { validateDates(period.from,period.to); target.innerHTML = borrowerPrice(quote(item,period)); }
    catch { target.textContent = '이용 기간을 확인하면 총액을 볼 수 있어요.'; }
  }
});
function needDb() { if (!db) throw new Error(conn === 'config' ? 'Firebase 연결 설정을 먼저 해 주세요.' : '서버에 연결하는 중이에요. 잠시 후 다시 시도해 주세요.'); }

app.addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target, data = new FormData(form);
  const read = key => String(data.get(key) ?? '').trim();
  const submit = form.querySelector('button[type="submit"], button:not([type])');
  if (submit) submit.disabled = true;
  try {
    if (form.id === 'search-form') {
      const [from,to,min,max,occasion,mood,size,custom] = ['from','to','min','max','occasion','mood','size','custom'].map(read);
      validateDates(from,to);
      if (!min || !max || Number(min) < 0 || Number(max) < Number(min)) throw new Error('최대 예산을 최소 예산 이상으로 설정해 주세요.');
      if (occasion === '직접 입력' && !custom) throw new Error('입을 상황을 적어 주세요.');
      criteria = {from,to,min:Number(min),max:Number(max),occasion,mood,size,custom};
      go('results');
    } else if (form.id === 'login-form') {
      await signIn(read('nickname'));
    } else if (form.id === 'request-form') {
      await submitRequest(form, read);
    } else if (form.id === 'listing-form') {
      const daily = Number(read('daily'));
      if (!read('name') || !Number.isInteger(daily) || daily < 1 || daily > 1_000_000) throw new Error('상품명과 올바른 대여료를 입력해 주세요.');
      const selected = data.get('photo');
      const image = selected?.size ? await resizePhoto(selected) : listingDraft?.image;
      if (!image) throw new Error('대표 사진을 한 장 등록해 주세요.');
      listingDraft = {name:read('name'), ownerName:me.nickname, size:read('size'), daily, image,
        occasions:[read('occasion')], moods:[read('mood')], clean:read('clean') || '세탁 기록 미등록',
        condition:read('condition') || '상태 설명 미등록',
        measurements:Object.fromEntries(['length','shoulder','chest'].map(k=>[k,Number(read(k)) || 0]))};
      go('preview');
    }
  } catch (error) { errorAt(form,error); }
  finally { if (submit && document.body.contains(submit)) submit.disabled = false; }
});

/* ===== 로그인·로그아웃 =====
   비밀번호 없이 닉네임만으로 로그인합니다. users/{닉네임 소문자} 문서가 있으면 그 계정 정보를 불러오고, 없으면 새로 만듭니다. */
async function signIn(nickname) {
  needDb();
  if (!NICK_RULE.test(nickname) || /^__.*__$/.test(nickname)) throw new Error('닉네임은 한글, 영문, 숫자, 밑줄(_)로 2~12자 입력해 주세요.');
  const key = nickname.toLowerCase();
  const ref = fs.doc(db,'users',key);
  const snap = await fs.getDoc(ref);
  const now = Date.now();
  let returning = false;
  if (snap.exists()) {
    returning = true;
    await fs.updateDoc(ref,{lastLoginAt:now});
    me = {key, nickname:snap.data().nickname};
  } else {
    await fs.setDoc(ref,{nickname, createdAt:now, lastLoginAt:now});
    me = {key, nickname};
  }
  writeSession(key);
  subscribeMine();
  const target = afterLogin && afterLogin !== '#login' ? afterLogin : '#home';
  afterLogin = '';
  if (location.hash === target) render(); else location.hash = target;
  toast(returning ? `${me.nickname} 님, 다시 오셨네요. 저장된 옷장과 대여 정보를 불러왔어요.` : `${me.nickname} 님, 새 계정을 만들었어요.`);
}
function signOut() {
  const name = me?.nickname;
  me = null; clearSession();
  unsubMine.forEach(stop => stop()); unsubMine = [];
  rentalsR = []; rentalsO = []; mineLoaded = false; listingDraft = null;
  go('home');
  toast(`${name ?? ''} 님, 로그아웃했어요.`);
}

/* ===== 대여 신청 (트랜잭션으로 예약 잠금 재확인) ===== */
async function submitRequest(form, read) {
  needDb();
  const item = getItem(form.dataset.id);
  if (!item) throw new Error('삭제된 옷이에요.');
  const period = {from:read('from'),to:read('to')};
  const days = validateDates(period.from,period.to);
  if (!form.elements.confirm.checked) throw new Error('상품 상태와 책임 기준을 확인해 주세요.');
  if (item.ownerKey === me.key) throw new Error('내가 등록한 옷은 빌릴 수 없어요.');
  if (isOccupied(item.id,period)) throw new Error('이미 예약된 기간이에요. 다른 날짜를 선택해 주세요.');
  const others = await fs.getDocs(fs.query(fs.collection(db,'rentals'), fs.where('itemId','==',item.id)));
  if (others.docs.some(d => { const r = d.data(); return r.status === 'pending' && overlaps(period,r); })) {
    throw new Error('이 옷의 같은 기간에 승인 대기 중인 신청이 있어요.');
  }
  const id = nextId(), now = Date.now();
  let record = null;
  await fs.runTransaction(db, async tx => {
    const listingSnap = await tx.get(fs.doc(db,'listings',item.id));
    if (!listingSnap.exists()) throw new Error('삭제된 옷이에요.');
    const listing = listingSnap.data();
    if ((listing.locks ?? []).some(l => overlaps(period,l))) throw new Error('방금 이 기간에 다른 예약이 확정됐어요. 다른 날짜를 선택해 주세요.');
    record = {itemId:item.id, itemName:listing.name, ownerKey:listing.ownerKey, ownerName:listing.ownerName,
      renterKey:me.key, renterName:me.nickname, ...period, days, note:read('note').slice(0,250),
      price:quote(listing,period), status:'pending', history:[{status:'pending', at:now, by:me.nickname}], createdAt:now, updatedAt:now};
    tx.set(fs.doc(db,'rentals',id), record);
  });
  rentalsR = [{...record, id}, ...rentalsR.filter(r => r.id !== id)];   // 서버 응답 전에도 바로 보이게
  go('status',id);
  toast('대여를 신청했어요. 소유자가 승인하면 확정돼요.');
}

/* ===== 상태 변경 (승인·거절·취소·전달·반납) ===== */
async function changeStatus(id, action) {
  needDb();
  const r = requestById(id);
  if (!r || !me || !transitions[r.status]?.includes(action)) return;
  const role = actorOf[action];
  if ((role === 'owner' && r.ownerKey !== me.key) || (role === 'renter' && r.renterKey !== me.key)) throw new Error('이 신청을 처리할 권한이 없어요.');
  await fs.runTransaction(db, async tx => {
    const rentalRef = fs.doc(db,'rentals',id);
    const snap = await tx.get(rentalRef);
    if (!snap.exists()) throw new Error('신청을 찾을 수 없어요.');
    const cur = snap.data();
    if (!transitions[cur.status]?.includes(action)) throw new Error('상태가 방금 바뀌었어요. 화면을 확인해 주세요.');
    const listingRef = fs.doc(db,'listings',cur.itemId);
    const touchLock = action === 'approved' || action === 'returned';
    const listingSnap = touchLock ? await tx.get(listingRef) : null;   // 읽기는 모두 쓰기 전에
    const now = Date.now();
    if (action === 'approved') {
      if (!listingSnap.exists()) throw new Error('옷이 삭제되어 승인할 수 없어요.');
      const locks = listingSnap.data().locks ?? [];
      if (locks.some(l => l.rid !== id && overlaps(cur,l))) throw new Error('이미 확정된 예약과 날짜가 겹쳐요.');
      tx.update(listingRef, {locks:[...locks.filter(l => l.rid !== id), {rid:id, from:cur.from, to:cur.to}], updatedAt:now});
    }
    if (action === 'returned' && listingSnap.exists()) {
      tx.update(listingRef, {locks:(listingSnap.data().locks ?? []).filter(l => l.rid !== id), updatedAt:now});
    }
    tx.update(rentalRef, {status:action, history:[...(cur.history ?? []), {status:action, at:now, by:me.nickname}], updatedAt:now});
  });
  toast(`${statusLabels[action]} 상태로 바꿨어요.`);
}

document.addEventListener('click', async event => {
  const control = event.target.closest('[data-action]');
  if (!control || control.disabled) return;
  const {action,id} = control.dataset;
  try {
    if (action === 'logout') { signOut(); return; }
    if (action === 'publish-listing' && listingDraft) {
      needDb();
      control.disabled = true;
      const newId = nextId(), now = Date.now();
      await fs.setDoc(fs.doc(db,'listings',newId), {...listingDraft, ownerKey:me.key, ownerName:me.nickname, locks:[], createdAt:now, updatedAt:now});
      listingDraft = null; go('owner'); toast('의류를 등록했어요. 이제 대여자 추천에 보여요.');
      return;
    }
    if (transitions[requestById(id)?.status]?.includes(action)) {
      control.disabled = true;
      await changeStatus(id, action);
    }
  } catch (error) {
    control.disabled = false;
    errorAt(control.closest('.panel') ?? app,error);
  }
});
window.addEventListener('hashchange',()=>render());

/* ===== Firebase 연결 ===== */
const rows = snap => snap.docs.map(d => ({...d.data(), id:d.id}));
const validListing = d => typeof d.ownerKey === 'string' && Number.isInteger(d.daily) && Array.isArray(d.occasions) && Array.isArray(d.moods);
function fail(error) { console.error(error); conn = 'error'; loaded = true; mineLoaded = true; checkingSession = false; render({preserveScroll:true}); }
function subscribeMine() {
  unsubMine.forEach(stop => stop()); unsubMine = [];
  rentalsR = []; rentalsO = []; mineLoaded = false;
  if (!me) return;
  let pending = 2;
  const ready = () => { if (--pending === 0) mineLoaded = true; };
  const watch = (field, assign) => {
    let first = true;
    unsubMine.push(fs.onSnapshot(fs.query(fs.collection(db,'rentals'), fs.where(field,'==',me.key)), snap => {
      assign(rows(snap)); if (first) { first = false; ready(); } refresh();
    }, fail));
  };
  watch('renterKey', list => { rentalsR = list; });
  watch('ownerKey', list => { rentalsO = list; });
}
async function boot() {
  render();
  if (!firebaseConfig?.apiKey || firebaseConfig.apiKey.startsWith('YOUR')) {
    conn = 'config'; loaded = true; mineLoaded = true; checkingSession = false; render(); return;
  }
  try {
    const [appModule, authModule, firestoreModule] = await Promise.all([import(FB+'firebase-app.js'), import(FB+'firebase-auth.js'), import(FB+'firebase-firestore.js')]);
    fs = firestoreModule;
    const firebaseApp = appModule.initializeApp(firebaseConfig);
    const auth = authModule.getAuth(firebaseApp);
    db = fs.getFirestore(firebaseApp);
    const slow = setTimeout(() => { if (conn === 'connecting') { conn = 'slow'; render({preserveScroll:true}); } }, 10000);
    let started = false;
    // 보안 규칙이 "Firebase에 접속한 브라우저"만 읽고 쓰게 하므로, 화면 뒤에서 익명 인증을 한 번 해 둡니다.
    authModule.onAuthStateChanged(auth, async user => {
      if (!user) { authModule.signInAnonymously(auth).catch(fail); return; }
      if (started) return;
      started = true;
      fs.onSnapshot(fs.query(fs.collection(db,'listings'), fs.orderBy('createdAt','desc'), fs.limit(300)), snap => {
        listings = rows(snap).filter(validListing);
        loaded = true; if (conn !== 'error') conn = 'ok'; clearTimeout(slow);
        refresh();
      }, fail);
      const saved = readSession();
      if (saved) {
        try {
          const snap = await fs.getDoc(fs.doc(db,'users',saved));
          if (snap.exists()) { me = {key:saved, nickname:snap.data().nickname}; subscribeMine(); }
          else clearSession();
        } catch (error) { fail(error); return; }
      }
      checkingSession = false;
      render({preserveScroll:true});
    });
  } catch (error) { fail(error); }
}
boot();
