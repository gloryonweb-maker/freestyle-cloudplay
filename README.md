# Freestyle CloudPlay

삼성 더 프리스타일 1세대(Tizen 6.5)에서 클라우드 게임 웹을 바로 열어 주는 전용 앱이다.

> 개인 프로젝트이고 Microsoft·Xbox와 관계없다.

## 하는 일

- 앱을 켜면 데스크톱 크롬으로 설정한 뒤 클라우드 게임 페이지를 바로 연다. 그래서 "이 버전은 더 이상 지원되지 않습니다" 화면이 안 뜬다.
- 블루투스 마우스 커서를 켠다(2021년 이후 삼성 기기는 기본이 꺼짐).
- 게임 모드 설정을 켜서 입력 지연을 줄인다.
- 설치하면 앱 목록에 CloudPlay로 보이고 홈 화면에 추가할 수 있다.

## 설치

1. 프리스타일 개발자 모드를 켜고 Host PC IP에 설치할 PC의 IP를 넣은 뒤 재부팅한다.
2. PC에서 TizenBrew Installer를 실행하고 프리스타일 IP로 연결한다.
3. **Install from GitHub**에 `gloryonweb-maker/freestyle-cloudplay`를 넣는다(최신 릴리스의 CloudPlay.wgt를 설치한다).

## 구조

- `app/` : 전용 앱 (config.xml, index.html, icon.png)
- `.github/workflows/build-app.yml` : main에 app/ 변경이 올라가면 앱을 빌드·서명해서 릴리스(v1.0.<빌드번호>)에 올린다.
- `package.json`, `userScript.js` : 처음에 만든 TizenBrew 모듈 버전(지금은 전용 앱으로 대체).
