// ============================================================
//  TripPick 메인 스크립트
//  - Firebase Authentication: 회원가입/로그인/로그아웃
//  - Firestore: 사용자 정보, 찜(북마크), 리뷰, 최근 검색·관심 지역
//  - 한국관광공사 Open API: 관광정보 목록/상세 조회
// ============================================================
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth, onAuthStateChanged, createUserWithEmailAndPassword,
  signInWithEmailAndPassword, signOut, updateProfile,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, collection,
  getDocs, query, orderBy, serverTimestamp, writeBatch,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

import { firebaseConfig } from './config.js';
import { AREAS, CONTENT_TYPES, areaName, typeName, searchPlaces, nearbyPlaces, getPlaceDetail } from './api.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

// ------------------------------------------------------------
//  상태
// ------------------------------------------------------------
const state = {
  user: null,
  profile: null,          // users/{uid} 문서
  bookmarks: new Map(),   // contentId -> bookmark data
  search: { areaCode: '', contentTypeId: '12', keyword: '' },
  mode: 'search',         // 'search' | 'nearby'
  coords: null,           // 내 위치 { lat, lng }
  page: 1,
  total: 0,
  loading: false,
  signingUp: false,
  firstLoadDone: false,
  detail: null,           // 현재 상세 모달의 관광지
};

const MAX_RECENT = 8;
const resultCache = new Map(); // contentId -> 목록 아이템 (찜 저장 시 재호출 방지)

// ------------------------------------------------------------
//  유틸
// ------------------------------------------------------------
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// 이미지 URL이 http로 오는 경우가 있어 HTTPS(GitHub Pages)에서 혼합 콘텐츠가 되지 않도록 변환
const toHttps = (url) => (url ? url.replace(/^http:\/\//i, 'https://') : '');

const NO_IMAGE =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="260"><rect width="100%" height="100%" fill="#e8eef3"/><text x="50%" y="50%" fill="#9aa8b5" font-size="20" font-family="sans-serif" text-anchor="middle" dominant-baseline="middle">이미지 준비 중</text></svg>`
  );

function toast(msg, type = 'info') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast show ${type}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (el.className = 'toast'), 2600);
}

function formatDate(ts) {
  if (!ts) return '';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

const formatKm = (km) => (km < 1 ? `${Math.round(km * 1000)}m` : `${km.toFixed(1)}km`);
const stars = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);

function requireLogin(msg = '로그인이 필요한 기능입니다.') {
  if (state.user) return true;
  toast(msg, 'warn');
  openAuthModal('login');
  return false;
}

// ------------------------------------------------------------
//  초기 UI 구성
// ------------------------------------------------------------
function fillSelect(el, list, valueKey) {
  el.innerHTML = list.map((o) => `<option value="${o[valueKey]}">${o.name}</option>`).join('');
}
fillSelect($('#areaSelect'), AREAS, 'code');
fillSelect($('#favAreaSelect'), AREAS.map((a) => (a.code ? a : { code: '', name: '선택 안 함' })), 'code');
fillSelect($('#typeSelect'), CONTENT_TYPES, 'id');
$('#typeSelect').value = state.search.contentTypeId;

// ------------------------------------------------------------
//  화면 전환
// ------------------------------------------------------------
function showView(name) {
  if (name === 'mypage' && !requireLogin('마이페이지는 로그인 후 이용할 수 있어요.')) return;
  if (name === 'course' && !requireLogin('코스 만들기는 로그인 후 이용할 수 있어요.')) return;
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  if (name === 'mypage') renderMyPage();
  if (name === 'course') renderCoursePage();
  window.scrollTo({ top: 0 });
}
$$('[data-view]').forEach((el) =>
  el.addEventListener('click', (e) => { e.preventDefault(); showView(el.dataset.view); })
);

// ------------------------------------------------------------
//  모달
// ------------------------------------------------------------
function openModal(id) { $(id).classList.remove('hidden'); document.body.classList.add('no-scroll'); }
function closeModal(id) { $(id).classList.add('hidden'); document.body.classList.remove('no-scroll'); }
$$('.modal').forEach((m) => {
  m.addEventListener('click', (e) => {
    if (e.target === m || e.target.hasAttribute('data-close')) closeModal(`#${m.id}`);
  });
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $$('.modal:not(.hidden)').forEach((m) => closeModal(`#${m.id}`));
});

// ============================================================
//  1. 인증 (회원가입 / 로그인 / 로그아웃)
// ============================================================
const AUTH_ERRORS = {
  'auth/email-already-in-use': '이미 가입된 이메일입니다.',
  'auth/invalid-email': '이메일 형식이 올바르지 않습니다.',
  'auth/weak-password': '비밀번호는 6자 이상이어야 합니다.',
  'auth/invalid-credential': '이메일 또는 비밀번호가 올바르지 않습니다.',
  'auth/user-not-found': '가입되지 않은 이메일입니다.',
  'auth/wrong-password': '비밀번호가 올바르지 않습니다.',
  'auth/too-many-requests': '시도가 너무 많습니다. 잠시 후 다시 시도해주세요.',
  'auth/network-request-failed': '네트워크 연결을 확인해주세요.',
  'auth/operation-not-allowed': 'Firebase 콘솔에서 이메일/비밀번호 로그인을 활성화해주세요.',
};
const authMsg = (err) => AUTH_ERRORS[err.code] || `오류가 발생했습니다. (${err.code || err.message})`;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function openAuthModal(tab = 'login') {
  switchTab(tab);
  openModal('#authModal');
}
function switchTab(tab) {
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
  $('#loginForm').classList.toggle('hidden', tab !== 'login');
  $('#signupForm').classList.toggle('hidden', tab !== 'signup');
  $('#loginError').textContent = '';
  $('#signupError').textContent = '';
}
$$('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));
$('#openLoginBtn').addEventListener('click', () => openAuthModal('login'));

// 실시간 입력 검증
$('#signupEmail').addEventListener('input', (e) => {
  const v = e.target.value.trim();
  const hint = $('#emailHint');
  if (!v) { hint.textContent = ''; return; }
  const ok = EMAIL_RE.test(v);
  hint.textContent = ok ? '✓ 사용 가능한 형식입니다.' : '이메일 형식으로 입력해주세요. (예: name@email.com)';
  hint.className = `hint ${ok ? 'ok' : 'bad'}`;
});
['#signupPw', '#signupPw2'].forEach((id) =>
  $(id).addEventListener('input', () => {
    const pw = $('#signupPw').value, pw2 = $('#signupPw2').value;
    const hint = $('#pwHint');
    if (!pw2) { hint.textContent = ''; return; }
    const ok = pw === pw2;
    hint.textContent = ok ? '✓ 비밀번호가 일치합니다.' : '비밀번호가 일치하지 않습니다.';
    hint.className = `hint ${ok ? 'ok' : 'bad'}`;
  })
);

function setBusy(form, busy) {
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = busy;
  btn.dataset.label ??= btn.textContent;
  btn.textContent = busy ? '처리 중...' : btn.dataset.label;
}

// 회원가입
$('#signupForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('#signupName').value.trim();
  const email = $('#signupEmail').value.trim();
  const pw = $('#signupPw').value;
  const pw2 = $('#signupPw2').value;
  const errEl = $('#signupError');

  if (!name) return (errEl.textContent = '이름을 입력해주세요.');
  if (!EMAIL_RE.test(email)) return (errEl.textContent = '올바른 이메일 형식이 아닙니다.');
  if (pw.length < 6) return (errEl.textContent = '비밀번호는 6자 이상이어야 합니다.');
  if (pw !== pw2) return (errEl.textContent = '비밀번호가 일치하지 않습니다.');

  setBusy(e.target, true);
  state.signingUp = true; // 가입 처리 중에는 onAuthStateChanged의 자동 로드를 건너뜀(이름 덮어쓰기 방지)
  try {
    const cred = await createUserWithEmailAndPassword(auth, email, pw);
    await updateProfile(cred.user, { displayName: name });     // Auth 표시명 저장
    await setDoc(doc(db, 'users', cred.user.uid), {              // Firestore에도 별도 저장
      name, email,
      favoriteArea: '',
      lastFilter: null,
      recentSearches: [],
      createdAt: serverTimestamp(),
    });
    state.user = cred.user;
    await loadUserData(cred.user);
    renderHeader();
    updatePinButton();
    runSearch(true);
    closeModal('#authModal');
    e.target.reset();
    $('#emailHint').textContent = $('#pwHint').textContent = '';
    toast(`${name}님, 가입을 환영합니다! 🎉`, 'success');
  } catch (err) {
    errEl.textContent = authMsg(err);
  } finally {
    state.signingUp = false;
    setBusy(e.target, false);
  }
});

// 로그인
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('#loginEmail').value.trim();
  const pw = $('#loginPw').value;
  const errEl = $('#loginError');
  if (!EMAIL_RE.test(email)) return (errEl.textContent = '올바른 이메일 형식이 아닙니다.');
  if (!pw) return (errEl.textContent = '비밀번호를 입력해주세요.');

  setBusy(e.target, true);
  try {
    await signInWithEmailAndPassword(auth, email, pw);
    closeModal('#authModal');
    e.target.reset();
  } catch (err) {
    errEl.textContent = authMsg(err);
  } finally {
    setBusy(e.target, false);
  }
});

async function logout() {
  await signOut(auth);
  toast('로그아웃되었습니다.');
  showView('explore');
}

// 사용자 데이터(프로필 + 찜) 로드
async function loadUserData(user) {
  const ref = doc(db, 'users', user.uid);
  const snap = await getDoc(ref);
  if (snap.exists()) {
    state.profile = snap.data();
  } else {
    // 문서가 없는 경우(예외 상황) 생성
    state.profile = {
      name: user.displayName || user.email.split('@')[0], email: user.email,
      favoriteArea: '', lastFilter: null, recentSearches: [], createdAt: serverTimestamp(),
    };
    await setDoc(ref, state.profile, { merge: true });
  }
  const bSnap = await getDocs(query(collection(db, 'users', user.uid, 'bookmarks'), orderBy('createdAt', 'desc')));
  state.bookmarks = new Map(bSnap.docs.map((d) => [d.id, d.data()]));
}

const displayName = () => state.profile?.name || state.user?.displayName || '회원';

function renderHeader() {
  const area = $('#userArea');
  if (state.user) {
    area.innerHTML = `<span class="hello"><b>${esc(displayName())}</b>님</span>
      <button class="btn btn-ghost btn-sm" id="logoutBtn">로그아웃</button>`;
    $('#logoutBtn').addEventListener('click', logout);
    $('#heroTitle').textContent = `${displayName()}님, 어디로 떠나볼까요?`;
  } else {
    area.innerHTML = `<button class="btn btn-primary btn-sm" id="openLoginBtn">로그인</button>`;
    $('#openLoginBtn').addEventListener('click', () => openAuthModal('login'));
    $('#heroTitle').textContent = '어디로 떠나볼까요?';
  }
  renderRecentChips();
}

// 로그인 상태 감시 → 재접속 시 관심 지역/마지막 필터 자동 불러오기
onAuthStateChanged(auth, async (user) => {
  if (user && state.signingUp) { state.user = user; return; } // 회원가입 핸들러가 직접 처리
  state.user = user;
  state.profile = null;
  state.bookmarks = new Map();

  if (user) {
    try {
      await loadUserData(user);
    } catch (err) {
      console.error(err);
      toast('사용자 정보를 불러오지 못했습니다. Firestore 설정을 확인해주세요.', 'error');
    }
    const p = state.profile || {};
    if (p.favoriteArea) {
      state.search.areaCode = p.favoriteArea;
      if (p.lastFilter?.contentTypeId !== undefined) state.search.contentTypeId = p.lastFilter.contentTypeId;
    } else if (p.lastFilter) {
      state.search.areaCode = p.lastFilter.areaCode ?? '';
      state.search.contentTypeId = p.lastFilter.contentTypeId ?? '12';
    }
    syncFormFromState();
    if (state.firstLoadDone && p.favoriteArea) toast(`관심 지역 '${areaName(p.favoriteArea)}' 정보를 불러왔어요.`, 'success');
  }

  renderHeader();
  updatePinButton();

  // 첫 진입 또는 로그인/로그아웃 시 목록 새로고침
  state.firstLoadDone = true;
  runSearch(true);
});

// ============================================================
//  2. 관광정보 조회 (Open API)
// ============================================================
function syncFormFromState() {
  $('#areaSelect').value = state.search.areaCode;
  $('#typeSelect').value = state.search.contentTypeId;
  $('#keywordInput').value = state.search.keyword;
}

$('#searchForm').addEventListener('submit', (e) => {
  e.preventDefault();
  state.mode = 'search';
  state.search = {
    areaCode: $('#areaSelect').value,
    contentTypeId: $('#typeSelect').value,
    keyword: $('#keywordInput').value.trim(),
  };
  runSearch(true);
  saveSearchHistory();
});

$('#moreBtn').addEventListener('click', () => runSearch(false));

async function runSearch(reset) {
  if (state.loading) return;
  state.loading = true;
  if (reset) {
    state.page = 1;
    $('#resultGrid').innerHTML = skeletonCards(8);
  } else {
    state.page += 1;
  }
  $('#moreBtn').classList.add('hidden');
  $('#resultStatus').innerHTML = '';

  const { areaCode, contentTypeId, keyword } = state.search;
  const nearby = state.mode === 'nearby' && state.coords;
  $('#resultTitle').textContent = nearby
    ? `📍 내 주변 10km · ${contentTypeId ? typeName(contentTypeId) : '전체'} (가까운 순)`
    : `${areaName(areaCode)} · ${contentTypeId ? typeName(contentTypeId) : '전체'}` + (keyword ? ` · "${keyword}"` : '');

  try {
    const { items, totalCount } = nearby
      ? await nearbyPlaces({ mapX: state.coords.lng, mapY: state.coords.lat, contentTypeId, pageNo: state.page })
      : await searchPlaces({ areaCode, contentTypeId, keyword, pageNo: state.page });
    state.total = totalCount;
    items.forEach((it) => resultCache.set(String(it.contentid), it));
    if (reset) $('#resultGrid').innerHTML = '';
    $('#resultCount').textContent = `총 ${totalCount.toLocaleString()}건`;

    if (reset && items.length === 0) {
      $('#resultStatus').innerHTML = `<div class="empty">🔍 검색 결과가 없습니다.<br><span class="muted">다른 지역이나 키워드로 검색해보세요.</span></div>`;
    } else {
      $('#resultGrid').insertAdjacentHTML('beforeend', items.map(placeCard).join(''));
    }
    const loaded = $('#resultGrid').children.length;
    $('#moreBtn').classList.toggle('hidden', loaded >= totalCount);
  } catch (err) {
    console.error(err);
    if (reset) $('#resultGrid').innerHTML = '';
    else state.page -= 1;
    $('#resultStatus').innerHTML = `<div class="empty error">⚠️ ${esc(err.message)}<br>
      <button class="btn btn-outline btn-sm" id="retryBtn">다시 시도</button></div>`;
    $('#retryBtn').addEventListener('click', () => runSearch(reset));
  } finally {
    state.loading = false;
  }
}

function skeletonCards(n) {
  return Array.from({ length: n }, () => `<div class="place-card skeleton"><div class="thumb"></div><div class="info"><div class="line"></div><div class="line short"></div></div></div>`).join('');
}

// 카드 HTML (검색 결과 / 찜 목록 공용)
function placeCard(p, { removable = false } = {}) {
  const id = esc(p.contentid ?? p.contentId);
  const img = toHttps(p.firstimage || p.image) || NO_IMAGE;
  const type = p.contenttypeid ?? p.contentTypeId;
  const marked = state.bookmarks.has(String(p.contentid ?? p.contentId));
  return `
  <article class="place-card" data-id="${id}">
    <div class="thumb">
      <img src="${esc(img)}" alt="${esc(p.title)}" loading="lazy" onerror="this.src='${NO_IMAGE}'" />
      <span class="type-badge">${esc(typeName(type))}</span>
      ${removable
        ? `<button class="icon-btn remove-btn" data-remove="${id}" title="찜 삭제">🗑️</button>`
        : `<button class="icon-btn heart ${marked ? 'on' : ''}" data-heart="${id}" title="찜하기">${marked ? '❤️' : '🤍'}</button>`}
    </div>
    <div class="info">
      <h3>${esc(p.title)}</h3>
      <p class="muted small">${p.dist ? `<b class="dist">${formatKm(Number(p.dist) / 1000)}</b> · ` : ''}${esc(p.addr1 || p.addr || '주소 정보 없음')}</p>
    </div>
  </article>`;
}

// 결과 카드 클릭(위임): 찜 버튼 / 상세 열기
$('#resultGrid').addEventListener('click', (e) => {
  const heart = e.target.closest('[data-heart]');
  const card = e.target.closest('.place-card');
  if (!card || card.classList.contains('skeleton')) return;
  if (heart) {
    e.stopPropagation();
    toggleBookmark(heart.dataset.heart);
    return;
  }
  openDetail(card.dataset.id);
});

// ============================================================
//  3. 찜(북마크) — users/{uid}/bookmarks/{contentId}
// ============================================================
function findPlaceInfo(contentId) {
  // 상세 모달 데이터 → 목록 카드 DOM 순으로 정보를 찾음
  if (state.detail && String(state.detail.contentid) === String(contentId)) return state.detail;
  if (resultCache.has(contentId)) return resultCache.get(contentId);
  const card = document.querySelector(`.place-card[data-id="${CSS.escape(contentId)}"]`);
  if (!card) return null;
  return {
    contentid: contentId,
    title: card.querySelector('h3')?.textContent || '',
    addr1: card.querySelector('.info p')?.textContent || '',
    firstimage: card.querySelector('img')?.getAttribute('src')?.startsWith('data:') ? '' : card.querySelector('img')?.getAttribute('src'),
    contenttypeid: CONTENT_TYPES.find((t) => t.name === card.querySelector('.type-badge')?.textContent)?.id || '',
  };
}

async function toggleBookmark(contentId) {
  if (!requireLogin('찜하기는 로그인 후 이용할 수 있어요.')) return;
  contentId = String(contentId);
  const ref = doc(db, 'users', state.user.uid, 'bookmarks', contentId);
  try {
    if (state.bookmarks.has(contentId)) {
      await deleteDoc(ref);
      state.bookmarks.delete(contentId);
      toast('찜 목록에서 삭제했어요.');
    } else {
      const p = findPlaceInfo(contentId);
      if (!p) return;
      const data = {
        contentId,
        title: p.title || '',
        image: toHttps(p.firstimage || ''),
        addr: p.addr1 || '',
        contentTypeId: String(p.contenttypeid || ''),
        mapx: Number(p.mapx) || null,   // 코스 최적화에 사용할 좌표
        mapy: Number(p.mapy) || null,
        createdAt: serverTimestamp(),
      };
      await setDoc(ref, data);
      state.bookmarks.set(contentId, { ...data, createdAt: new Date() });
      toast('찜 목록에 추가했어요! ❤️', 'success');
    }
    refreshHearts(contentId);
  } catch (err) {
    console.error(err);
    toast('찜 처리 중 오류가 발생했습니다.', 'error');
  }
}

function refreshHearts(contentId) {
  const on = state.bookmarks.has(contentId);
  document.querySelectorAll(`[data-heart="${CSS.escape(contentId)}"]`).forEach((b) => {
    b.classList.toggle('on', on);
    b.textContent = on ? '❤️' : '🤍';
  });
  const detailBtn = $('#detailBookmarkBtn');
  if (detailBtn && detailBtn.dataset.id === contentId) {
    detailBtn.textContent = on ? '❤️ 찜 취소' : '🤍 찜하기';
    detailBtn.classList.toggle('on', on);
  }
  if ($('#view-mypage').classList.contains('active')) renderBookmarks();
}

// ============================================================
//  4. 상세 + 리뷰 — places/{contentId}/reviews/{uid}
// ============================================================
async function openDetail(contentId) {
  state.detail = null;
  $('#detailContent').innerHTML = `<div class="detail-loading"><div class="spinner"></div>상세 정보를 불러오는 중...</div>`;
  openModal('#detailModal');
  try {
    const d = await getPlaceDetail(contentId);
    state.detail = d;
    renderDetail(d);
    loadReviews(String(contentId));
  } catch (err) {
    $('#detailContent').innerHTML = `<div class="empty error">⚠️ ${esc(err.message)}</div>`;
  }
}

function extractHomepage(html) {
  if (!html) return '';
  const m = html.match(/href=["']?([^"'\s>]+)/i) || html.match(/(https?:\/\/[^\s"'<]+)/i);
  return m ? m[1] : '';
}

function renderDetail(d) {
  const id = String(d.contentid);
  const marked = state.bookmarks.has(id);
  const img = toHttps(d.firstimage) || NO_IMAGE;
  const homepage = extractHomepage(d.homepage);
  const overview = esc(d.overview || '소개 정보가 없습니다.').replace(/&lt;br\s*\/?&gt;/gi, '<br>');
  const mapUrl = d.mapx && d.mapy
    ? `https://map.kakao.com/link/map/${encodeURIComponent(d.title)},${d.mapy},${d.mapx}` : '';

  $('#detailContent').innerHTML = `
    <img class="detail-img" src="${esc(img)}" alt="${esc(d.title)}" onerror="this.src='${NO_IMAGE}'" />
    <div class="detail-body">
      <span class="type-badge static">${esc(typeName(d.contenttypeid))}</span>
      <h2>${esc(d.title)}</h2>
      <div class="detail-actions">
        <button class="btn ${marked ? 'btn-primary on' : 'btn-outline'}" id="detailBookmarkBtn" data-id="${esc(id)}">${marked ? '❤️ 찜 취소' : '🤍 찜하기'}</button>
        ${mapUrl ? `<a class="btn btn-outline" href="${esc(mapUrl)}" target="_blank" rel="noopener">🗺️ 지도 보기</a>` : ''}
        ${homepage ? `<a class="btn btn-outline" href="${esc(homepage)}" target="_blank" rel="noopener">🔗 홈페이지</a>` : ''}
      </div>
      <dl class="detail-info">
        <dt>주소</dt><dd>${esc([d.addr1, d.addr2].filter(Boolean).join(' ') || '정보 없음')}</dd>
        ${d.tel ? `<dt>문의</dt><dd>${esc(d.tel)}</dd>` : ''}
      </dl>
      <p class="overview">${overview}</p>

      <section class="reviews">
        <div class="card-head">
          <h3>리뷰 <span class="badge" id="reviewCount">0</span></h3>
          <span class="avg" id="reviewAvg"></span>
        </div>
        <div id="reviewFormWrap"></div>
        <ul id="reviewList" class="review-list"><li class="muted">리뷰를 불러오는 중...</li></ul>
      </section>
    </div>`;

  $('#detailBookmarkBtn').addEventListener('click', () => toggleBookmark(id));
}

async function loadReviews(contentId) {
  const list = $('#reviewList');
  try {
    const snap = await getDocs(query(collection(db, 'places', contentId, 'reviews'), orderBy('updatedAt', 'desc')));
    const reviews = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const mine = state.user ? reviews.find((r) => r.id === state.user.uid) : null;

    $('#reviewCount').textContent = reviews.length;
    const avg = reviews.length ? reviews.reduce((s, r) => s + r.rating, 0) / reviews.length : 0;
    $('#reviewAvg').innerHTML = reviews.length ? `<span class="star">★</span> ${avg.toFixed(1)} / 5` : '';

    renderReviewForm(contentId, mine);

    list.innerHTML = reviews.length
      ? reviews.map((r) => `
        <li class="review ${mine && r.id === mine.id ? 'mine' : ''}">
          <div class="review-top">
            <b>${esc(r.name)}</b>${mine && r.id === mine.id ? ' <span class="badge">내 리뷰</span>' : ''}
            <span class="star">${stars(r.rating)}</span>
            <span class="muted small">${formatDate(r.updatedAt)}</span>
          </div>
          <p>${esc(r.text)}</p>
        </li>`).join('')
      : '<li class="muted">아직 리뷰가 없어요. 첫 리뷰를 남겨보세요!</li>';
  } catch (err) {
    console.error(err);
    list.innerHTML = '<li class="muted">리뷰를 불러오지 못했습니다.</li>';
  }
}

function renderReviewForm(contentId, mine) {
  const wrap = $('#reviewFormWrap');
  if (!state.user) {
    wrap.innerHTML = `<div class="review-login">리뷰를 작성하려면 <button class="link-btn" id="reviewLoginBtn">로그인</button>하세요.</div>`;
    $('#reviewLoginBtn').addEventListener('click', () => { closeModal('#detailModal'); openAuthModal('login'); });
    return;
  }
  let rating = mine?.rating || 5;
  wrap.innerHTML = `
    <form class="review-form" id="reviewForm">
      <div class="star-input" id="starInput">
        ${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-star="${n}">★</button>`).join('')}
        <span class="muted small" id="starLabel"></span>
      </div>
      <textarea id="reviewText" maxlength="300" placeholder="이곳에 대한 후기나 메모를 남겨주세요. (최대 300자)">${esc(mine?.text || '')}</textarea>
      <div class="review-form-actions">
        <span class="muted small" id="reviewLen">0/300</span>
        ${mine ? '<button type="button" class="btn btn-ghost btn-sm" id="deleteReviewBtn">삭제</button>' : ''}
        <button type="submit" class="btn btn-primary btn-sm">${mine ? '리뷰 수정' : '리뷰 등록'}</button>
      </div>
    </form>`;

  const paint = () => {
    $$('#starInput [data-star]').forEach((b) => b.classList.toggle('on', Number(b.dataset.star) <= rating));
    $('#starLabel').textContent = `${rating}점`;
  };
  paint();
  $$('#starInput [data-star]').forEach((b) => b.addEventListener('click', () => { rating = Number(b.dataset.star); paint(); }));
  const ta = $('#reviewText');
  const len = () => ($('#reviewLen').textContent = `${ta.value.length}/300`);
  ta.addEventListener('input', len); len();

  $('#reviewForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = ta.value.trim();
    if (!text) return toast('리뷰 내용을 입력해주세요.', 'warn');
    await saveReview(contentId, rating, text, !mine);
  });
  if (mine) $('#deleteReviewBtn').addEventListener('click', () => deleteReview(contentId));
}

async function saveReview(contentId, rating, text, isNew) {
  const uid = state.user.uid;
  const d = state.detail || {};
  const batch = writeBatch(db);
  const now = serverTimestamp();
  // 장소별 리뷰 (모든 사용자 공개)
  batch.set(doc(db, 'places', contentId, 'reviews', uid), {
    uid, name: displayName(), rating, text, updatedAt: now, ...(isNew ? { createdAt: now } : {}),
  }, { merge: true });
  // 내가 쓴 리뷰 (마이페이지용 사본)
  batch.set(doc(db, 'users', uid, 'reviews', contentId), {
    contentId, title: d.title || '', rating, text, updatedAt: now,
  });
  try {
    await batch.commit();
    toast(isNew ? '리뷰가 등록되었어요! ✍️' : '리뷰가 수정되었어요.', 'success');
    loadReviews(contentId);
  } catch (err) {
    console.error(err);
    toast('리뷰 저장 중 오류가 발생했습니다.', 'error');
  }
}

async function deleteReview(contentId) {
  if (!confirm('리뷰를 삭제할까요?')) return;
  const uid = state.user.uid;
  const batch = writeBatch(db);
  batch.delete(doc(db, 'places', contentId, 'reviews', uid));
  batch.delete(doc(db, 'users', uid, 'reviews', contentId));
  try {
    await batch.commit();
    toast('리뷰를 삭제했어요.');
    loadReviews(contentId);
    if ($('#view-mypage').classList.contains('active')) renderMyReviews();
  } catch (err) {
    toast('리뷰 삭제 중 오류가 발생했습니다.', 'error');
  }
}

// ============================================================
//  5. 최근 검색 기록 & 관심 지역 — users/{uid}
// ============================================================
const searchLabel = (s) =>
  [areaName(s.areaCode), s.contentTypeId ? typeName(s.contentTypeId) : '전체', s.keyword ? `"${s.keyword}"` : '']
    .filter(Boolean).join(' · ');

async function saveSearchHistory() {
  if (!state.user || !state.profile) return;
  const s = { ...state.search };
  const key = (x) => `${x.areaCode}|${x.contentTypeId}|${x.keyword}`;
  const list = [s, ...(state.profile.recentSearches || []).filter((r) => key(r) !== key(s))].slice(0, MAX_RECENT);
  state.profile.recentSearches = list;
  state.profile.lastFilter = { areaCode: s.areaCode, contentTypeId: s.contentTypeId };
  renderRecentChips();
  try {
    await updateDoc(doc(db, 'users', state.user.uid), {
      recentSearches: list, lastFilter: state.profile.lastFilter,
    });
  } catch (err) {
    console.error(err);
  }
}

function applySearch(s) {
  state.mode = 'search';
  state.search = { areaCode: s.areaCode || '', contentTypeId: s.contentTypeId || '', keyword: s.keyword || '' };
  syncFormFromState();
  showView('explore');
  runSearch(true);
  saveSearchHistory();
}

function renderRecentChips() {
  const list = state.profile?.recentSearches || [];
  $('#recentWrap').classList.toggle('hidden', !state.user || list.length === 0);
  $('#recentChips').innerHTML = list.map((s, i) => `<button class="chip" data-recent="${i}">${esc(searchLabel(s))}</button>`).join('');
}
$('#recentChips').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-recent]');
  if (chip) applySearch(state.profile.recentSearches[Number(chip.dataset.recent)]);
});

// 관심 지역 고정 (탐색 화면)
function updatePinButton() {
  const fav = state.profile?.favoriteArea;
  $('#pinAreaBtn').textContent = fav
    ? `📌 관심 지역: ${areaName(fav)} (변경하려면 지역 선택 후 클릭)`
    : '📌 이 지역을 관심 지역으로 고정';
}
$('#pinAreaBtn').addEventListener('click', async () => {
  if (!requireLogin('관심 지역 저장은 로그인 후 이용할 수 있어요.')) return;
  const code = $('#areaSelect').value;
  if (!code) return toast('먼저 지역을 선택해주세요. (전국은 고정할 수 없어요)', 'warn');
  await saveFavoriteArea(code);
});

async function saveFavoriteArea(code) {
  try {
    await updateDoc(doc(db, 'users', state.user.uid), { favoriteArea: code });
    state.profile.favoriteArea = code;
    updatePinButton();
    toast(code ? `'${areaName(code)}'을(를) 관심 지역으로 저장했어요. 다음 접속 시 자동으로 불러옵니다.` : '관심 지역을 해제했어요.', 'success');
  } catch (err) {
    toast('저장 중 오류가 발생했습니다.', 'error');
  }
}

// ============================================================
//  6. 마이페이지
// ============================================================
function renderMyPage() {
  const p = state.profile || {};
  $('#profileAvatar').textContent = displayName().slice(0, 1);
  $('#profileName').textContent = `${displayName()}님`;
  $('#profileEmail').textContent = state.user?.email || '';
  $('#profileJoined').textContent = p.createdAt ? `가입일 ${formatDate(p.createdAt)}` : '';
  $('#favAreaSelect').value = p.favoriteArea || '';
  renderRecentList();
  renderBookmarks();
  renderMyReviews();
}

$('#saveFavAreaBtn').addEventListener('click', () => saveFavoriteArea($('#favAreaSelect').value));

function renderRecentList() {
  const list = state.profile?.recentSearches || [];
  $('#recentList').innerHTML = list.length
    ? list.map((s, i) => `<li><button class="link-btn" data-run="${i}">🔍 ${esc(searchLabel(s))}</button>
        <button class="icon-btn small" data-del="${i}" title="삭제">✕</button></li>`).join('')
    : '<li class="muted">검색 기록이 없습니다.</li>';
}
$('#recentList').addEventListener('click', async (e) => {
  const run = e.target.closest('[data-run]');
  const del = e.target.closest('[data-del]');
  if (run) applySearch(state.profile.recentSearches[Number(run.dataset.run)]);
  if (del) {
    const list = state.profile.recentSearches.filter((_, i) => i !== Number(del.dataset.del));
    await updateRecent(list);
  }
});
$('#clearRecentBtn').addEventListener('click', () => updateRecent([]));

async function updateRecent(list) {
  try {
    await updateDoc(doc(db, 'users', state.user.uid), { recentSearches: list });
    state.profile.recentSearches = list;
    renderRecentList();
    renderRecentChips();
  } catch {
    toast('삭제 중 오류가 발생했습니다.', 'error');
  }
}

function renderBookmarks() {
  const items = [...state.bookmarks.values()];
  $('#bookmarkCount').textContent = items.length;
  $('#bookmarkGrid').innerHTML = items.length
    ? items.map((b) => placeCard(b, { removable: true })).join('')
    : '<p class="muted">아직 찜한 장소가 없어요. 탐색 화면에서 🤍를 눌러보세요!</p>';
}
$('#bookmarkGrid').addEventListener('click', async (e) => {
  const rm = e.target.closest('[data-remove]');
  const card = e.target.closest('.place-card');
  if (rm) {
    e.stopPropagation();
    if (confirm('찜 목록에서 삭제할까요?')) await toggleBookmark(rm.dataset.remove);
    return;
  }
  if (card) openDetail(card.dataset.id);
});

async function renderMyReviews() {
  const ul = $('#myReviewList');
  ul.innerHTML = '<li class="muted">불러오는 중...</li>';
  try {
    const snap = await getDocs(query(collection(db, 'users', state.user.uid, 'reviews'), orderBy('updatedAt', 'desc')));
    ul.innerHTML = snap.empty
      ? '<li class="muted">작성한 리뷰가 없습니다.</li>'
      : snap.docs.map((d) => {
          const r = d.data();
          return `<li data-open="${esc(r.contentId)}">
            <div class="review-top"><b>${esc(r.title)}</b><span class="star">${stars(r.rating)}</span>
            <span class="muted small">${formatDate(r.updatedAt)}</span></div>
            <p>${esc(r.text)}</p></li>`;
        }).join('');
  } catch (err) {
    console.error(err);
    ul.innerHTML = '<li class="muted">리뷰를 불러오지 못했습니다.</li>';
  }
}
$('#myReviewList').addEventListener('click', (e) => {
  const li = e.target.closest('[data-open]');
  if (li) openDetail(li.dataset.open);
});

// ============================================================
//  7. [차별화] 내 주변 여행지 — 위치기반 API (locationBasedList2)
// ============================================================
function getMyLocation() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('이 브라우저는 위치 정보를 지원하지 않습니다.'));
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => reject(new Error('위치 권한이 거부되었거나 위치를 확인할 수 없습니다.')),
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 }
    );
  });
}

$('#nearbyBtn').addEventListener('click', async () => {
  const btn = $('#nearbyBtn');
  btn.disabled = true; btn.textContent = '📍 위치 확인 중...';
  try {
    state.coords = await getMyLocation();
    state.mode = 'nearby';
    state.search.contentTypeId = $('#typeSelect').value;
    await runSearch(true);
    document.querySelector('.result-head').scrollIntoView({ behavior: 'smooth' });
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false; btn.textContent = '📍 내 주변 여행지';
  }
});

// ============================================================
//  8. [차별화] 오늘 어디 갈까? 랜덤 추천
// ============================================================
$('#randomBtn').addEventListener('click', () => {
  const cards = [...document.querySelectorAll('#resultGrid .place-card:not(.skeleton)')];
  if (!cards.length) return toast('먼저 여행지를 검색해주세요.', 'warn');
  const btn = $('#randomBtn');
  btn.disabled = true;
  let i = 0;
  const spins = 14 + Math.floor(Math.random() * cards.length);
  const tick = () => {
    cards.forEach((c) => c.classList.remove('roulette'));
    const card = cards[i % cards.length];
    card.classList.add('roulette');
    if (i === 0) card.scrollIntoView({ block: 'center', behavior: 'smooth' });
    if (++i <= spins) return setTimeout(tick, 60 + i * 8);
    card.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setTimeout(() => {
      card.classList.remove('roulette');
      btn.disabled = false;
      toast(`🎉 오늘의 추천: ${card.querySelector('h3').textContent}`, 'success');
      openDetail(card.dataset.id);
    }, 700);
  };
  tick();
});

// ============================================================
//  9. [차별화] 최적 여행 코스 자동 생성 — users/{uid}/courses/{id}
//     찜한 장소의 좌표(mapx, mapy)로 거리를 계산하고
//     최근접 이웃 + 2-opt 알고리즘으로 총 이동거리가 짧은 순서를 찾는다.
// ============================================================
const course = { selected: new Set(), result: null };
const AVG_SPEED_KMH = 40; // 자동차 평균 이동 속도(추정)

function haversine(a, b) {
  const R = 6371, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const pathLength = (pts) => pts.slice(1).reduce((s, p, i) => s + haversine(pts[i], p), 0);

// start가 있으면 시작점 고정, 없으면 모든 장소를 시작점으로 시도해 최단 경로 선택
function optimizeRoute(points, start) {
  const nearestFrom = (first, rest) => {
    const route = [first];
    const left = [...rest];
    while (left.length) {
      const last = route[route.length - 1];
      let bi = 0;
      left.forEach((p, i) => { if (haversine(last, p) < haversine(last, left[bi])) bi = i; });
      route.push(left.splice(bi, 1)[0]);
    }
    return twoOpt(route);
  };
  const twoOpt = (route) => {
    let improved = true;
    while (improved) {
      improved = false;
      for (let i = 1; i < route.length - 1; i++) {
        for (let j = i + 1; j < route.length; j++) {
          const next = [...route.slice(0, i), ...route.slice(i, j + 1).reverse(), ...route.slice(j + 1)];
          if (pathLength(next) + 1e-9 < pathLength(route)) { route = next; improved = true; }
        }
      }
    }
    return route;
  };
  if (start) return nearestFrom(start, points);
  let best = null;
  points.forEach((p, i) => {
    const r = nearestFrom(p, points.filter((_, k) => k !== i));
    if (!best || pathLength(r) < pathLength(best)) best = r;
  });
  return best;
}

const bookmarkPoints = () =>
  [...state.bookmarks.values()].map((b) => ({
    id: String(b.contentId), title: b.title, image: b.image, addr: b.addr,
    lat: Number(b.mapy), lng: Number(b.mapx), hasCoord: !!(Number(b.mapy) && Number(b.mapx)),
  }));

// 예전에 좌표 없이 저장된 찜은 상세 API로 좌표를 보충
async function fillMissingCoords() {
  const missing = [...state.bookmarks.values()].filter((b) => !(Number(b.mapx) && Number(b.mapy)));
  for (const b of missing) {
    try {
      const d = await getPlaceDetail(b.contentId);
      b.mapx = Number(d.mapx) || null; b.mapy = Number(d.mapy) || null;
      if (b.mapx && b.mapy) {
        await updateDoc(doc(db, 'users', state.user.uid, 'bookmarks', String(b.contentId)), { mapx: b.mapx, mapy: b.mapy });
      }
    } catch { /* 무시 */ }
  }
  return missing.length > 0;
}

async function renderCoursePage() {
  renderPickList();
  renderSavedCourses();
  if (await fillMissingCoords()) renderPickList();
}

function renderPickList() {
  const pts = bookmarkPoints();
  const ul = $('#coursePickList');
  if (!pts.length) {
    ul.innerHTML = `<li class="muted">찜한 장소가 없어요. <button class="link-btn" data-view-go="explore">탐색에서 🤍를 눌러 장소를 담아보세요.</button></li>`;
    ul.querySelector('[data-view-go]').addEventListener('click', () => showView('explore'));
    return;
  }
  ul.innerHTML = pts.map((p) => `
    <li class="${p.hasCoord ? '' : 'disabled'}">
      <label>
        <input type="checkbox" value="${esc(p.id)}" ${course.selected.has(p.id) ? 'checked' : ''} ${p.hasCoord ? '' : 'disabled'} />
        <img src="${esc(p.image || NO_IMAGE)}" alt="" onerror="this.src='${NO_IMAGE}'" />
        <span><b>${esc(p.title)}</b><small class="muted">${p.hasCoord ? esc(p.addr) : '좌표 정보 없음'}</small></span>
      </label>
    </li>`).join('');
}
$('#coursePickList').addEventListener('change', (e) => {
  if (e.target.type !== 'checkbox') return;
  e.target.checked ? course.selected.add(e.target.value) : course.selected.delete(e.target.value);
});
$('#selectAllBtn').addEventListener('click', () => {
  const pts = bookmarkPoints().filter((p) => p.hasCoord);
  const all = pts.every((p) => course.selected.has(p.id));
  pts.forEach((p) => (all ? course.selected.delete(p.id) : course.selected.add(p.id)));
  renderPickList();
});

$('#optimizeBtn').addEventListener('click', async () => {
  const pts = bookmarkPoints().filter((p) => p.hasCoord && course.selected.has(p.id));
  const fromMe = $('#startFromMe').checked;
  if (pts.length < (fromMe ? 1 : 2)) return toast(fromMe ? '장소를 1곳 이상 선택해주세요.' : '장소를 2곳 이상 선택해주세요.', 'warn');
  if (pts.length > 15) return toast('한 코스는 최대 15곳까지 만들 수 있어요.', 'warn');

  let start = null;
  if (fromMe) {
    try {
      const c = await getMyLocation();
      start = { id: 'me', title: '내 위치', lat: c.lat, lng: c.lng, isMe: true };
    } catch (err) { return toast(err.message, 'error'); }
  }
  const before = pathLength(start ? [start, ...pts] : pts); // 선택한 순서 그대로 갔을 때
  const route = optimizeRoute(pts, start);
  course.result = { route, total: pathLength(route), before };
  renderCourseResult(course.result);
});

function routeSvg(route) {
  const W = 460, H = 260, PAD = 30;
  const lats = route.map((p) => p.lat), lngs = route.map((p) => p.lng);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats), minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  const spanLat = maxLat - minLat || 0.01, spanLng = maxLng - minLng || 0.01;
  const scale = Math.min((W - PAD * 2) / spanLng, (H - PAD * 2) / spanLat);
  const offX = (W - spanLng * scale) / 2, offY = (H - spanLat * scale) / 2;
  const xy = route.map((p) => [offX + (p.lng - minLng) * scale, H - (offY + (p.lat - minLat) * scale)]);
  const line = xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return `<svg class="route-map" viewBox="0 0 ${W} ${H}" role="img" aria-label="동선 지도">
    <rect width="${W}" height="${H}" rx="12" fill="#eef6f7"/>
    <polyline points="${line}" fill="none" stroke="#0e7c86" stroke-width="3" stroke-dasharray="7 5" stroke-linecap="round"/>
    ${xy.map(([x, y], i) => `
      <g><circle cx="${x}" cy="${y}" r="13" fill="${route[i].isMe ? '#ff7a59' : '#0e7c86'}" stroke="#fff" stroke-width="3"/>
      <text x="${x}" y="${y + 4.5}" text-anchor="middle" font-size="12" font-weight="700" fill="#fff">${route[i].isMe ? '★' : (route[0].isMe ? i : i + 1)}</text></g>`).join('')}
  </svg>`;
}

const travelMin = (km) => Math.max(1, Math.round((km / AVG_SPEED_KMH) * 60));
const kakaoRoute = (a, b) =>
  `https://map.kakao.com/link/from/${encodeURIComponent(a.title)},${a.lat},${a.lng}/to/${encodeURIComponent(b.title)},${b.lat},${b.lng}`;

function renderCourseResult({ route, total, before }) {
  const saved = before - total;
  const num = (i) => (route[0].isMe ? i : i + 1);
  $('#courseResult').innerHTML = `
    <div class="course-summary">
      <div><span class="muted small">방문 장소</span><b>${route.filter((p) => !p.isMe).length}곳</b></div>
      <div><span class="muted small">총 이동거리</span><b>${formatKm(total)}</b></div>
      <div><span class="muted small">예상 이동시간</span><b>약 ${travelMin(total)}분</b></div>
      ${saved > 0.05 ? `<div class="saved"><span class="small">선택 순서 대비</span><b>${formatKm(saved)} 단축</b></div>` : ''}
    </div>
    ${routeSvg(route)}
    <ol class="timeline">
      ${route.map((p, i) => `
        <li class="${p.isMe ? 'me' : ''}">
          <span class="dot">${p.isMe ? '★' : num(i)}</span>
          <div class="stop">
            <b>${esc(p.title)}</b>
            ${p.isMe ? '' : `<button class="link-btn small" data-detail="${esc(p.id)}">상세 보기</button>`}
          </div>
        </li>
        ${i < route.length - 1 ? `
        <li class="leg"><span>🚗 ${formatKm(haversine(p, route[i + 1]))} · 약 ${travelMin(haversine(p, route[i + 1]))}분</span>
          <a href="${esc(kakaoRoute(p, route[i + 1]))}" target="_blank" rel="noopener" class="small">길찾기 ↗</a></li>` : ''}
      `).join('')}
    </ol>
    <p class="muted small">* 직선거리 기준이며, 이동시간은 평균 ${AVG_SPEED_KMH}km/h로 추정한 값입니다.</p>
    <div class="row">
      <input type="text" id="courseTitle" maxlength="30" placeholder="코스 이름 (예: 서울 고궁 투어)" />
      <button class="btn btn-primary btn-sm" id="saveCourseBtn">💾 코스 저장</button>
    </div>`;
  $('#saveCourseBtn').addEventListener('click', saveCourse);
}
$('#courseResult').addEventListener('click', (e) => {
  const d = e.target.closest('[data-detail]');
  if (d) openDetail(d.dataset.detail);
});

async function saveCourse() {
  if (!course.result) return;
  const title = $('#courseTitle').value.trim() || `나의 여행 코스 (${formatDate(new Date())})`;
  const { route, total } = course.result;
  try {
    const ref = doc(collection(db, 'users', state.user.uid, 'courses'));
    await setDoc(ref, {
      title,
      stops: route.map((p) => ({ id: p.id, title: p.title, lat: p.lat, lng: p.lng, isMe: !!p.isMe })),
      totalKm: Math.round(total * 100) / 100,
      createdAt: serverTimestamp(),
    });
    toast(`'${title}' 코스를 저장했어요!`, 'success');
    renderSavedCourses();
  } catch (err) {
    console.error(err);
    toast('코스 저장 중 오류가 발생했습니다.', 'error');
  }
}

async function renderSavedCourses() {
  const ul = $('#savedCourseList');
  ul.innerHTML = '<li class="muted">불러오는 중...</li>';
  try {
    const snap = await getDocs(query(collection(db, 'users', state.user.uid, 'courses'), orderBy('createdAt', 'desc')));
    course.saved = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    ul.innerHTML = course.saved.length
      ? course.saved.map((c) => `
        <li>
          <button class="link-btn" data-load="${esc(c.id)}">🗺️ ${esc(c.title)}</button>
          <span class="muted small">${c.stops.filter((s) => !s.isMe).length}곳 · ${formatKm(c.totalKm)} · ${formatDate(c.createdAt)}</span>
          <span class="muted small path">${c.stops.map((s) => esc(s.title)).join(' → ')}</span>
          <button class="icon-btn small" data-delcourse="${esc(c.id)}" title="삭제">✕</button>
        </li>`).join('')
      : '<li class="muted">저장한 코스가 없습니다.</li>';
  } catch (err) {
    console.error(err);
    ul.innerHTML = '<li class="muted">코스를 불러오지 못했습니다.</li>';
  }
}
$('#savedCourseList').addEventListener('click', async (e) => {
  const load = e.target.closest('[data-load]');
  const del = e.target.closest('[data-delcourse]');
  if (load) {
    const c = course.saved.find((x) => x.id === load.dataset.load);
    const route = c.stops;
    course.result = { route, total: pathLength(route), before: pathLength(route) };
    renderCourseResult(course.result);
    $('#courseTitle').value = c.title;
    $('#courseResultCard').scrollIntoView({ behavior: 'smooth' });
  }
  if (del && confirm('이 코스를 삭제할까요?')) {
    await deleteDoc(doc(db, 'users', state.user.uid, 'courses', del.dataset.delcourse));
    toast('코스를 삭제했어요.');
    renderSavedCourses();
  }
});
