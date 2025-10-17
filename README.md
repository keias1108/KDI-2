# River Flow Simulation (Optimized)

2D 유체 시뮬레이션 - 성능 최적화 및 모듈화 버전

## 주요 개선 사항

### 성능 최적화
1. **메모리 할당 제거**: 모든 임시 배열을 사전 할당하여 per-frame allocation 제거
2. **핫루프 최적화**: 함수 호출 및 분기 최소화, 인라인 계산
3. **동적 파라미터 조절**:
   - Jacobi iteration: 6~20 (프레임 타임 기반 자동 조절)
   - CFL substeps: 1~4 (vmax*dt/0.9 기반 자동 조절)
4. **캐시 친화적**: 행 우선(row-major) 메모리 접근 패턴
5. **속도 캡핑**: |u|*dt, |v|*dt ≤ 0.9 (수치 안정성)

### 코드 구조화
- **simulation.js**: 물리 엔진 (pressure projection, advection, cohesion)
- **render.js**: 캔버스 렌더링 및 HUD
- **ui.js**: UI 컨트롤 및 이벤트 핸들링
- **index.html**: ES 모듈 import 및 메인 루프

### 수치 안정성
- **Conservative advection**: 업윈드 스킴으로 질량 보존
- **Conservative cohesion**: 쌍방 교환(paired exchange)으로 총량 보존
- **경계 조건**: 좌우 wrap, 상하 No-Flux (수직 face 속도 = 0)
- **NaN/음수 가드**: 모든 단계에서 클램핑

### 확장된 디버그 HUD
- FPS (초당 프레임 수)
- Frame time (ms) - 평균 및 현재
- Jacobi iterations (자동 조절)
- CFL substeps (자동 조절)
- vmax (최대 속도)
- CFL 값 (vmax * dt)
- Mass (총 질량)
- Drift (질량 드리프트 %, 60초 윈도우)

## 실행 방법

### 1. 로컬 웹 서버 실행

ES 모듈을 사용하므로 로컬 파일 시스템에서 직접 열 수 없습니다. 웹 서버가 필요합니다.

**Python 3:**
```bash
python -m http.server 8000
```

**Node.js (http-server):**
```bash
npx http-server -p 8000
```

**VS Code Live Server:**
- VS Code에서 index.html 우클릭 → "Open with Live Server"

### 2. 브라우저에서 열기

```
http://localhost:8000/index.html
```

**권장 브라우저**: Chrome, Edge, Firefox (최신 버전)

## 성능 목표 (AC)

- **FPS**: 평균 55-60 FPS (1920×1080, CELL=4 기준)
- **프레임 타임**: ≤ 18ms/frame (평균)
- **질량 보존**: 60초 동안 |Δmass| / mass0 ≤ 0.2%
- **안정성**: NaN/Infinity 없음, 콘솔 경고 없음

## UI 컨트롤

### 슬라이더

| 파라미터 | 범위 | 기본값 | 설명 |
|---------|------|--------|------|
| River Height | 0.08 ~ 0.6 | 0.24 | 강 영역 높이 비율 |
| Slope (acc) | 0 ~ 0.4 | 0.12 | 중력 가속도 (좌→우) |
| K (cohesion) | 0 ~ 0.25 | 0.08 | 응집력 계수 |
| D (viscosity) | 0 ~ 0.6 | 0.18 | 점성 계수 |
| I (inertia) | 0 ~ 1 | 0.65 | 관성 블렌드 계수 |
| Seed Level | 0 ~ 2 | 0.90 | 초기 유체 밀도 |
| Brush Size | 4 ~ 60 | 22 | 브러시 크기 (픽셀) |

### 버튼

- **Fill River**: 강 영역에 유체 채우기 (초기 시드)
- **Clear**: 유체만 제거 (장애물 유지)
- **Reset**: 모든 것 초기화 (유체 + 장애물)

### 브러시 모드

- **🧱 Rock**: 장애물 그리기 (클릭/드래그)
- **🧽 Erase**: 장애물 지우기
- **💧 Water**: 유체 추가
- **🚫 None**: 브러시 비활성화 (기본)

## 성능 옵션

### 1. OffscreenCanvas (웹 워커 렌더링)

**활성화 방법**: `index.html` 수정

```javascript
// Line 256
const USE_OFFSCREEN_CANVAS = true; // false → true
```

**효과**:
- 렌더링을 별도 스레드로 분리
- 시뮬레이션 성능 개선 (렌더링 블로킹 제거)
- 지원 브라우저: Chrome, Edge (최신)

**주의**:
- Safari, Firefox는 지원 제한적
- 실패 시 자동으로 메인 스레드로 폴백

### 2. Cell Size 조절

더 높은 성능이 필요하면 셀 크기를 늘립니다.

**수정**: `simulation.js` Line 18

```javascript
this.CELL = 6; // 4 → 6 (낮은 해상도, 더 빠름)
this.CELL = 3; // 4 → 3 (높은 해상도, 더 느림)
```

**트레이드오프**:
- 큰 CELL: 빠름, 거친 시각화
- 작은 CELL: 느림, 부드러운 시각화

### 3. Jacobi Iterations Cap

자동 조절 범위를 변경할 수 있습니다.

**수정**: `simulation.js` Line 52-53

```javascript
this.jacobiIters = 8;  // 초기값 (12 → 8)
```

**수정**: `simulation.js` Line 593-594 (autoTuneParameters 함수 내)

```javascript
if (this.jacobiIters > 4) { // 최소값 (6 → 4)
if (this.jacobiIters < 16) { // 최대값 (20 → 16)
```

**효과**:
- 낮은 iters: 빠름, 낮은 정확도 (압력이 덜 수렴)
- 높은 iters: 느림, 높은 정확도 (압력이 잘 수렴)

### 4. CFL Substeps Cap

**수정**: `simulation.js` Line 54

```javascript
this.maxSubsteps = 2; // 4 → 2 (더 빠름, 낮은 안정성)
```

**효과**:
- 낮은 substeps: 빠름, CFL 조건 위반 가능 (불안정)
- 높은 substeps: 느림, CFL 조건 준수 (안정)

### 5. 개발 모드 비활성화

**수정**: `simulation.js` Line 63

```javascript
this.DEV_MODE = false; // true → false
```

**효과**:
- No-Flux 검증 비활성화 (미미한 성능 개선)
- 콘솔 경고 제거

## 튜닝 가이드

### 시나리오별 최적 설정

#### 1. 최고 성능 (낮은 품질)
```javascript
// simulation.js
this.CELL = 6;
this.jacobiIters = 6;
this.maxSubsteps = 2;
this.DEV_MODE = false;

// index.html
const USE_OFFSCREEN_CANVAS = true;
```

**예상**: 80+ FPS (1920×1080)

#### 2. 균형 (기본 설정)
```javascript
// simulation.js
this.CELL = 4;
this.jacobiIters = 12;
this.maxSubsteps = 4;
this.DEV_MODE = true;

// index.html
const USE_OFFSCREEN_CANVAS = false;
```

**예상**: 55-60 FPS (1920×1080)

#### 3. 최고 품질 (낮은 성능)
```javascript
// simulation.js
this.CELL = 3;
this.jacobiIters = 20; // 초기값
// autoTuneParameters 최소/최대: 12 ~ 30

// index.html
const USE_OFFSCREEN_CANVAS = true;
```

**예상**: 30-40 FPS (1920×1080)

### 물리 파라미터 튜닝

#### Slope (경사/가속도)
- **낮음 (0.05)**: 느린 흐름, 잔잔한 강
- **중간 (0.12)**: 기본, 자연스러운 흐름
- **높음 (0.3)**: 빠른 흐름, 급류

#### K (응집력)
- **0**: 응집 없음 (순수 유체)
- **0.08**: 기본, 약간의 응집
- **0.2**: 강한 응집 (점성 유체처럼)

#### D (점성)
- **0**: 점성 없음 (이상 유체)
- **0.18**: 기본, 자연스러운 점성
- **0.5**: 높은 점성 (꿀처럼)

#### I (관성)
- **0**: 관성 없음 (즉각 반응)
- **0.65**: 기본, 자연스러운 관성
- **0.95**: 높은 관성 (부드러운 움직임)

## 검증 및 테스트

### 1. 질량 보존 체크

HUD에서 "Drift %" 값을 확인하세요:
- ✅ **녹색**: 0.2% 이하 (정상)
- ⚠️ **빨간색**: 0.2% 초과 (경고)

**60초 동안 관찰**: Drift가 빨간색이 되면 파라미터를 조정하세요.

### 2. No-Flux 경계 조건

개발 모드(DEV_MODE=true)에서 콘솔 확인:

```
No-Flux violation: top=0.000000, bot=0.000000 ✅
```

경고가 나오면 버그입니다. (정상적으로는 0이어야 함)

### 3. 좌우 Wrap 테스트

1. Rock 브러시로 오른쪽 끝에 벽 그리기
2. 유체가 왼쪽으로 래핑되는지 확인
3. 끊김 없이 연속적이어야 함 ✅

### 4. 장애물 우회 테스트

1. Rock 브러시로 U자 협곡 만들기
2. 유체가 막히지 않고 압력으로 우회하는지 확인
3. Jam 발생 시 Jacobi iters가 자동으로 증가하는지 HUD에서 확인

### 5. 프레임 독립성 테스트

1. Slope를 0.05 → 0.3으로 변경
2. 유체가 즉시 가속되는지 확인 (프레임 드롭 시에도 일관된 속도)

## 알려진 제한 사항

1. **고해상도 (4K)**: CELL=4 기준 40-50 FPS (CELL=6 권장)
2. **모바일 브라우저**: 터치 지원하지만 성능 제한적
3. **Safari**: OffscreenCanvas 미지원 (자동 폴백)
4. **Firefox**: OffscreenCanvas 부분 지원 (일부 버전)

## 트러블슈팅

### Q: FPS가 30 이하로 떨어집니다.

**A**: 다음을 시도하세요:
1. CELL을 6으로 증가 (`simulation.js` Line 18)
2. OffscreenCanvas 활성화 (`index.html` Line 256)
3. 브라우저 하드웨어 가속 확인 (chrome://gpu)

### Q: 질량이 계속 증가/감소합니다.

**A**:
1. Inertia (I) 값을 0.8 이하로 낮추세요
2. CFL substeps가 충분한지 확인 (HUD에서 substeps 값)
3. 개발 모드 켜고 콘솔 경고 확인

### Q: 장애물 주변에서 유체가 멈춥니다.

**A**:
1. Jacobi iters가 자동으로 증가하는지 확인 (HUD)
2. Slope를 높여서 압력 증가 (0.2 이상)
3. Viscosity (D)를 낮춰서 흐름 개선 (0.1 이하)

### Q: ES 모듈 오류가 발생합니다.

**A**:
1. 로컬 웹 서버로 실행하세요 (file:// 프로토콜은 모듈 로드 불가)
2. CORS 오류 시 `--disable-web-security` 플래그 사용 (개발 전용)

## 라이선스

MIT License - 자유롭게 사용하세요.

## 작성자

River Flow Simulation - Optimized Version (2025)

---

**Performance Target**: 55-60 FPS @ 1920×1080, CELL=4
**Quality Target**: Mass conservation ≤ 0.2% drift (60s)
**Stability Target**: Zero NaN/Infinity, Zero console warnings
