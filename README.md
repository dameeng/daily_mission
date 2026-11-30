# 데일리미션

친구들과 각자 미션을 정하고, 매일 사진으로 인증해서 공유하는 앱입니다.

👉 **사이트 주소: https://dameeng.github.io/daily_mission/**

휴대폰에서는 위 주소를 열고 **홈 화면에 추가**하면 앱처럼 쓸 수 있습니다.
- 아이폰: **Safari**로 열기 → 공유 버튼(□↑) → **홈 화면에 추가**
- 안드로이드: **크롬**으로 열기 → ⋮ 메뉴 → **홈 화면에 추가** 또는 **앱 설치**

## 규칙
- ⏰ 매일 **한국 시간 자정**까지 인증해야 합니다
- 📷 인증할 때 **사진은 필수**이고, 하루에 한 번만 할 수 있습니다
- 🏃 운동 같은 미션은 **시작·끝 사진 2장**으로 인증할 수 있습니다 (최소 10분 간격, 자정까지 끝 사진이 없으면 "시작만 함")
- ✏️ 미션 주제와 인증 방식은 **달력 기준 한 달에 한 번**만 바꿀 수 있습니다 (바꿔도 연속 기록은 이어짐)
- 👑 그룹을 만든 사람이 **방장**입니다. 방장만 멤버 내보내기, 방장 넘기기, 벌칙 룰렛 돌리기를 할 수 있습니다

## 화면
| 탭 | 내용 |
|---|---|
| 🏠 오늘 | 자정까지 남은 시간, 그룹 달성률, 내 인증 버튼, 친구들 오늘 인증과 최근 7일 |
| 📅 기록 | **모두**: 그룹 달력, 날짜를 누르면 그날 모두의 인증 / **사람**: 그 사람의 달력과 기록 목록 |
| 🎰 벌칙 | 기간과 후보 방식을 골라 사람 → 벌칙 룰렛, 벌칙 목록(멤버 누구나 추가), 지난 결과 |
| 🎯 내 미션 | 주제와 인증 방식(사진 1장 / 시작·끝 2장) 정하기, 지난 미션 |
| ⚙️ 설정 | 초대코드, 멤버 목록(방장 기능), 앱 설치 안내, 로그아웃, 그룹 나가기, 회원 탈퇴 |

## 내 컴퓨터에서 실행 (개발용)

```powershell
npm install
npm run dev
```

브라우저에서 http://localhost:5173 을 열면 됩니다. 휴대폰에서 보려면 같은 와이파이에 연결한 뒤 터미널에 나오는 `Network:` 주소로 접속하세요.

### 두 가지 모드
| 모드 | 언제 | 특징 |
|---|---|---|
| 프로토타입 | `.env.local` 이 없을 때 | 이 브라우저에만 저장, 닉네임만으로 로그인, 데모 그룹과 사용자 전환 도구 |
| 실제 서비스 | `.env.local` 에 Supabase 값이 있을 때 | 친구들과 공유, 이메일 + 비밀번호 로그인, 규칙은 서버가 검사 |

키가 있어도 프로토타입 화면을 보고 싶으면 이렇게 실행하세요. 프로토타입에서는 **"데모 그룹 만들기"**로 가짜 친구 3명과 3주치 기록을 만들 수 있습니다.
```powershell
$env:VITE_FORCE_MOCK='1'; npm run dev
```

## 구조
```
src/
  App.jsx               화면 전체
  api/index.js          .env.local 유무로 아래 둘 중 하나를 고름
  api/supabaseApi.js    실제 백엔드 (Supabase)
  api/mockApi.js        프로토타입용 가짜 백엔드 (localStorage)
  api/rules.js          미션 변경 가능 여부 (화면 표시용)
  lib/date.js           한국 시간 날짜 계산, 연속 일수
  lib/image.js          사진 압축
public/                 앱 아이콘 (PWA)
supabase/schema.sql     DB 전체 최신본 (새 프로젝트는 이것 하나만 실행)
supabase/migrations/    이미 쓰는 프로젝트용 업데이트 기록 (001, 002, 003, 004 …)
blog/                   개발일지
.github/workflows/      GitHub Pages 자동 배포
```

## Supabase 연결하기 (새로 만들 때)

### 1. 프로젝트 만들기
[supabase.com](https://supabase.com)에 가입하고 **New project**를 만듭니다. 지역은 **Northeast Asia (Seoul)**을 고르세요. 무료 플랜으로 충분합니다.

### 2. DB 만들기
대시보드 왼쪽 **SQL Editor** → **New query**에 `supabase/schema.sql` 내용을 통째로 붙여넣고 **Run**을 누릅니다. 테이블, 규칙, 보안 정책, 사진 저장소가 한 번에 만들어집니다.

이미 쓰고 있는 프로젝트라면 `schema.sql`은 다시 실행하지 말고, `supabase/migrations/`에서 아직 실행하지 않은 번호만 순서대로 실행하세요.

### 3. 키 넣기
**Project Settings → API Keys**에서 Project URL과 **Publishable 키**(`sb_publishable_…`)를 복사합니다. 프로젝트 폴더에서 `.env.example`을 복사해 `.env.local`을 만들고 값을 채웁니다.
```
VITE_SUPABASE_URL=https://프로젝트ID.supabase.co
VITE_SUPABASE_ANON_KEY=복사한 publishable 키
```
⚠️ **Secret 키**(`sb_secret_…`, `service_role`)는 절대 넣지 마세요. 모든 보안 정책을 무시하는 관리자 키입니다.

그다음 개발 서버를 껐다 다시 켜면(`npm run dev`) 실제 서비스 모드로 바뀝니다.

### 4. 로그인 주소 설정
**Authentication → URL Configuration**
- **Site URL:** `https://dameeng.github.io/daily_mission/`
- **Redirect URLs:** 아래를 모두 추가
  - `https://dameeng.github.io/daily_mission/` (배포 사이트)
  - `http://localhost:5173` (내 컴퓨터에서 개발할 때)

가입 확인 메일과 비밀번호 재설정 메일의 링크가 이 주소로 돌아옵니다.

**이메일 + 비밀번호 로그인**은 따로 설정하지 않아도 바로 됩니다. 다만 무료 플랜의 기본 메일 발송은 **시간당 2통 정도**로 제한되어 있어서, 친구들이 한꺼번에 가입하면 확인 메일이 늦게 올 수 있습니다. 또 기본 메일 발송을 쓰는 동안에는 메일 양식을 고칠 수 없습니다. 둘 다 Authentication → SMTP에서 메일 발송 서버(예: Gmail)를 연결하면 해결됩니다.

**구글·카카오 로그인** (선택): 각 개발자 사이트에서 앱을 만들고, 리디렉션 주소에 `https://프로젝트ID.supabase.co/auth/v1/callback`을 넣은 뒤 Supabase의 Authentication → Providers에서 켭니다. 켠 로그인만 `.env.local`의 `VITE_AUTH_PROVIDERS=kakao,google`에 적으면 버튼이 보입니다.

## 서버가 검사하는 규칙
- 인증 날짜와 시각은 **서버가 한국 시간으로 정합니다.** 기기 시계를 바꿔도 지난 날짜를 채울 수 없습니다
- 사진 없는 인증, 같은 날 두 번째 인증, 시작 후 10분이 안 된 끝 사진은 DB가 거부합니다
- 같은 달 두 번째 미션 변경은 트리거가 거부하고, 바뀌기 전 미션은 기록으로 남습니다
- 같은 그룹 사람의 기록·닉네임·사진만 볼 수 있고, 인증은 지울 수 없습니다
- 사진은 비공개 저장소에 올라가고, 같은 그룹 사람에게만 1시간짜리 주소로 보여줍니다
- 사진은 올리기 전에 다시 그려서 저장하므로, 사진 속 위치(GPS) 정보가 지워집니다
- 방장 기능과 벌칙 룰렛은 DB 함수가 방장인지 검사하고, 룰렛의 사람·벌칙도 **서버가 무작위로** 뽑습니다
- 회원 탈퇴 시 사진 파일과 프로필·미션·인증 기록이 모두 지워집니다

## 배포 (GitHub Pages)
사이트 주소: **https://dameeng.github.io/daily_mission/**

- `master`에 올리면 `.github/workflows/deploy.yml`이 자동으로 빌드하고 배포합니다 (1~2분)
- `deploy.yml`은 **깃허브 웹사이트에서만** 만들고 고치세요. 소스트리로 올리면 `workflow` 권한 오류가 납니다
- 처음 한 번: 저장소 **Settings → Pages → Source**를 **GitHub Actions**로 설정
- 배포 상태는 저장소의 **Actions** 탭에서 볼 수 있습니다
- DB를 바꾼 업데이트는 **Supabase에서 SQL을 먼저 실행한 뒤** 코드를 올려야 오류가 나지 않습니다

## 다음 단계
- 마감 전 미완료자 알림 (Supabase Edge Functions + 예약 작업)
- 친구 인증에 응원 이모지
- 카카오 로그인
