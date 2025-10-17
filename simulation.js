/**
 * simulation.js - River Flow Simulation Engine
 *
 * 변경 요약:
 * 1. 모든 임시 배열 사전 할당 (per-frame allocation 제거)
 * 2. Jacobi iteration 동적 조절 (6~20, 프레임 타임 기반)
 * 3. CFL substeps 동적 조절 (최대 4, vmax*dt/0.9 기반)
 * 4. 핫루프 인라이닝 (face 속도 계산, upwind 선택)
 * 5. 속도 캡 적용 (|u|*dt, |v|*dt ≤ 0.9)
 * 6. Conservative advection + cohesion (질량 보존)
 * 7. 캐시 친화적 메모리 접근 (행 우선 순서)
 * 8. NaN/음수 가드 및 클램핑
 * 9. 개발 모드 검증 (No-Flux, 좌우 wrap)
 * 10. 성능 메트릭 추적 (FPS, 프레임 타임, iters, substeps)
 */

export class Simulation {
  constructor() {
    // Grid dimensions
    this.COLS = 0;
    this.ROWS = 0;
    this.CELL = 4;

    // River band boundaries
    this.bandY0 = 0;
    this.bandY1 = 0;

    // State arrays (Float32Array for performance)
    this.rho = null;    // density
    this.u = null;      // x-velocity
    this.v = null;      // y-velocity
    this.obs = null;    // obstacles (Uint8Array)

    // Pre-allocated temporary buffers (NO per-frame allocation!)
    this.tmp = null;
    this.uN = null;
    this.vN = null;
    this.p = null;
    this.div = null;
    this.pTmp = null;   // for Jacobi double buffering

    // Performance parameters (auto-tuned)
    this.jacobiIters = 12;
    this.maxSubsteps = 4;
    this.targetFrameTime = 16.7; // ms (60 FPS)

    // Physics parameters (from UI)
    this.slopeAccel = 0.12;
    this.K = 0.08;
    this.D = 0.18;
    this.I = 0.65;

    // Boundary condition mode
    this.boundaryMode = 'wrap'; // 'wrap' or 'flow'
    this.flowRate = 1.0; // inlet flow rate (for 'flow' mode)

    // Performance metrics
    this.lastFrameTime = 0;
    this.avgFrameTime = 16.7;
    this.mass0 = null;

    // Constants
    this.LAMBDA = 0.0202; // velocity decay rate
    this.CFL_TARGET = 0.9;

    // Development mode checks
    this.DEV_MODE = true;
  }

  /**
   * Initialize or resize simulation grid
   */
  resize(cols, rows) {
    this.COLS = Math.max(16, cols);
    this.ROWS = Math.max(16, rows);

    const size = this.COLS * this.ROWS;

    // Allocate all arrays at once
    this.rho = new Float32Array(size);
    this.u = new Float32Array(size);
    this.v = new Float32Array(size);
    this.obs = new Uint8Array(size);

    // Pre-allocate ALL temporary buffers
    this.tmp = new Float32Array(size);
    this.uN = new Float32Array(size);
    this.vN = new Float32Array(size);
    this.p = new Float32Array(size);
    this.div = new Float32Array(size);
    this.pTmp = new Float32Array(size);

    this.mass0 = null;
  }

  /**
   * Update river band boundaries
   */
  updateBand(ratio) {
    const bandH = Math.max(3, Math.floor(this.ROWS * ratio));
    const mid = Math.floor(this.ROWS / 2);
    this.bandY0 = mid - Math.floor(bandH / 2);
    this.bandY1 = this.bandY0 + bandH - 1;
  }

  /**
   * Linear index from (x, y)
   */
  id(x, y) {
    return y * this.COLS + x;
  }

  /**
   * Check if y is within river band
   */
  inBand(y) {
    return y >= this.bandY0 && y <= this.bandY1;
  }

  /**
   * Clear all fluid
   */
  clearFluid() {
    this.rho.fill(0);
    this.u.fill(0);
    this.v.fill(0);
  }

  /**
   * Clear obstacles
   */
  clearObstacles() {
    this.obs.fill(0);
  }

  /**
   * Seed river with initial fluid
   */
  seedRiver(seedLevel) {
    this.clearFluid();
    const xMax = Math.floor(this.COLS * 0.6);
    for (let y = this.bandY0; y <= this.bandY1; y++) {
      for (let x = 0; x < xMax; x++) {
        this.rho[this.id(x, y)] = seedLevel * (0.7 + 0.6 * Math.random());
      }
    }
    this.mass0 = null;
  }

  /**
   * Brush painting (rock, erase, water)
   */
  paint(cx, cy, radius, mode) {
    for (let yy = cy - radius; yy <= cy + radius; yy++) {
      if (yy < 0 || yy >= this.ROWS || !this.inBand(yy)) continue;

      for (let xx = cx - radius; xx <= cx + radius; xx++) {
        const xxx = (xx + this.COLS) % this.COLS; // wrap x
        const dx = xx - cx;
        const dy = yy - cy;
        const d = dx * dx + dy * dy;
        if (d > radius * radius) continue;

        const k = this.id(xxx, yy);
        if (mode === 'rock') {
          this.obs[k] = 1;
          this.rho[k] = 0;
          this.u[k] = 0;
          this.v[k] = 0;
        } else if (mode === 'erase') {
          this.obs[k] = 0;
        } else if (mode === 'water') {
          if (!this.obs[k]) {
            this.rho[k] = Math.min(2, this.rho[k] + 0.6);
          }
        }
      }
    }
  }

  /**
   * Calculate maximum velocity magnitude (OPTIMIZED: inlined index)
   */
  maxSpeed() {
    const { COLS, bandY0, bandY1, obs, u, v } = this;
    let maxV = 0;

    for (let y = bandY0; y <= bandY1; y++) {
      const yBase = y * COLS;
      for (let x = 0; x < COLS; x++) {
        const k = yBase + x;
        if (obs[k]) continue;

        const uu = u[k];
        const vv = v[k];
        const absU = uu < 0 ? -uu : uu;
        const absV = vv < 0 ? -vv : vv;

        if (absU > maxV) maxV = absU;
        if (absV > maxV) maxV = absV;
      }
    }
    return maxV;
  }

  /**
   * Sum total mass (with NaN/negative guard)
   */
  sumMass() {
    let sum = 0;
    for (let i = 0; i < this.rho.length; i++) {
      const v = this.rho[i];
      if (!isFinite(v) || v < 0) {
        this.rho[i] = 0;
      }
      sum += this.rho[i];
    }
    return sum;
  }

  /**
   * Pressure Projection (Jacobi iteration)
   * Optimized: inlined neighbors, dynamic iteration count
   * Flow mode: treat left/right boundaries as walls
   */
  pressureProject(iters) {
    const { COLS, bandY0, bandY1, obs, u, v, p, div } = this;
    const isFlow = this.boundaryMode === 'flow';

    // 1) Compute divergence
    for (let y = bandY0; y <= bandY1; y++) {
      for (let x = 0; x < COLS; x++) {
        const k = y * COLS + x;
        if (obs[k]) {
          div[k] = 0;
          continue;
        }

        let xL, xR, uL, uR;

        // Handle left/right boundaries for Flow mode
        if (isFlow && x === 0) {
          // Left boundary: wall (no left neighbor)
          xL = 0;
          uL = 0;
        } else {
          xL = (x - 1 + COLS) % COLS;
          uL = obs[y * COLS + xL] ? 0 : u[y * COLS + xL];
        }

        if (isFlow && x === COLS - 1) {
          // Right boundary: wall (no right neighbor)
          xR = COLS - 1;
          uR = 0;
        } else {
          xR = (x + 1) % COLS;
          uR = obs[y * COLS + xR] ? 0 : u[y * COLS + xR];
        }

        const yU = Math.max(bandY0, y - 1);
        const yD = Math.min(bandY1, y + 1);

        const vU = obs[yU * COLS + x] ? 0 : v[yU * COLS + x];
        const vD = obs[yD * COLS + x] ? 0 : v[yD * COLS + x];

        div[k] = 0.5 * (uR - uL + (vD - vU));
      }
    }

    // 2) Jacobi iteration for pressure (with double buffering)
    p.fill(0);
    this.pTmp.fill(0);

    for (let it = 0; it < iters; it++) {
      // Read from p, write to pTmp (or vice versa)
      const src = (it % 2 === 0) ? p : this.pTmp;
      const dst = (it % 2 === 0) ? this.pTmp : p;

      for (let y = bandY0; y <= bandY1; y++) {
        for (let x = 0; x < COLS; x++) {
          const k = y * COLS + x;
          if (obs[k]) {
            dst[k] = 0;
            continue;
          }

          let xL, xR, kL, kR;
          let sum = 0;
          let cnt = 0;

          // Handle left/right boundaries for Flow mode
          if (isFlow && x === 0) {
            // Left boundary: wall (skip left neighbor)
            xL = 0;
            kL = k;
          } else {
            xL = (x - 1 + COLS) % COLS;
            kL = y * COLS + xL;
            if (!obs[kL]) { sum += src[kL]; cnt++; }
          }

          if (isFlow && x === COLS - 1) {
            // Right boundary: wall (skip right neighbor)
            xR = COLS - 1;
            kR = k;
          } else {
            xR = (x + 1) % COLS;
            kR = y * COLS + xR;
            if (!obs[kR]) { sum += src[kR]; cnt++; }
          }

          const yU = Math.max(bandY0, y - 1);
          const yD = Math.min(bandY1, y + 1);
          const kU = yU * COLS + x;
          const kD = yD * COLS + x;

          if (!obs[kU]) { sum += src[kU]; cnt++; }
          if (!obs[kD]) { sum += src[kD]; cnt++; }

          dst[k] = (sum - div[k]) / Math.max(1, cnt);
        }
      }
    }

    // Copy final result back to p if needed
    if (iters % 2 === 1) {
      for (let i = 0; i < p.length; i++) {
        p[i] = this.pTmp[i];
      }
    }

    // 3) Subtract pressure gradient from velocity
    for (let y = bandY0; y <= bandY1; y++) {
      for (let x = 0; x < COLS; x++) {
        const k = y * COLS + x;
        if (obs[k]) {
          u[k] = 0;
          v[k] = 0;
          continue;
        }

        let xL, xR, kL, kR;

        // Handle left/right boundaries for Flow mode
        if (isFlow && x === 0) {
          // Left boundary: wall (use center pressure)
          xL = 0;
          kL = k;
        } else {
          xL = (x - 1 + COLS) % COLS;
          kL = y * COLS + xL;
        }

        if (isFlow && x === COLS - 1) {
          // Right boundary: wall (use center pressure)
          xR = COLS - 1;
          kR = k;
        } else {
          xR = (x + 1) % COLS;
          kR = y * COLS + xR;
        }

        const yU = Math.max(bandY0, y - 1);
        const yD = Math.min(bandY1, y + 1);

        const kU = yU * COLS + x;
        const kD = yD * COLS + x;

        const pL = obs[kL] ? p[k] : p[kL];
        const pR = obs[kR] ? p[k] : p[kR];
        const pU = obs[kU] ? p[k] : p[kU];
        const pD = obs[kD] ? p[k] : p[kD];

        const dpdx = 0.5 * (pR - pL);
        const dpdy = 0.5 * (pD - pU);

        u[k] -= dpdx;
        v[k] -= dpdy;

        // No-Flux at top/bottom
        if (y === bandY0 || y === bandY1) {
          v[k] = 0;
        }
      }
    }
  }

  /**
   * Obstacle velocity reflection (bounce-back)
   * Apply velocity reflection for cells adjacent to obstacles
   */
  obstacleReflection(restitution = 0.5) {
    const { COLS, bandY0, bandY1, obs, u, v } = this;
    const isFlow = this.boundaryMode === 'flow';

    for (let y = bandY0; y <= bandY1; y++) {
      const yBase = y * COLS;
      for (let x = 0; x < COLS; x++) {
        const k = yBase + x;
        if (obs[k]) continue; // Skip obstacle cells themselves

        // Check neighbors for obstacles
        let hasObsLeft = false, hasObsRight = false;
        let hasObsUp = false, hasObsDown = false;

        // Left neighbor
        if (isFlow && x === 0) {
          hasObsLeft = false; // Flow inlet, not obstacle
        } else {
          const xL = (x - 1 + COLS) % COLS;
          hasObsLeft = obs[yBase + xL];
        }

        // Right neighbor
        if (isFlow && x === COLS - 1) {
          hasObsRight = false; // Flow outlet, not obstacle
        } else {
          const xR = (x + 1) % COLS;
          hasObsRight = obs[yBase + xR];
        }

        // Up neighbor
        if (y > bandY0) {
          hasObsUp = obs[(y - 1) * COLS + x];
        }

        // Down neighbor
        if (y < bandY1) {
          hasObsDown = obs[(y + 1) * COLS + x];
        }

        // Apply reflection
        if (hasObsLeft && u[k] < 0) {
          u[k] = -u[k] * restitution;
        }
        if (hasObsRight && u[k] > 0) {
          u[k] = -u[k] * restitution;
        }
        if (hasObsUp && v[k] < 0) {
          v[k] = -v[k] * restitution;
        }
        if (hasObsDown && v[k] > 0) {
          v[k] = -v[k] * restitution;
        }
      }
    }
  }

  /**
   * Viscosity blend (1-pass)
   * Flow mode: treat left/right boundaries as walls
   */
  viscosityBlend(alpha) {
    if (alpha <= 0) return;

    const { COLS, bandY0, bandY1, obs, u, v, uN, vN } = this;
    const isFlow = this.boundaryMode === 'flow';

    for (let y = bandY0; y <= bandY1; y++) {
      for (let x = 0; x < COLS; x++) {
        const k = y * COLS + x;
        if (obs[k]) {
          uN[k] = 0;
          vN[k] = 0;
          continue;
        }

        let xL, xR, uL, uR, vL, vR;

        // Handle left/right boundaries for Flow mode
        if (isFlow && x === 0) {
          // Left boundary: wall (use center value)
          xL = 0;
          uL = u[k];
          vL = v[k];
        } else {
          xL = (x - 1 + COLS) % COLS;
          uL = u[y * COLS + xL];
          vL = v[y * COLS + xL];
        }

        if (isFlow && x === COLS - 1) {
          // Right boundary: wall (use center value)
          xR = COLS - 1;
          uR = u[k];
          vR = v[k];
        } else {
          xR = (x + 1) % COLS;
          uR = u[y * COLS + xR];
          vR = v[y * COLS + xR];
        }

        const yU = Math.max(bandY0, y - 1);
        const yD = Math.min(bandY1, y + 1);

        const uAvg = 0.25 * (
          uL + uR +
          u[yU * COLS + x] + u[yD * COLS + x]
        );
        const vAvg = 0.25 * (
          vL + vR +
          v[yU * COLS + x] + v[yD * COLS + x]
        );

        uN[k] = u[k] + alpha * (uAvg - u[k]);
        vN[k] = v[k] + alpha * (vAvg - v[k]);
      }
    }

    // Swap arrays (pointer swap, no copy)
    const tmpU = this.u;
    const tmpV = this.v;
    this.u = this.uN;
    this.v = this.vN;
    this.uN = tmpU;
    this.vN = tmpV;
  }

  /**
   * Conservative advection (upwind scheme)
   * Optimized: inlined face velocities, upwind selection
   * Flow mode: treat left/right boundaries as walls
   */
  advectConservative(dt) {
    const { COLS, bandY0, bandY1, obs, rho, u, v, tmp } = this;
    const isFlow = this.boundaryMode === 'flow';

    tmp.fill(0);

    for (let y = bandY0; y <= bandY1; y++) {
      for (let x = 0; x < COLS; x++) {
        const k = y * COLS + x;
        if (obs[k]) {
          tmp[k] = 0;
          continue;
        }

        const rC = rho[k];

        // East face velocity
        let xR, kE, u_e;
        if (isFlow && x === COLS - 1) {
          // Flow mode: right boundary is wall (no wrap)
          u_e = 0;
          kE = k;
        } else {
          xR = (x + 1) % COLS;
          kE = y * COLS + xR;
          u_e = (obs[k] || obs[kE]) ? 0 : 0.5 * (u[k] + u[kE]);
        }

        // West face velocity
        let xL, kW, u_w;
        if (isFlow && x === 0) {
          // Flow mode: left boundary is wall (no wrap)
          u_w = 0;
          kW = k;
        } else {
          xL = (x - 1 + COLS) % COLS;
          kW = y * COLS + xL;
          u_w = (obs[kW] || obs[k]) ? 0 : 0.5 * (u[kW] + u[k]);
        }

        // North face velocity
        const yN = Math.min(bandY1, y + 1);
        const kN = yN * COLS + x;
        const v_n = (y === bandY1 || obs[k] || obs[kN]) ? 0 : 0.5 * (v[k] + v[kN]);

        // South face velocity
        const yS = Math.max(bandY0, y - 1);
        const kS = yS * COLS + x;
        const v_s = (y === bandY0 || obs[kS] || obs[k]) ? 0 : 0.5 * (v[kS] + v[k]);

        // Upwind fluxes (inlined)
        const FE = u_e * (u_e >= 0 ? rC : rho[kE]);
        const FW = u_w * (u_w >= 0 ? rho[kW] : rC);
        const FN = v_n * (v_n >= 0 ? rC : rho[kN]);
        const FS = v_s * (v_s >= 0 ? rho[kS] : rC);

        let val = rC - dt * (FE - FW + (FN - FS));

        // Guard against NaN/negative
        if (!isFinite(val) || val < 0) val = 0;

        tmp[k] = val;
      }
    }

    // Inertia blend
    const oneMinusI = 1 - this.I;
    for (let y = bandY0; y <= bandY1; y++) {
      for (let x = 0; x < COLS; x++) {
        const k = y * COLS + x;
        if (obs[k]) {
          rho[k] = 0;
        } else {
          rho[k] = rho[k] * oneMinusI + tmp[k] * this.I;
        }
      }
    }
  }

  /**
   * Cohesion (conservative paired exchange)
   */
  cohesionConservative(dt) {
    if (this.K <= 0) return;

    const { COLS, bandY0, bandY1, obs, rho, tmp } = this;

    tmp.fill(0);

    // X-pairs (left-right)
    for (let y = bandY0; y <= bandY1; y++) {
      for (let x = 0; x < COLS - 1; x++) {
        const k = y * COLS + x;
        const kR = y * COLS + (x + 1);
        if (obs[k] || obs[kR]) continue;

        const diff = rho[k] - rho[kR];
        const delta = 0.5 * this.K * dt * diff;
        tmp[k] -= delta;
        tmp[kR] += delta;
      }
    }

    // Y-pairs (top-bottom)
    for (let y = bandY0; y < bandY1; y++) {
      for (let x = 0; x < COLS; x++) {
        const k = y * COLS + x;
        const kD = (y + 1) * COLS + x;
        if (obs[k] || obs[kD]) continue;

        const diff = rho[k] - rho[kD];
        const delta = 0.5 * this.K * dt * diff;
        tmp[k] -= delta;
        tmp[kD] += delta;
      }
    }

    // Apply changes
    for (let y = bandY0; y <= bandY1; y++) {
      for (let x = 0; x < COLS; x++) {
        const k = y * COLS + x;
        let val = rho[k] + tmp[k];
        if (val < 0) val = 0;
        rho[k] = val;
      }
    }
  }

  /**
   * Main simulation step (with auto-tuned substeps & Jacobi iters)
   */
  step(dt) {
    const frameStart = performance.now();

    // CFL-based substeps
    const vmax = Math.max(1e-6, this.maxSpeed());
    let substeps = Math.max(1, Math.ceil((vmax * dt) / this.CFL_TARGET));
    substeps = Math.min(substeps, this.maxSubsteps);

    const dtSub = dt / substeps;
    const maxVelSub = this.CFL_TARGET / Math.max(1e-6, dtSub);
    const decayS = Math.exp(-this.LAMBDA * dtSub);

    const { COLS, bandY0, bandY1, obs, u, v } = this;

    for (let s = 0; s < substeps; s++) {
      // Apply slope + decay + velocity capping (INLINED for performance)
      for (let y = bandY0; y <= bandY1; y++) {
        const yBase = y * COLS;
        for (let x = 0; x < COLS; x++) {
          const k = yBase + x;
          if (obs[k]) {
            u[k] = 0;
            v[k] = 0;
            continue;
          }

          let uNew = u[k] * decayS + this.slopeAccel * dtSub;
          let vNew = v[k] * decayS;

          // Velocity capping (inlined)
          if (uNew > maxVelSub) uNew = maxVelSub;
          else if (uNew < -maxVelSub) uNew = -maxVelSub;
          if (vNew > maxVelSub) vNew = maxVelSub;
          else if (vNew < -maxVelSub) vNew = -maxVelSub;

          u[k] = uNew;
          v[k] = vNew;
        }
      }

      // No-Flux at banks (inlined index calculation)
      const y0Base = bandY0 * COLS;
      const y1Base = bandY1 * COLS;
      for (let x = 0; x < COLS; x++) {
        v[y0Base + x] = 0;
        v[y1Base + x] = 0;
      }

      this.pressureProject(this.jacobiIters);
      this.obstacleReflection(0.5); // Bounce-back with 50% restitution
      this.viscosityBlend(this.D * 0.5);
      this.advectConservative(dtSub);
      this.cohesionConservative(dtSub);
    }

    // Final cleanup: clear outside band (inlined)
    for (let y = 0; y < this.ROWS; y++) {
      if (y < bandY0 || y > bandY1) {
        const yBase = y * COLS;
        for (let x = 0; x < COLS; x++) {
          this.rho[yBase + x] = 0;
        }
      } else {
        const yBase = y * COLS;
        for (let x = 0; x < COLS; x++) {
          if (obs[yBase + x]) {
            this.rho[yBase + x] = 0;
          }
        }
      }
    }

    // Apply boundary conditions (wrap or flow)
    this.applyBoundaryConditions();

    // Development mode: verify No-Flux (only once per frame, not per substep)
    if (this.DEV_MODE) {
      this.verifyNoFlux();
    }

    // Track frame time and auto-tune
    const frameEnd = performance.now();
    this.lastFrameTime = frameEnd - frameStart;
    this.avgFrameTime = this.avgFrameTime * 0.9 + this.lastFrameTime * 0.1;

    this.autoTuneParameters();

    return {
      frameTime: this.lastFrameTime,
      avgFrameTime: this.avgFrameTime,
      jacobiIters: this.jacobiIters,
      substeps,
      vmax,
      cfl: vmax * dt,
    };
  }

  /**
   * Auto-tune Jacobi iterations and substeps based on frame time
   */
  autoTuneParameters() {
    // Target: 16.7ms for 60 FPS
    const overhead = 2.0; // margin for rendering

    if (this.avgFrameTime > this.targetFrameTime + overhead) {
      // Too slow: reduce Jacobi iters
      if (this.jacobiIters > 6) {
        this.jacobiIters--;
      }
      // Also reduce max substeps if needed
      if (this.avgFrameTime > this.targetFrameTime + overhead * 2) {
        if (this.maxSubsteps > 1) {
          this.maxSubsteps--;
        }
      }
    } else if (this.avgFrameTime < this.targetFrameTime - overhead) {
      // Fast enough: increase quality
      if (this.jacobiIters < 20) {
        this.jacobiIters++;
      }
      if (this.avgFrameTime < this.targetFrameTime - overhead * 2) {
        if (this.maxSubsteps < 4) {
          this.maxSubsteps++;
        }
      }
    }
  }

  /**
   * Development mode: verify No-Flux boundary condition
   */
  verifyNoFlux() {
    let sumTop = 0;
    let sumBot = 0;
    for (let x = 0; x < this.COLS; x++) {
      sumTop += Math.abs(this.v[this.id(x, this.bandY0)]);
      sumBot += Math.abs(this.v[this.id(x, this.bandY1)]);
    }
    if (sumTop > 1e-6 || sumBot > 1e-6) {
      console.warn(`No-Flux violation: top=${sumTop.toFixed(6)}, bot=${sumBot.toFixed(6)}`);
    }
  }

  /**
   * Apply boundary conditions (wrap or flow mode)
   */
  applyBoundaryConditions() {
    if (this.boundaryMode === 'flow') {
      // Flow mode: Source at left (x=0), Sink at right (x=COLS-1)

      // Left boundary: Source (inlet)
      for (let y = this.bandY0; y <= this.bandY1; y++) {
        const k = this.id(0, y);
        if (!this.obs[k]) {
          // Inject fluid with slight variation
          this.rho[k] = this.flowRate * (0.8 + 0.4 * Math.random());
          // Give initial velocity (2x slope acceleration for immediate flow)
          this.u[k] = this.slopeAccel * 2;
        }
      }

      // Right boundary: Sink (outlet)
      for (let y = this.bandY0; y <= this.bandY1; y++) {
        const k = this.id(this.COLS - 1, y);
        // Remove fluid
        this.rho[k] = 0;
        this.u[k] = 0;
        this.v[k] = 0;
      }
    }
    // Wrap mode: No action needed (handled by periodic indexing in advection)
  }

  /**
   * Get mass drift percentage
   */
  getMassDrift() {
    const mass = this.sumMass();
    if (this.mass0 === null) {
      this.mass0 = mass;
      return { mass, drift: 0, relPct: 0 };
    }
    const drift = mass - this.mass0;
    const relPct = (drift / (this.mass0 || 1)) * 100;
    return { mass, drift, relPct };
  }
}
