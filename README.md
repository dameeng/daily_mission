# 데일리미션

친구들과 각자 미션을 정하고, 매일 사진으로 인증해서 공유하는 앱입니다.

## 실행

```powershell
npm install
npm run dev
```

브라우저에서 http://localhost:5173 을 열면 됩니다. 휴대폰에서 보려면 같은 와이파이에 연결한 뒤 터미널에 나오는 `Network:` 주소로 접속하세요.

## 규칙
- ⏰ 매일 **한국 시간 자정**까지 인증해야 합니다
- 📷 인증할 때 **사진은 필수**이고, 하루에 한 번만 할 수 있습니다
- ✏️ 미션 주제는 **달력 기준 한 달에 한 번**만 바꿀 수 있습니다 (바꿔도 연속 기록은 이어짐)

## 화면
| 탭 | 내용 |
|---|---|
| 오늘 | 자정까지 남은 시간, 그룹 달성률, 내 인증 버튼, 친구들 인증 사진 |
| 내 기록 | 연속 일수, 이번 달 달성 횟수, 사진 달력 |
| 내 미션 | 주제 정하기와 바꾸기 (월 1회 잠금), 지난 주제 기록 |
| 설정 | 초대코드, 프로토타입 도구 (사용자 전환, 데이터 초기화) |

> 처음 들어가면 **"데모 그룹 만들기"**를 눌러 보세요. 친구 3명과 지난 3주치 기록이 들어간 그룹이 만들어집니다.
> 설정 탭에서 사용자를 바꾸면 한 기기에서 여러 사람 역할을 해볼 수 있습니다.

## 두 가지 모드
| 모드 | 언제 | 특징 |
|---|---|---|
| 프로토타입 | `.env.local` 이 없을 때 | 이 브라우저에만 저장, 닉네임만으로 로그인, 데모 그룹과 사용자 전환 도구 |
| 실제 서비스 | `.env.local` 에 Supabase 값이 있을 때 | 친구들과 공유, 이메일·구글·카카오 로그인, 규칙은 서버가 검사 |

키가 있어도 프로토타입 화면을 보고 싶으면 PowerShell에서 이렇게 실행하세요.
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
  api/rules.js          주제 변경 가능 여부 (화면 표시용)
  lib/date.js           한국 시간 날짜 계산, 연속 일수
  lib/image.js          사진 압축
supabase/schema.sql     DB 전체 최신본 (새 프로젝트는 이것 하나만 실행)
supabase/migrations/    이미 쓰는 프로젝트용 업데이트 기록 (001, 002, 003 …)
```

## Supabase 연결하기

### 1. 프로젝트 만들기
[supabase.com](https://supabase.com)에 가입하고 **New project**를 만듭니다. 지역은 **Northeast Asia (Seoul)**을 고르세요. 무료 플랜으로 충분합니다.

### 2. DB 만들기
대시보드 왼쪽 **SQL Editor** → **New query**에 `supabase/schema.sql` 내용을 통째로 붙여넣고 **Run**을 누릅니다. 테이블, 규칙, 보안 정책, 사진 저장소가 한 번에 만들어집니다.

### 3. 키 넣기
**Project Settings → API**(또는 **API Keys**)에서 Project URL과 anon(publishable) 키를 복사합니다. 프로젝트 폴더에서 `.env.example`을 복사해 `.env.local`을 만들고 값을 채웁니다.
```
VITE_SUPABASE_URL=https://프로젝트ID.supabase.co
VITE_SUPABASE_ANON_KEY=복사한 anon 키
```
⚠️ `service_role` 키는 절대 넣지 마세요. 모든 보안 정책을 무시하는 관리자 키입니다.

그다음 개발 서버를 껐다 다시 켜면(`npm run dev`) 실제 서비스 모드로 바뀝니다.

### 4. 로그인 설정
**Authentication → URL Configuration**
- Site URL: `http://localhost:5173` (배포 후에는 배포 주소로 변경)
- Redirect URLs: `http://localhost:5173`, 휴대폰 테스트용 `http://내PC IP:5173`, 배포 주소

**이메일 로그인**은 따로 설정하지 않아도 바로 됩니다. 다만 무료 플랜의 기본 메일 발송은 시간당 몇 통으로 제한되어 있어서, 사용자가 늘면 Authentication → SMTP 설정이 필요합니다.

**구글 로그인** (선택): Google Cloud Console에서 OAuth 클라이언트를 만들고, 승인된 리디렉션 URI에 `https://프로젝트ID.supabase.co/auth/v1/callback`을 넣은 뒤, Supabase의 Authentication → Providers → Google에 클라이언트 ID와 비밀번호를 입력합니다.

**카카오 로그인** (선택): Kakao Developers에서 앱을 만들고, 카카오 로그인을 켠 뒤 Redirect URI에 위와 같은 callback 주소를 넣습니다. REST API 키와 Client Secret을 Supabase의 Providers → Kakao에 입력합니다. 카카오는 이메일 정보 제공에 비즈 앱 전환이 필요할 수 있습니다.

설정하지 않은 로그인 버튼을 누르면 "provider is not enabled" 오류가 나옵니다. 처음에는 이메일 로그인만으로 테스트해도 됩니다.

### 5. 확인
- 이메일로 로그인 → 닉네임 정하기 → 그룹 만들기 → 초대코드를 친구에게 공유
- 친구가 다른 기기에서 로그인하고 초대코드로 참여하면, 서로의 인증 사진이 보입니다

## 서버가 검사하는 규칙
- 인증 날짜는 **서버가 한국 시간으로 정합니다.** 기기 시계를 바꿔도 지난 날짜를 채울 수 없습니다
- 사진 경로가 없는 인증, 같은 날 두 번째 인증은 DB가 거부합니다
- 같은 달 두 번째 주제 변경은 트리거가 거부하고, 바뀌기 전 주제는 기록으로 남습니다
- 같은 그룹 사람의 기록만 볼 수 있고, 인증은 수정·삭제할 수 없습니다
- 사진은 비공개 저장소에 올라가고, **같은 그룹 사람에게만** 1시간짜리 주소로 보여줍니다
- 닉네임도 같은 그룹 사람에게만 보입니다
- 사진은 올리기 전에 다시 그려서 저장하므로, 사진 속 위치(GPS) 정보가 지워집니다
- 이미 쓰고 있는 프로젝트는 `supabase/migrations/`에서 아직 실행하지 않은 번호만 순서대로 실행하세요

## 배포 (GitHub Pages)
사이트 주소: https://dameeng.github.io/daily_mission/

- `master`에 올리면 `.github/workflows/deploy.yml`이 자동으로 빌드하고 배포합니다 (1~2분)
- `deploy.yml`은 **깃허브 웹사이트에서만** 만들고 고치세요. 소스트리로 올리면 `workflow` 권한 오류가 납니다
- 처음 한 번: 저장소 **Settings → Pages → Source**를 **GitHub Actions**로 설정
- Supabase **Authentication → URL Configuration**의 Site URL과 Redirect URLs에 위 주소 추가
- 배포 상태는 저장소의 **Actions** 탭에서 볼 수 있습니다

## 다음 단계
- PWA 설정 (홈 화면에 추가)
- 마감 전 미완료자 알림 (Supabase Edge Functions + 예약 작업)
