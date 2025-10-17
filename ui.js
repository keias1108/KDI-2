/**
 * ui.js - UI Controls & Event Handling
 *
 * 변경 요약:
 * 1. 모든 UI 슬라이더 및 버튼 바인딩
 * 2. 브러시 모드 관리 (rock, erase, water, none)
 * 3. 캔버스 이벤트 (pointerdown, pointermove, pointerup)
 * 4. 리사이즈 핸들링
 * 5. 보간된 브러시 페인팅 (부드러운 드래그)
 * 6. River band 업데이트 시각화 (topLine, botLine)
 * 7. 슬라이더 값 표시 바인딩
 * 8. 물리 파라미터 동기화
 * 9. 키보드 단축키 지원 (선택 사항)
 * 10. 터치/마우스 통합 (PointerEvent)
 */

export class UIController {
  constructor(sim, renderer) {
    this.sim = sim;
    this.renderer = renderer;

    // UI elements
    this.elements = {
      wrap: document.getElementById('viewWrap'),
      canvas: document.getElementById('cv'),
      topLine: document.getElementById('topLine'),
      botLine: document.getElementById('botLine'),
      dbg: document.getElementById('dbg'),

      // Sliders
      riverH: document.getElementById('riverH'),
      slope: document.getElementById('slope'),
      k: document.getElementById('k'),
      d: document.getElementById('d'),
      i: document.getElementById('i'),
      seedAmt: document.getElementById('seedAmt'),
      brush: document.getElementById('brush'),
      flowRate: document.getElementById('flowRate'),

      // Value displays
      vriverH: document.getElementById('vriverH'),
      vslope: document.getElementById('vslope'),
      vk: document.getElementById('vk'),
      vd: document.getElementById('vd'),
      vi: document.getElementById('vi'),
      vseed: document.getElementById('vseed'),
      vbrush: document.getElementById('vbrush'),
      vflowRate: document.getElementById('vflowRate'),

      // Flow rate row (for visibility toggle)
      flowRateRow: document.getElementById('flowRateRow'),

      // Buttons
      btnSeed: document.getElementById('btnSeed'),
      btnClear: document.getElementById('btnClear'),
      btnReset: document.getElementById('btnReset'),

      // Brush modes
      mRock: document.getElementById('mRock'),
      mErase: document.getElementById('mErase'),
      mWater: document.getElementById('mWater'),
      mNone: document.getElementById('mNone'),

      // Boundary modes
      mWrap: document.getElementById('mWrap'),
      mFlow: document.getElementById('mFlow'),
    };

    // Brush state
    this.brushMode = 'none';
    this.isDown = false;
    this.lastCell = null;

    this.init();
  }

  /**
   * Initialize UI bindings
   */
  init() {
    // Bind sliders to value displays
    this.bindSlider(this.elements.riverH, this.elements.vriverH, 2);
    this.bindSlider(this.elements.slope, this.elements.vslope, 2);
    this.bindSlider(this.elements.k, this.elements.vk, 2);
    this.bindSlider(this.elements.d, this.elements.vd, 2);
    this.bindSlider(this.elements.i, this.elements.vi, 2);
    this.bindSlider(this.elements.seedAmt, this.elements.vseed, 2);
    this.bindSlider(this.elements.brush, this.elements.vbrush, 0);
    this.bindSlider(this.elements.flowRate, this.elements.vflowRate, 2);

    // Bind slider events to simulation parameters
    this.elements.slope.addEventListener('input', () => {
      this.sim.slopeAccel = parseFloat(this.elements.slope.value);
    });
    this.elements.k.addEventListener('input', () => {
      this.sim.K = parseFloat(this.elements.k.value);
    });
    this.elements.d.addEventListener('input', () => {
      this.sim.D = parseFloat(this.elements.d.value);
    });
    this.elements.i.addEventListener('input', () => {
      this.sim.I = parseFloat(this.elements.i.value);
    });
    this.elements.riverH.addEventListener('input', () => {
      this.updateBandLines();
    });
    this.elements.flowRate.addEventListener('input', () => {
      this.sim.flowRate = parseFloat(this.elements.flowRate.value);
    });

    // Bind buttons
    this.elements.btnSeed.addEventListener('click', () => this.seedRiver());
    this.elements.btnClear.addEventListener('click', () => this.clearFluid());
    this.elements.btnReset.addEventListener('click', () => this.reset());

    // Bind brush modes
    this.elements.mRock.addEventListener('click', () => this.setMode('rock'));
    this.elements.mErase.addEventListener('click', () => this.setMode('erase'));
    this.elements.mWater.addEventListener('click', () => this.setMode('water'));
    this.elements.mNone.addEventListener('click', () => this.setMode('none'));

    // Bind boundary modes
    this.elements.mWrap.addEventListener('click', () => this.setBoundaryMode('wrap'));
    this.elements.mFlow.addEventListener('click', () => this.setBoundaryMode('flow'));

    // Bind canvas events (PointerEvent for touch/mouse)
    this.elements.canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.elements.canvas.addEventListener('pointerup', () => this.onPointerUp());
    this.elements.canvas.addEventListener('pointerleave', () => this.onPointerLeave());
    this.elements.canvas.addEventListener('pointermove', (e) => this.onPointerMove(e));

    // Bind resize
    window.addEventListener('resize', () => this.resize());
  }

  /**
   * Bind slider to value display
   */
  bindSlider(slider, display, digits = 2) {
    const update = () => {
      display.textContent = Number(slider.value).toFixed(digits);
    };
    slider.addEventListener('input', update);
    update();
  }

  /**
   * Resize handler
   */
  resize() {
    const r = this.elements.wrap.getBoundingClientRect();
    const wcss = Math.max(100, Math.floor(r.width));
    const hcss = Math.max(100, Math.floor(r.height));

    // Resize renderer
    this.renderer.resize(wcss, hcss);

    // Resize simulation
    const CELL = this.sim.CELL;
    const cols = Math.max(16, Math.floor(wcss / CELL));
    const rows = Math.max(16, Math.floor(hcss / CELL));
    this.sim.resize(cols, rows);

    // Update band
    this.updateBandLines();

    // Re-seed
    this.seedRiver();
  }

  /**
   * Update river band lines
   */
  updateBandLines() {
    const ratio = parseFloat(this.elements.riverH.value);
    this.sim.updateBand(ratio);

    const CELL = this.sim.CELL;
    this.elements.topLine.style.top = Math.round(this.sim.bandY0 * CELL) + 'px';
    this.elements.botLine.style.top = Math.round((this.sim.bandY1 + 1) * CELL) + 'px';
  }

  /**
   * Seed river with fluid
   */
  seedRiver() {
    const seedLevel = parseFloat(this.elements.seedAmt.value);
    this.sim.seedRiver(seedLevel);
    this.renderer.resetDriftHistory();
  }

  /**
   * Clear fluid only
   */
  clearFluid() {
    this.sim.clearFluid();
    this.sim.mass0 = null;
    this.renderer.resetDriftHistory();
  }

  /**
   * Reset everything (fluid + obstacles)
   */
  reset() {
    this.sim.clearFluid();
    this.sim.clearObstacles();
    this.seedRiver();
  }

  /**
   * Set brush mode
   */
  setMode(mode) {
    this.brushMode = mode;

    // Update active class
    [
      this.elements.mRock,
      this.elements.mErase,
      this.elements.mWater,
      this.elements.mNone,
    ].forEach((el) => el.classList.remove('active'));

    const modeMap = {
      rock: this.elements.mRock,
      erase: this.elements.mErase,
      water: this.elements.mWater,
      none: this.elements.mNone,
    };
    modeMap[mode].classList.add('active');
  }

  /**
   * Set boundary mode (wrap or flow)
   */
  setBoundaryMode(mode) {
    this.sim.boundaryMode = mode;

    // Update active class
    [this.elements.mWrap, this.elements.mFlow].forEach((el) =>
      el.classList.remove('active')
    );

    const modeMap = {
      wrap: this.elements.mWrap,
      flow: this.elements.mFlow,
    };
    modeMap[mode].classList.add('active');

    // Show/hide flow rate slider
    if (mode === 'flow') {
      this.elements.flowRateRow.style.display = 'flex';
    } else {
      this.elements.flowRateRow.style.display = 'none';
    }

    // Clear fluid when switching modes
    this.clearFluid();
  }

  /**
   * Pointer down
   */
  onPointerDown(e) {
    this.isDown = true;
    this.actAt(e, false);
  }

  /**
   * Pointer up
   */
  onPointerUp() {
    this.isDown = false;
    this.lastCell = null;
  }

  /**
   * Pointer leave
   */
  onPointerLeave() {
    this.isDown = false;
    this.lastCell = null;
  }

  /**
   * Pointer move
   */
  onPointerMove(e) {
    if (this.isDown) {
      this.actAt(e, true);
    }
  }

  /**
   * Paint at pointer location (with interpolation)
   */
  actAt(e, interp) {
    if (this.brushMode === 'none') return;

    const r = this.elements.canvas.getBoundingClientRect();
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;

    const cx = Math.floor(mx / (r.width / this.sim.COLS));
    const cy = Math.floor(my / (r.height / this.sim.ROWS));

    if (cx < 0 || cx >= this.sim.COLS || cy < 0 || cy >= this.sim.ROWS) return;

    const radius = Math.max(1, Math.floor(parseInt(this.elements.brush.value, 10) / this.sim.CELL));

    const paint = (x, y) => {
      this.sim.paint(x, y, radius, this.brushMode);
    };

    if (!interp || !this.lastCell) {
      paint(cx, cy);
    } else {
      // Interpolate between last and current cell
      const dx = cx - this.lastCell.x;
      const dy = cy - this.lastCell.y;
      const steps = Math.max(Math.abs(dx), Math.abs(dy));

      for (let s = 0; s <= steps; s++) {
        const x = Math.round(this.lastCell.x + (dx * s) / Math.max(1, steps));
        const y = Math.round(this.lastCell.y + (dy * s) / Math.max(1, steps));
        paint(x, y);
      }
    }

    this.lastCell = { x: cx, y: cy };
  }

  /**
   * Get current UI parameters (for external access)
   */
  getParameters() {
    return {
      riverH: parseFloat(this.elements.riverH.value),
      slope: parseFloat(this.elements.slope.value),
      K: parseFloat(this.elements.k.value),
      D: parseFloat(this.elements.d.value),
      I: parseFloat(this.elements.i.value),
      seedLevel: parseFloat(this.elements.seedAmt.value),
      brushSize: parseInt(this.elements.brush.value, 10),
      brushMode: this.brushMode,
    };
  }
}
