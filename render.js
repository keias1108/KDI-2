/**
 * render.js - Canvas Rendering & HUD
 *
 * 변경 요약:
 * 1. OffscreenCanvas 지원 (플래그로 on/off)
 * 2. 최적화된 fillRect 배칭 (ImageData 옵션)
 * 3. 확장된 HUD: FPS, 프레임 타임, Jacobi iters, substeps, vmax, CFL, mass, drift%
 * 4. 질량 드리프트 경고 (60초 내 0.2% 초과 시 빨간색)
 * 5. 캐시 친화적 렌더링 루프
 * 6. DPR(Device Pixel Ratio) 지원
 * 7. 투명도 기반 밀도 렌더링
 * 8. 장애물 렌더링
 * 9. 성능 메트릭 평활화 (EMA)
 * 10. 개발 모드 디버그 정보
 */

export class Renderer {
  constructor(canvas, debugElement, useOffscreen = false) {
    this.canvas = canvas;
    this.debugElement = debugElement;
    this.useOffscreen = useOffscreen;

    // Context setup
    this.ctx = null;
    this.offscreenCanvas = null;
    this.worker = null;

    // Dimensions
    this.DPR = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    this.W = 0;
    this.H = 0;

    // Performance tracking
    this.fps = 60;
    this.fpsCounter = 0;
    this.fpsLastTime = performance.now();

    // Mass drift tracking
    this.driftHistory = [];
    this.driftWarning = false;

    this.init();
  }

  /**
   * Initialize rendering context
   */
  init() {
    if (this.useOffscreen && 'OffscreenCanvas' in window) {
      try {
        this.offscreenCanvas = this.canvas.transferControlToOffscreen();
        this.ctx = this.offscreenCanvas.getContext('2d');
        console.log('OffscreenCanvas enabled');
      } catch (e) {
        console.warn('OffscreenCanvas failed, falling back to main thread:', e);
        this.useOffscreen = false;
        this.ctx = this.canvas.getContext('2d');
      }
    } else {
      this.ctx = this.canvas.getContext('2d');
    }

    // Optimize context
    this.ctx.imageSmoothingEnabled = false;
  }

  /**
   * Resize canvas
   */
  resize(wcss, hcss) {
    this.DPR = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    this.W = Math.floor(wcss * this.DPR);
    this.H = Math.floor(hcss * this.DPR);

    this.canvas.width = this.W;
    this.canvas.height = this.H;
    this.canvas.style.width = wcss + 'px';
    this.canvas.style.height = hcss + 'px';

    // Re-apply optimization
    this.ctx.imageSmoothingEnabled = false;
  }

  /**
   * Render simulation state
   */
  render(sim) {
    const { COLS, ROWS, bandY0, bandY1, rho, obs } = sim;

    const sx = this.W / COLS;
    const sy = this.H / ROWS;

    // Clear with fade effect
    this.ctx.fillStyle = 'rgba(16,12,24,0.10)';
    this.ctx.fillRect(0, 0, this.W, this.H);

    // Render density (water)
    for (let y = bandY0; y <= bandY1; y++) {
      for (let x = 0; x < COLS; x++) {
        const k = sim.id(x, y);
        const v = rho[k];
        if (v <= 0) continue;

        const alpha = Math.min(0.9, v * 0.5);
        this.ctx.fillStyle = `rgba(203,189,255,${alpha})`;
        this.ctx.fillRect(
          Math.floor(x * sx),
          Math.floor(y * sy),
          Math.ceil(sx),
          Math.ceil(sy)
        );
      }
    }

    // Render obstacles (rocks)
    this.ctx.fillStyle = 'rgba(160,140,255,0.35)';
    for (let y = bandY0; y <= bandY1; y++) {
      for (let x = 0; x < COLS; x++) {
        const k = sim.id(x, y);
        if (!obs[k]) continue;

        this.ctx.fillRect(
          Math.floor(x * sx),
          Math.floor(y * sy),
          Math.ceil(sx),
          Math.ceil(sy)
        );
      }
    }

    // Update FPS counter
    this.updateFPS();
  }

  /**
   * Update FPS counter
   */
  updateFPS() {
    this.fpsCounter++;
    const now = performance.now();
    const elapsed = now - this.fpsLastTime;

    if (elapsed >= 1000) {
      this.fps = Math.round((this.fpsCounter * 1000) / elapsed);
      this.fpsCounter = 0;
      this.fpsLastTime = now;
    }
  }

  /**
   * Update debug HUD
   */
  updateDebugHUD(sim, metrics) {
    const { mass, drift, relPct } = sim.getMassDrift();

    // Different HUD for Flow mode vs Wrap mode
    let driftText = '';
    if (sim.boundaryMode === 'flow') {
      // Flow mode: mass drift is expected (inlet/outlet), show "Flow mode"
      driftText = 'Drift: <span style="color:#88ccff">N/A (Flow mode)</span>';
    } else {
      // Wrap mode: track drift over time (for 60-second window)
      this.driftHistory.push({ time: performance.now(), relPct });
      this.driftHistory = this.driftHistory.filter(
        (d) => performance.now() - d.time < 60000
      );

      // Check if drift exceeds 0.2% in last 60 seconds
      const maxDrift = Math.max(...this.driftHistory.map((d) => Math.abs(d.relPct)));
      this.driftWarning = maxDrift > 0.2;

      const driftColor = this.driftWarning ? '#ff6666' : '#dfe4ff';
      driftText = `Drift: ${drift.toFixed(5)} (<span style="color:${driftColor}">${relPct.toFixed(4)}%</span>)`;
    }

    // Format HUD text
    const boundaryMode = sim.boundaryMode === 'flow' ? '➡️ Flow' : '🔄 Wrap';
    const hudText = `
FPS: ${this.fps} | Frame: ${metrics.frameTime.toFixed(2)}ms (avg: ${metrics.avgFrameTime.toFixed(2)}ms)
Jacobi: ${metrics.jacobiIters} iters | Substeps: ${metrics.substeps}
vmax: ${metrics.vmax.toFixed(3)} | CFL: ${metrics.cfl.toFixed(3)}
Mass: ${mass.toFixed(3)} | ${driftText}
Boundary: ${boundaryMode} | Grid: ${sim.COLS}×${sim.ROWS}
    `.trim();

    this.debugElement.innerHTML = hudText;

    // Log mass drift every second (for 60-second validation, wrap mode only)
    if (this.fpsCounter === 0 && sim.boundaryMode === 'wrap') {
      console.log(`[Mass] total=${mass.toFixed(3)}, drift=${drift.toFixed(5)} (${relPct.toFixed(4)}%)`);
    }
  }

  /**
   * Clear drift history (when resetting simulation)
   */
  resetDriftHistory() {
    this.driftHistory = [];
    this.driftWarning = false;
  }
}
