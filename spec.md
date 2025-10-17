작업 목표: 기존 2D 유동 시뮬레이터(HTML 단일 파일)를 성능 최적화하고, 구조를 깨지 않으면서 프레임 안정성을 개선하라.

현재 구조(요약):

- 그리드: COLS×ROWS, CELL px.
- 상태: rho(Float32), obs(Uint8), u,v(Float32), 임시 버퍼 uN,vN,tmp,p,div.
- 경계: 좌우 wrap, 위/아래는 No-Flux(수직 face 속도=0).
- 단계: (1) slope 가속도 + decay + CFL 서브스텝 → (2) pressure projection(Jacobi) → (3) viscosity blend → (4) conservative advection → (5) conservative cohesion.
- UI: Slope, K, D, I, RiverHeight, SeedLevel, BrushSize + Rock/Erase/Water/None.

요구 작업:

1. 성능 최적화

   - (A) per-frame 할당 제거: 모든 임시 배열/weights를 미리 할당 및 재사용.
   - (B) 내부 루프에서 분기/함수 호출 최소화(핫루프 inlining).
   - (C) Jacobi 반복 수를 자동 조절: 프레임 타임 목표 ms(예: 16.7ms) 대비 동적으로 iters 상/하한(6..20) 조정.
   - (D) CFL 서브스텝 수도 동적으로 조절(최대 4). vmax\*dt/0.9를 기반으로 ceil하되, 프레임 타임 초과시 1씩 줄여라.
   - (E) 옵션: OffscreenCanvas + transferControlToOffscreen 웹워커 렌더링 분리(가능하면 플래그로).
   - (F) 반복문 순서/메모리 접근을 cache-friendly(행 우선)로 유지.

2. 수치 안정성

   - (A) dt 도입 유지. slope는 가속도(accel)\*dt로 적분.
   - (B) 속도 캡: |u|*dt, |v|*dt ≤ 0.9.
   - (C) conservative advection에서 NaN/음수 가드(0으로 clip) 유지. 둑 face 속도=0 불변.
   - (D) cohesion은 쌍방 교환(paired exchange)로 총량 보존.

3. 품질/사용성
   - (A) 기존 UI/슬라이더/단축키/붓 동작/캔버스 레이아웃 **그대로** 유지(파괴적 변경 금지).
   - (B) Debug HUD 유지 + 항목 추가: FPS, 프레임 타임(ms), Jacobi iters, substeps, vmax, CFL.
   - (C) 코드 분리: simulation.js / ui.js / render.js 3파일로 리팩터. index.html에서 ES 모듈로 import.

성능 목표(AC):

- 데스크톱 크롬, 1920×1080, CELL=4 기준
  - 평균 55–60 FPS 이상(평균 프레임 타임 ≤ 18ms).
  - Jacobi iters 자동 조절로 안정성 유지(협곡·코너에서도 jam 없음).
- 질량 보존: 60초 동안 |Δmass| / mass0 ≤ 0.2%.

정확성/테스트(AC):

- 둑 No-Flux: 상/하 경계에서 총량 손실 0(단위 테스트: 수직 face 속도=0 확인).
- 설치물 주위 jam 없음(압력으로 접선 우회).
- Slope 변경 시 흐름이 연속적으로 가속(프레임 독립).
- 좌우 래핑이 끊김 없이 동작.

인계/출력물:

- index.html, simulation.js, ui.js, render.js
- 코드 상단에 “변경 요약(주석 10줄)” 포함.
- README.md: 실행 방법, 성능 옵션(OffscreenCanvas 플래그), 튜닝 방법(K/D/I/Slope/CELL/iters cap) 명시.
