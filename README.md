# ✈️ TripPick — 전국 관광지 탐색 & 나만의 여행 리스트

> 한국관광공사 Open API로 전국의 관광지를 찾고, 찜한 장소들로 **이동거리가 가장 짧은 여행 코스를 자동으로 설계**해주는 웹 서비스입니다.
> "정보 조회"에서 끝나지 않고 **찜 → 동선 최적화 → 코스 저장**까지 여행 계획 전 과정을 한 곳에서 해결합니다.

- 🔗 **배포 주소**: https://seungheeko5.github.io/trip-pick/
- 📦 **레포지토리**: https://github.com/SeungHeeKo5/trip-pick

---

## 1. 선택한 Open API
| 항목 | 내용 |
|---|---|
| API | **한국관광공사_국문 관광정보 서비스_GW** (공공데이터포털) |
| 호출 주소 | `https://apis.data.go.kr/B551011/KorService2` |
| 사용 기능 | `areaBasedList2` (지역·유형별 목록), `searchKeyword2` (키워드 검색), `locationBasedList2` (내 주변), `detailCommon2` (상세 정보) |
| 응답 형식 | JSON (`_type=json`) |

## 2. 주요 기능

### ① 기본 기능 — 회원가입 / 로그인
- Firebase Authentication(이메일/비밀번호) 기반 회원가입·로그인·로그아웃
- 회원가입 항목: **이메일(ID)**, **비밀번호**, **이름**
  - 이메일 형식 실시간 검증, 비밀번호 6자 이상·재입력 일치 확인
  - Firebase 오류 코드를 한국어 메시지로 변환해 표시
- 이름은 Auth `displayName`과 Firestore `users/{uid}`에 함께 저장해 헤더·마이페이지에 "OO님"으로 표시
- 로그인 상태 유지 (`onAuthStateChanged`)

### ② 관광정보 조회
- 지역(17개 시·도) × 유형(관광지·문화시설·축제·여행코스·레포츠·숙박·쇼핑·음식점) × 키워드 조합 검색
- 카드형 결과 목록, 더 보기(페이지네이션), 로딩 스켈레톤 / 결과 없음 / 오류 + 다시 시도 처리
- 상세 모달: 대표 이미지, 주소, 문의처, 소개글, 홈페이지, 카카오맵 지도 링크

### ③ 자율 선택 기능 (예시 1·2·3 모두 구현)
| 기능 | 설명 | 저장 위치 |
|---|---|---|
| ❤️ **찜(북마크)** | 카드·상세에서 찜 추가/취소, 마이페이지에서 목록 조회·삭제 | `users/{uid}/bookmarks/{contentId}` |
| ✍️ **별점 리뷰** | 장소별 1~5점 별점 + 후기 작성·수정·삭제, 평균 별점 표시, 다른 사용자 리뷰 열람, 마이페이지 "내가 쓴 리뷰" | `places/{contentId}/reviews/{uid}`, `users/{uid}/reviews/{contentId}` |
| 🕘 **최근 검색 기록** | 검색 조건(지역·유형·키워드) 최대 8개 저장, 칩 클릭으로 재검색, 개별/전체 삭제 | `users/{uid}.recentSearches` |
| 📌 **관심 지역 고정** | 관심 지역을 저장하면 **재접속 시 자동으로 해당 지역 목록을 불러옴** (미설정 시 마지막 검색 조건 복원) | `users/{uid}.favoriteArea`, `lastFilter` |

### ④ 차별화 기능 ✨
| 기능 | 설명 |
|---|---|
| 🗺️ **최적 여행 코스 자동 생성** | 찜한 장소를 선택하면 API의 좌표(mapx, mapy)로 하버사인 거리를 계산하고 **최근접 이웃 + 2-opt 알고리즘**으로 총 이동거리가 가장 짧은 방문 순서를 찾아줌. 구간별 거리·예상 이동시간, 총거리, "선택 순서 대비 단축 거리", SVG 동선 지도, 구간별 카카오맵 길찾기 링크 제공. "내 위치에서 출발" 옵션 지원. 코스는 `users/{uid}/courses`에 저장·불러오기·삭제 |
| 📍 **내 주변 여행지** | 브라우저 위치 정보(Geolocation)로 반경 10km 내 관광지를 가까운 순으로 조회하고 거리 표시 (`locationBasedList2`) |
| 🎲 **오늘 어디 갈까?** | 검색 결과 카드 중 하나를 룰렛 애니메이션으로 무작위 추천 후 상세 정보 표시 |

## 3. 기술 스택
- **Frontend**: HTML5, CSS3, Vanilla JavaScript (ES Modules) — 빌드 과정 없이 정적 파일로 동작
- **Backend/DB**: Firebase Authentication, Cloud Firestore (CDN 모듈 v10)
- **Open API**: 공공데이터포털 한국관광공사 관광정보 서비스
- **Deploy**: GitHub Pages

## 4. 데이터 구조 & 보안
```
users/{uid}                     name, email, favoriteArea, lastFilter, recentSearches[], createdAt
 ├─ bookmarks/{contentId}       title, image, addr, contentTypeId, mapx, mapy, createdAt
 ├─ courses/{autoId}            title, stops[{id,title,lat,lng}], totalKm, createdAt
 └─ reviews/{contentId}         title, rating, text, updatedAt   (내 리뷰 사본)
places/{contentId}/reviews/{uid} uid, name, rating, text, createdAt, updatedAt
```
- Firestore 보안 규칙(`firestore.rules`): 사용자 데이터는 **본인만** 읽기/쓰기, 리뷰는 누구나 읽기 가능하지만 **본인 리뷰만** 작성·수정·삭제, 별점 1~5 정수 / 내용 300자 이하 검증
- API 응답 문자열은 모두 HTML 이스케이프 처리해 XSS 방지

### 보안 고려사항
- **Firebase 설정값(apiKey 등)**: 웹 앱에서 공개되도록 설계된 프로젝트 식별 값이며, 실제 데이터 보호는 Firestore 보안 규칙으로 처리
- **공공데이터포털 인증키**: GitHub Pages는 정적 호스팅이라 브라우저가 API를 직접 호출하므로 키가 클라이언트에 노출되는 한계가 있음
  - 대응: 무료 개발계정(일일 트래픽 제한) 사용, 과제 평가 종료 후 인증키 재발급 예정
  - 개선 방향: Cloudflare Workers·Firebase Functions 등 서버리스 프록시를 두어 키를 서버 측에서만 사용

## 5. 배포 시 고려한 점
- GitHub Pages(HTTPS)에서 혼합 콘텐츠 오류가 나지 않도록 API는 `https://` 주소로 호출하고, `http://`로 오는 이미지 URL은 `https://`로 변환
- 인증키 오류 시 JSON 대신 XML이 오는 경우를 대비해 응답을 텍스트로 받아 파싱하고 오류 메시지를 화면에 표시
- Encoding 키를 넣으면 이중 인코딩되는 문제를 막기 위해 키를 한 번 디코딩 후 `URLSearchParams`로 전달
- 빌드가 필요 없는 정적 구조로 만들고, 파일을 루트에 두어 GitHub Pages 상대 경로 문제를 방지

## 6. 실행 방법
1. `js/config.js`에 Firebase 설정값과 공공데이터포털 인증키 입력
2. Firebase 콘솔에서 이메일/비밀번호 로그인 활성화, Firestore 생성 후 `firestore.rules` 내용 게시
3. GitHub Pages 활성화 (Settings → Pages → `main` 브랜치 / root)

## 7. 폴더 구조
```
├─ index.html       # 화면 구조
├─ style.css        # 스타일
├─ config.js        # Firebase 설정, API 키
├─ api.js           # 관광정보 API 호출 모듈
├─ app.js           # 인증, 화면, Firestore, 코스 최적화 로직
├─ firestore.rules  # Firestore 보안 규칙
└─ README.md
```
