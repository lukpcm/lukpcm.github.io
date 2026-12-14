# ⏱️ Time Tracker · GitHub Pages Edition

PC를 켜두지 않고도 아이패드·모바일·PC 브라우저에서 바로 사용할 수 있는 **개인용 뽀모도로 & 출퇴근 타임 트래커**입니다.  
웹 UI는 GitHub Pages(`github.io`)로 동작하고, 모든 기록(`.json`, `.md`)은 **본인의 비공개(Private) GitHub 저장소**에 안전하게 저장됩니다.

## 화면 미리보기

| 트래커 (다크 모드 · 회전형 뽀모도로 다이얼) | 실시간 대시보드 (라이트 모드 · 출근/재택 비교) |
| :---: | :---: |
| <img src="docs/tracker-preview.png" alt="트래커 다크 모드 화면" width="320" /> | <img src="docs/dashboard-preview.png" alt="실시간 대시보드 화면" width="520" /> |

---

## 주요 기능

- **🍅 회전형 뽀모도로 다이얼 & ⏱️ 스톱워치**
  - 기본 **45분 집중 / 5분 휴식** (상단 입력칸에서 자유롭게 조절 가능)
  - 뽀모도로 모드에서는 남은 시간을 시계 눈금·부채꼴·외곽 아크로 보여주는 **회전형 원형 다이얼** 제공
  - 스톱워치 모드에서는 **숫자 시계 전용** 표시
  - 타이머 실행 중 다른 카테고리를 누르면 이전 활동이 자동 저장되고 바로 전환됨
  - 기기 화면 잠금/탭 전환 후 복귀해도 시작 시각 기준으로 경과 시간을 정확히 정산
- **🏢 출퇴근 & 🏡 재택근무 관리**
  - `🏢 출근` / `🏠 퇴근` 버튼 기록 및 시각(`09:15`) **클릭 수정·초기화** 지원
  - **출근 이후 기록되지 않은 시간은 자동으로 `☕ 휴식`에 합산** (앱을 닫았다 켜도 유지)
  - `🏡 재택근무` 체크박스로 일별 근무 형태를 구분합니다.
- **💭 딴생각 메모 수집**
  - 집중 중 떠오른 잡념이나 할 일을 타이머를 멈추지 않고 즉시 메모하고 완료 체크 가능
- **📊 주간 리포트 & 실시간 대시보드**
  - 일요일부터 토요일까지의 기록을 해당 주 월요일의 ISO 주차 번호(`YYYY-Www`)로 표시합니다.
  - 주간 기록을 저장하면 `data/sunday/YYYY-Www.json`과 `data/sunday/YYYY-Www.md`(Obsidian/GitHub 호환 리포트)가 생성·갱신됩니다. 기존 `data/YYYY-Www.json`은 날짜에 맞게 읽어 새 주차 화면에 표시합니다.
  - 카테고리 비중 도넛 차트(`오늘` / `전체`) 및 일별 활동 추이(`막대그래프` / `시간표`) 제공. 시간표의 각 요일은 오전 6시부터 다음 날 오전 6시까지이며, 막대를 선택하면 시간과 메모를 확인할 수 있습니다.
  - `⚙️` 메뉴에서 이번 주 `.md` / `.json` 파일 즉시 다운로드 가능
- **🌙 다크 모드 / 라이트 모드**
  - 기기 테마 자동 감지 및 상단 `🌙 다크` / `☀️ 라이트` 버튼으로 즉시 전환 (차트 포함 전체 UI 대응)
- **☀️ 화면 켜둠 유지 (Screen Wake Lock)**
  - 상단 `🌙 화면 켜둠` 버튼으로 웹앱 실행 중 아이패드/모바일 화면이 자동으로 꺼지지 않게 유지 (다른 앱 복귀 시 자동 재활성화, iPadOS 18.4+ 홈 화면 웹앱 지원)
- **📱 iPad / 모바일 웹앱(PWA) & 반응형 UI**
  - 아이패드 가로/PC에서는 **왼쪽 트래커 + 오른쪽 대시보드** 2단 분할, 모바일/세로 화면에서는 탭 전환 지원
  - Safari **홈 화면에 추가** 시 주소창 없이 독립 앱처럼 실행
- **🔒 비공개 저장 & 🧪 로컬 미리보기**
  - 개인 데이터는 별도 **Private GitHub Repo**에 최소 권한 Fine-grained Token으로만 저장
  - GitHub 연결 전에도 **🧪 GitHub 없이 로컬 미리보기** 버튼으로 브라우저에서 바로 체험 가능

---

## 간단한 사용 방법

### 1) 데이터 저장용 Private Repo 만들기
1. GitHub에서 새 저장소를 만듭니다 (예: `time-track-data`).
2. 반드시 **Private**으로 설정합니다.

### 2) 전용 토큰(Fine-grained PAT) 발급하기
1. GitHub → **Settings** → **Developer settings** → **Personal access tokens → Fine-grained tokens** → **Generate new token**
2. **Repository access**에서 `Only select repositories` 선택 → 방금 만든 **`time-track-data` 1개만 지정**
3. **Repository permissions → Contents**를 **Read and write**로 설정 후 토큰(`github_pat_...`) 발급

### 3) 접속 및 연결하기
1. 웹앱 주소(예: `https://ppado.github.io`)로 접속합니다.
2. 로그인 화면에 **GitHub 아이디 / Private Repo 이름(`time-track-data`) / 토큰**을 1회 입력하고 **🔒 GitHub 연결 및 시작**을 누릅니다.
   - 입력한 토큰은 브라우저(`localStorage`)에만 저장되며 외부 서버로 전송되지 않습니다.

### 4) 아이패드 / 아이폰 홈 화면에 앱처럼 추가하기
1. 반드시 **Safari**에서 웹앱 주소를 엽니다.
2. **공유(□↑) → 홈 화면에 추가**를 선택합니다.
3. **웹 앱으로 열기(Open as Web App)** 스위치가 **ON**인지 확인하고 추가하면 주소창 없이 전체화면 앱으로 실행됩니다.

---

## 내 GitHub 계정으로 직접 배포(Fork)해서 쓰기

1. 이 저장소를 본인 계정으로 **Fork**하거나 파일들을 `<본인아이디>.github.io` 저장소에 업로드합니다.
2. 저장소 **Settings → Pages → Build and deployment**에서 `main` 브랜치 `/ (root)`를 선택해 GitHub Pages를 활성화합니다.
3. 이후 본인 `https://<본인아이디>.github.io` 주소로 동일하게 연결해 사용하시면 됩니다.

### (선택) Obsidian과 연동하기
- 데이터용 Private Repo(`time-track-data`)를 로컬 Obsidian 보관함 폴더에 `git clone` 해두면, 트래커에서 기록한 주간 `.md` 리포트를 `git pull` 또는 **Obsidian Git** 플러그인으로 바로 열람할 수 있습니다.
