// ============================================================
//  한국관광공사 국문 관광정보 서비스_GW (KorService2) 호출 모듈
// ============================================================
import { TOUR_API_KEY } from './config.js';

const BASE_URL = 'https://apis.data.go.kr/B551011/KorService2';

export const AREAS = [
  { code: '', name: '전국' },
  { code: '1', name: '서울' }, { code: '2', name: '인천' }, { code: '3', name: '대전' },
  { code: '4', name: '대구' }, { code: '5', name: '광주' }, { code: '6', name: '부산' },
  { code: '7', name: '울산' }, { code: '8', name: '세종' }, { code: '31', name: '경기' },
  { code: '32', name: '강원' }, { code: '33', name: '충북' }, { code: '34', name: '충남' },
  { code: '35', name: '경북' }, { code: '36', name: '경남' }, { code: '37', name: '전북' },
  { code: '38', name: '전남' }, { code: '39', name: '제주' },
];

export const CONTENT_TYPES = [
  { id: '', name: '전체' },
  { id: '12', name: '관광지' }, { id: '14', name: '문화시설' }, { id: '15', name: '축제·행사' },
  { id: '25', name: '여행코스' }, { id: '28', name: '레포츠' }, { id: '32', name: '숙박' },
  { id: '38', name: '쇼핑' }, { id: '39', name: '음식점' },
];

export const areaName = (code) => AREAS.find((a) => a.code === String(code ?? ''))?.name ?? '전국';
export const typeName = (id) => CONTENT_TYPES.find((t) => t.id === String(id ?? ''))?.name ?? '기타';

// Encoding 키(%가 포함된 키)를 넣으면 이중 인코딩되어 인증 오류가 나므로 한 번 디코딩한다.
function getServiceKey() {
  let key = (TOUR_API_KEY || '').trim();
  if (key.includes('%')) {
    try { key = decodeURIComponent(key); } catch { /* 그대로 사용 */ }
  }
  return key;
}

async function callApi(operation, params = {}) {
  const query = {
    serviceKey: getServiceKey(),
    MobileOS: 'ETC',
    MobileApp: 'TripPick',
    _type: 'json',
    ...params,
  };
  // 빈 값 파라미터는 보내지 않음
  Object.keys(query).forEach((k) => {
    if (query[k] === '' || query[k] === null || query[k] === undefined) delete query[k];
  });

  const url = `${BASE_URL}/${operation}?${new URLSearchParams(query).toString()}`;

  let res;
  try {
    res = await fetch(url);
  } catch {
    throw new Error('네트워크 오류로 관광정보를 불러오지 못했습니다.');
  }
  const text = await res.text();

  // 인증키 오류 등은 _type=json 이어도 XML로 오는 경우가 있어 텍스트로 먼저 받는다.
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    const msg =
      text.match(/<returnAuthMsg>(.*?)<\/returnAuthMsg>/)?.[1] ||
      text.match(/<resultMsg>(.*?)<\/resultMsg>/)?.[1] ||
      text.slice(0, 80);
    throw new Error(`API 응답 오류: ${msg}`);
  }

  const header = data?.response?.header;
  if (!header) {
    throw new Error(`API 응답 오류: ${data?.resultMsg || JSON.stringify(data).slice(0, 80)}`);
  }
  if (header.resultCode !== '0000') {
    throw new Error(`API 오류(${header.resultCode}): ${header.resultMsg}`);
  }

  const body = data.response.body || {};
  let items = body.items?.item ?? [];
  if (!Array.isArray(items)) items = [items]; // 결과가 1건이면 객체로 옴
  return { items, totalCount: Number(body.totalCount || 0) };
}

/** 지역/유형/키워드로 관광정보 목록 조회 */
export function searchPlaces({ areaCode = '', contentTypeId = '', keyword = '', pageNo = 1, numOfRows = 12 }) {
  const common = { areaCode, contentTypeId, pageNo, numOfRows, arrange: 'Q' }; // Q: 수정일순(대표이미지 있는 것 우선)
  if (keyword.trim()) {
    return callApi('searchKeyword2', { ...common, keyword: keyword.trim() });
  }
  return callApi('areaBasedList2', common);
}

/** 위치 기반 조회 (내 주변 여행지) — mapX: 경도, mapY: 위도, radius: 미터 */
export function nearbyPlaces({ mapX, mapY, radius = 10000, contentTypeId = '', pageNo = 1, numOfRows = 12 }) {
  return callApi('locationBasedList2', {
    mapX, mapY, radius, contentTypeId, pageNo, numOfRows, arrange: 'E', // E: 거리순
  });
}

/** 상세(공통) 정보 조회 */
export async function getPlaceDetail(contentId) {
  const { items } = await callApi('detailCommon2', { contentId });
  if (!items.length) throw new Error('상세 정보를 찾을 수 없습니다.');
  return items[0];
}
