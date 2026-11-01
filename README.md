# Clody — 필요한 스타일, 누군가의 옷장에서

AI 기반 C2C 패션 렌탈 플랫폼 · 소프트웨어공학 Team 16

## 파일 구성

| 파일 | 역할 |
|---|---|
| `index.html` | 화면 뼈대 |
| `style.css` | 디자인 (모바일 우선, 다크 모드 지원) |
| `app.js` | 화면 흐름 + 도메인 로직 + Firestore 연동 |
| `firebase-config.js` | 내 Firebase 프로젝트 연결 정보 (직접 채워야 함) |
| `firestore.rules` | 데이터베이스 보안 규칙 (Firebase 콘솔에 붙여 넣음) |

## 구현 범위

| 구분 | 내용 |
|---|---|
| 실제 동작 | 익명 로그인 + 닉네임, 의류 등록(사진·세탁 기록·실측·상태 사진), 조건 기반 추천, 대여 신청, 소유자 승인·거절, 상태 전이(승인→배송→착용→반납→완료), 동시 승인 차단, 신청 조회 |
| 모의 처리 | AI 추천(조건 기반 규칙으로 대체), 결제, 배송·세탁(버튼으로 상태만 변경) |
| 정책 가정값 | 배송·세탁 서비스비 8,000원, 플랫폼 수수료 20%, 최대 14일 |

## 1. Firebase 설정 (데이터베이스)

1. https://console.firebase.google.com 에서 **프로젝트 추가** (Google 애널리틱스는 꺼도 됨)
2. **빌드 → Authentication → 시작하기 → 로그인 방법 → 익명** 사용 설정
3. **빌드 → Firestore Database → 데이터베이스 만들기**
   - 위치: `asia-northeast3 (서울)`
   - **프로덕션 모드**로 시작
4. Firestore **규칙** 탭에 `firestore.rules` 내용을 전부 붙여 넣고 **게시**
5. **프로젝트 설정(톱니바퀴) → 일반 → 내 앱 → 웹(</>)** 으로 앱 등록
   - 나오는 `firebaseConfig` 값을 `firebase-config.js`에 붙여 넣기
6. **Authentication → 설정 → 승인된 도메인**에 `내아이디.github.io` 추가

> `apiKey`는 공개되어도 되는 값입니다. 데이터 보호는 보안 규칙이 담당합니다.

## 2. 내 컴퓨터에서 실행해 보기

`app.js`가 ES 모듈이라 파일을 더블클릭하면 동작하지 않습니다. 폴더에서 간단한 서버를 켜세요.

```bash
python -m http.server 8000
# 브라우저에서 http://localhost:8000
```

VS Code를 쓴다면 Live Server 확장으로 열어도 됩니다.

## 3. GitHub Pages로 배포

1. GitHub에서 새 저장소 생성 (예: `clody`, **Public**)
2. 이 폴더의 파일을 저장소에 올리기
   - 웹: 저장소 → **Add file → Upload files** → 파일 끌어다 놓기 → **Commit changes**
   - 또는 명령어:
     ```bash
     git init
     git add .
     git commit -m "Clody v1.0 launch"
     git branch -M main
     git remote add origin https://github.com/내아이디/clody.git
     git push -u origin main
     ```
3. 저장소 → **Settings → Pages**
   - Source: **Deploy from a branch**
   - Branch: **main**, 폴더 **/(root)** → **Save**
4. 1~2분 뒤 `https://내아이디.github.io/clody/` 로 접속

수정할 때는 파일을 고쳐서 다시 커밋하면 자동으로 다시 배포됩니다. 커밋 기록이 "피드백 반영 → 수정" 증빙이 됩니다.

## 4. 테스트 체크리스트 (SSAD Appendix C 기준)

| ID | 테스트 | 기대 결과 |
|---|---|---|
| V-01 | 반납일 < 시작일, 15일 이상, 오늘 날짜 입력 | 오류 문구 표시, 신청 불가 |
| V-01 | 사진 없이 등록, 20MB 사진, PDF 업로드 | 오류 문구 표시 |
| V-02 | 같은 옷·같은 기간 신청 2건을 각각 승인 | 두 번째 승인은 "이미 승인된 대여" 오류 |
| V-03 | 1일 10,000원 × 3일 신청 | 대여자 총액 38,000원, 소유자 정산 24,000원 |
| V-04 | 거절된 신청 / 완료된 거래에 상태 변경 시도 | 버튼 없음, 규칙상 불가 |
| V-06 | 내 옷에 내가 신청 | "내가 올린 옷은 빌릴 수 없어요" |
| V-06 | 다른 사람의 신청 내역 조회 | 보이지 않음 (보안 규칙) |

> 다른 사람 역할로 테스트하려면 **다른 브라우저나 시크릿 창**으로 접속하세요. 익명 로그인은 브라우저마다 다른 사용자로 인식됩니다.

## 알려진 한계

- 익명 로그인이라 브라우저 데이터를 지우면 다른 사용자가 됩니다.
- 사진은 Firestore 문서에 압축 저장합니다 (Firebase Storage는 유료 요금제 필요).
- 배송 단계·반납 확인은 실제 물류와 연결되지 않은 버튼 조작입니다.
- 결제·정산은 금액 계산과 표시까지만 구현했습니다.
