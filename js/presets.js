/**
 * Built-in procedural ASCII presets:
 * 1. HandsPreset ("Руки"): Creation-of-Adam ASCII hands reaching toward each other, gently swaying, then pulling back.
 * 2. EyePreset ("Глаз"): Almond eye with red bloodshot veins & glowing red pupil smoothly tracking the cursor.
 * 3. BlackHolePreset ("Чёрная дыра"): Gargantua-style black hole with lensed photon ring, spinning accretion disk, and event horizon.
 */
(function (global) {
  'use strict';

  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  // Fast periodic 1D value noise for organic plasma / shimmer
  const NOISE_SIZE = 256;
  const NOISE_TABLE = new Float32Array(NOISE_SIZE);
  for (let i = 0; i < NOISE_SIZE; i++) {
    // Deterministic hash-based smooth noise seed
    const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
    NOISE_TABLE[i] = x - Math.floor(x);
  }

  function sampleNoise1D(x) {
    const xi = Math.floor(x);
    const xf = x - xi;
    const i0 = xi & (NOISE_SIZE - 1);
    const i1 = (xi + 1) & (NOISE_SIZE - 1);
    const u = xf * xf * (3 - 2 * xf);
    return NOISE_TABLE[i0] * (1 - u) + NOISE_TABLE[i1] * u;
  }

  function sampleFbm2(x, y) {
    const n1 = sampleNoise1D(x * 1.0 + y * 3.7);
    const n2 = sampleNoise1D(x * 2.3 - y * 5.1 + 19.4);
    const n3 = sampleNoise1D(x * 4.7 + y * 8.3 + 47.2);
    return n1 * 0.55 + n2 * 0.30 + n3 * 0.15;
  }

  /* ============================================================================
   * 1. HANDS PRESET ("Руки" — Authentic Creation of Adam sprites -> ASCII)
   * ========================================================================== */
  class HandsPreset {
    constructor() {
      this.id = 'hands';
      this.name = 'Руки (Сотворение)';
      this.aspect = 16 / 9;
      this.duration = 10.0; // seconds per full loop
      this.time = 0;

      this.offCanvas = document.createElement('canvas');
      this.offCtx = this.offCanvas.getContext('2d', { willReadFrequently: true });
      this.offW = 360;
      this.offH = 202;
      this.offCanvas.width = this.offW;
      this.offCanvas.height = this.offH;

      this.leftImg = new Image();
      this.rightImg = new Image();
      this.leftReady = false;
      this.rightReady = false;

      if (global.ASCII_HAND_ASSETS) {
        this.leftImg.onload = () => {
          this.leftReady = true;
        };
        this.rightImg.onload = () => {
          this.rightReady = true;
        };
        this.leftImg.src = global.ASCII_HAND_ASSETS.leftSrc;
        this.rightImg.src = global.ASCII_HAND_ASSETS.rightSrc;
      }
    }

    reset() {
      this.time = 0;
    }

    seek(sec) {
      this.time = ((sec % this.duration) + this.duration) % this.duration;
    }

    updateAndRender(dt, engine, targetCols) {
      this.time = (this.time + dt) % this.duration;
      const p = this.time / this.duration; // 0..1

      // Phase 1 (0.00..0.24): hands reach smoothly toward each other
      // Phase 2 (0.24..0.76): hands hover close together and gently sway/float
      // Phase 3 (0.76..1.00): hands pull back away from each other
      let reach;
      let swayAmp;

      if (p < 0.24) {
        const k = easeInOutCubic(p / 0.24);
        reach = k;
        swayAmp = k;
      } else if (p < 0.76) {
        const mid = (p - 0.24) / 0.52;
        reach = 1.0 + Math.sin(mid * Math.PI * 2) * 0.018;
        swayAmp = 1.0;
      } else {
        const k = easeInOutCubic((p - 0.76) / 0.24);
        reach = 1 - k;
        swayAmp = 1 - k;
      }

      const phaseRad = p * Math.PI * 2;
      const leftSwayY = Math.sin(phaseRad * 3.0) * 0.032 * swayAmp;
      const rightSwayY = Math.sin(phaseRad * 3.0 + 1.15) * 0.032 * swayAmp;
      const leftTilt = Math.sin(phaseRad * 2.0 + 0.4) * 0.035 * swayAmp + (1 - reach) * 0.04;
      const rightTilt = Math.sin(phaseRad * 2.0 + 1.9) * 0.035 * swayAmp - (1 - reach) * 0.04;

      const ctx = this.offCtx;
      const W = this.offW;
      const H = this.offH;
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, W, H);

      const drawW = W * 0.495;
      const leftH = drawW * (176 / 320);
      const rightH = drawW * (184 / 320);

      // Left hand: enters from left edge (pivot around outer forearm)
      if (this.leftReady) {
        ctx.save();
        const xOff = lerp(-W * 0.42, -W * 0.015, reach);
        const yCenter = H * (0.50 + leftSwayY);
        ctx.translate(xOff, yCenter);
        ctx.rotate(leftTilt);
        ctx.drawImage(this.leftImg, 0, -leftH * 0.5, drawW, leftH);
        ctx.restore();
      }

      // Right hand: enters from right edge (pivot around outer forearm)
      if (this.rightReady) {
        ctx.save();
        const xOff = lerp(W * 1.42, W * 1.015, reach);
        const yCenter = H * (0.50 + rightSwayY);
        ctx.translate(xOff, yCenter);
        ctx.rotate(rightTilt);
        ctx.drawImage(this.rightImg, -drawW, -rightH * 0.5, drawW, rightH);
        ctx.restore();
      }

      // Delicate energy shimmer between fingertips when close
      if (reach > 0.88) {
        const spark = clamp01((reach - 0.88) / 0.12) * (0.45 + 0.55 * Math.sin(this.time * 5.0));
        const cx = W * 0.50;
        const cy = H * (0.50 + (leftSwayY + rightSwayY) * 0.5);
        const sg = ctx.createRadialGradient(cx, cy, 0, cx, cy, H * 0.075);
        sg.addColorStop(0, `rgba(255,255,255,${0.25 * spark})`);
        sg.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.arc(cx, cy, H * 0.075, 0, Math.PI * 2);
        ctx.fill();
      }

      engine.sampleMedia(this.offCanvas, W, H, targetCols);
    }
  }

  /* ============================================================================
   * 2. EYE PRESET ("Глаз" — Red veins, red pupil, cursor tracking)
   * ========================================================================== */
  class EyePreset {
    constructor() {
      this.id = 'eye';
      this.name = 'Глаз (следит за курсором)';
      this.aspect = 1.45;
      this.time = 0;

      // Gaze state (normalized -1..1)
      this.targetX = 0;
      this.targetY = 0;
      this.gazeX = 0;
      this.gazeY = 0;

      // Blink animation
      this.blinkTimer = 3.2;
      this.blinkProgress = -1; // -1 = open, 0..1 = blinking cycle

      // Pre-generate organic branching red blood veins on sclera (left & right clusters)
      this.veins = this.buildVeinNetwork();
    }

    reset() {
      this.time = 0;
      this.blinkTimer = 3.0;
      this.blinkProgress = -1;
    }

    triggerBlink() {
      if (this.blinkProgress < 0) {
        this.blinkProgress = 0;
      }
    }

    setCursor(nx, ny) {
      // Clamp gaze targets smoothly
      this.targetX = Math.max(-1, Math.min(1, nx));
      this.targetY = Math.max(-1, Math.min(1, ny));
    }

    buildVeinNetwork() {
      // Deterministic organic veins originating from left and right eye corners
      const segments = [];
      let seed = 1337;
      const rand = () => {
        seed = (seed * 16807) % 2147483647;
        return (seed - 1) / 2147483646;
      };

      const growBranch = (x, y, angle, len, depth, side) => {
        if (depth > 3 || len < 0.06) return;
        const steps = 4;
        let cx = x;
        let cy = y;
        let curAng = angle;
        for (let i = 0; i < steps; i++) {
          curAng += (rand() - 0.5) * 0.42;
          const stepLen = len / steps;
          const nx = cx + Math.cos(curAng) * stepLen;
          const ny = cy + Math.sin(curAng) * stepLen;
          segments.push({
            x0: cx,
            y0: cy,
            x1: nx,
            y1: ny,
            thickness: depth === 0 ? 0.017 : depth === 1 ? 0.012 : 0.0085,
            intensity: depth === 0 ? 1.0 : depth === 1 ? 0.85 : 0.65,
          });
          // Branch off
          if (i === 1 || (i === 2 && rand() > 0.35)) {
            const forkDir = rand() > 0.5 ? 1 : -1;
            growBranch(nx, ny, curAng + forkDir * (0.35 + rand() * 0.45), len * 0.62, depth + 1, side);
          }
          cx = nx;
          cy = ny;
        }
      };

      // Left corner veins (growing right toward iris)
      const leftAngles = [-0.46, -0.22, -0.04, 0.16, 0.38, 0.55];
      for (let i = 0; i < leftAngles.length; i++) {
        const yOff = (i - 2.5) * 0.075;
        growBranch(-0.74, yOff, leftAngles[i], 0.34 + rand() * 0.14, 0, -1);
      }

      // Right corner veins (growing left toward iris)
      const rightAngles = [Math.PI + 0.46, Math.PI + 0.22, Math.PI + 0.02, Math.PI - 0.18, Math.PI - 0.40];
      for (let i = 0; i < rightAngles.length; i++) {
        const yOff = (i - 2.0) * 0.08;
        growBranch(0.74, yOff, rightAngles[i], 0.34 + rand() * 0.14, 0, 1);
      }

      // Top & bottom subtle capillary threads
      growBranch(-0.18, -0.44, 1.35, 0.22, 1, 0);
      growBranch(0.22, 0.44, -1.75, 0.22, 1, 0);

      return segments;
    }

    distToSegmentSq(px, py, x0, y0, x1, y1) {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const lenSq = dx * dx + dy * dy;
      if (lenSq === 0) return (px - x0) * (px - x0) + (py - y0) * (py - y0);
      let t = ((px - x0) * dx + (py - y0) * dy) / lenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const projX = x0 + t * dx;
      const projY = y0 + t * dy;
      const ex = px - projX;
      const ey = py - projY;
      return ex * ex + ey * ey;
    }

    updateAndRender(dt, engine, targetCols) {
      this.time += dt;

      // Smooth gaze tracking (fast initial saccade, gentle settle)
      const followRate = 1 - Math.exp(-11.5 * dt);
      this.gazeX += (this.targetX - this.gazeX) * followRate;
      this.gazeY += (this.targetY - this.gazeY) * followRate;

      // Natural blinking
      this.blinkTimer -= dt;
      if (this.blinkTimer <= 0 && this.blinkProgress < 0) {
        this.blinkProgress = 0;
        this.blinkTimer = 3.5 + (Math.sin(this.time * 1.7) + 1) * 1.8;
      }
      let openFactor = 1.0;
      if (this.blinkProgress >= 0) {
        this.blinkProgress += dt * 4.4; // ~0.23s crisp blink
        if (this.blinkProgress >= 1) {
          this.blinkProgress = -1;
        } else {
          const s = Math.sin(this.blinkProgress * Math.PI);
          openFactor = Math.max(0.03, 1.0 - s * 0.97);
        }
      }

      const { cols, rows } = engine.prepareProceduralGrid(targetCols, this.aspect);
      const charset = engine.charset;
      const maxChar = charset.length - 1;
      const cBuf = engine.charIdxBuf;
      const rBuf = engine.rBuf;
      const gBuf = engine.gBuf;
      const bBuf = engine.bBuf;

      // Normalized coordinate space: x in [-1.15..1.15], y in [-0.79..0.79]
      const halfW = 1.15;
      const halfH = halfW / this.aspect;

      // Eyeball & iris center shift with gaze
      const maxShiftX = 0.29;
      const maxShiftY = 0.16;
      const irisCx = this.gazeX * maxShiftX;
      const irisCy = this.gazeY * maxShiftY;
      const irisR = 0.275;
      const pupilR = 0.115;

      // Subtle sclera rotation offset for veins so veins move with the eyeball!
      const scleraShiftX = this.gazeX * 0.12;
      const scleraShiftY = this.gazeY * 0.08;
      const veinPulse = 0.9 + 0.1 * Math.sin(this.time * 2.6);

      // Eyelid geometry (almond curve)
      const eyeHalfSpan = 0.80;
      const eyeMaxHeight = 0.43 * openFactor;
      const lidOffsetY = this.gazeY * 0.035; // Upper lid follows gaze slightly

      // 4x4 Bayer matrix for signature bitmap dithering (like Image 2)
      const bayer = [
        0, 8, 2, 10,
        12, 4, 14, 6,
        3, 11, 1, 9,
        15, 7, 13, 5,
      ];

      for (let py = 0; py < rows; py++) {
        const y = ((py + 0.5) / rows) * 2 * halfH - halfH;
        const rowOff = py * cols;

        for (let px = 0; px < cols; px++) {
          const x = ((px + 0.5) / cols) * 2 * halfW - halfW;
          const idx = rowOff + px;

          const bVal = bayer[((py & 3) << 2) | (px & 3)] / 16 - 0.5;

          // Almond eye contour
          const normX = x / eyeHalfSpan;
          if (Math.abs(normX) <= 1.0) {
            const arch = Math.pow(1.0 - normX * normX, 0.72);
            const upperY = -eyeMaxHeight * arch + lidOffsetY * (1 - Math.abs(normX));
            const lowerY = eyeMaxHeight * arch * 0.92 + lidOffsetY * 0.35;

            if (y >= upperY && y <= lowerY) {
              // Inside the open eye!
              // Eyelid shadow near upper & lower rim
              const distTop = y - upperY;
              const distBot = lowerY - y;
              const rimDist = Math.min(distTop, distBot);
              const lidAO = clamp01(rimDist / 0.09);

              // Spherical 3D shading on eyeball
              const sx = (x - scleraShiftX * 0.4) / 0.82;
              const sy = (y - scleraShiftY * 0.4) / 0.56;
              const rSq = sx * sx + sy * sy;
              const sphereShade = Math.sqrt(Math.max(0.15, 1.0 - rSq * 0.65));

              // Distance to iris / pupil
              const ix = x - irisCx;
              const iy = y - irisCy;
              const distIris = Math.sqrt(ix * ix + iy * iy);

              if (distIris <= irisR) {
                // Specular highlight glint on upper-left of cornea
                const hx = ix + 0.085;
                const hy = iy + 0.085;
                const hDist = Math.sqrt(hx * hx + hy * hy);

                if (hDist < 0.052) {
                  // Crisp bright specular catchlight
                  cBuf[idx] = maxChar;
                  rBuf[idx] = 255;
                  gBuf[idx] = 235;
                  bBuf[idx] = 235;
                } else if (distIris <= pupilR) {
                  // VIVID RED PUPIL (bright glowing crimson core distinct from darker iris)
                  const pNorm = distIris / pupilR;
                  const coreGlow = 1.0 - pNorm * 0.28;
                  const lum = clamp01((0.76 + 0.24 * coreGlow + bVal * 0.06) * (0.5 + 0.5 * lidAO));
                  const ch = Math.max(2, Math.round(lum * maxChar));
                  cBuf[idx] = ch;
                  rBuf[idx] = Math.round(255 * (0.9 + 0.1 * coreGlow) * (0.45 + 0.55 * lidAO));
                  gBuf[idx] = Math.round(32 * coreGlow);
                  bBuf[idx] = Math.round(42 * coreGlow);
                } else {
                  // DEEP CRIMSON IRIS with dark limbal/pupil rings & radial striations
                  const irisNorm = (distIris - pupilR) / (irisR - pupilR);
                  const angle = Math.atan2(iy, ix);
                  const fibers =
                    0.48 +
                    0.32 * Math.sin(angle * 22.0 + this.time * 0.8) +
                    0.20 * Math.cos(angle * 37.0 - irisNorm * 5.0);
                  const limbal = irisNorm > 0.82 ? (1.0 - (irisNorm - 0.82) / 0.18) * 0.55 : 1.0;
                  const pupilBorder = irisNorm < 0.16 ? 0.22 + (irisNorm / 0.16) * 0.78 : 1.0;

                  const shade = clamp01((0.28 + 0.52 * fibers) * limbal * pupilBorder * (0.35 + 0.65 * lidAO));
                  const dithered = clamp01(shade * 0.82 + bVal * 0.16);
                  cBuf[idx] = Math.max(1, Math.round(dithered * maxChar));
                  rBuf[idx] = Math.round((78 + 112 * shade) * pupilBorder);
                  gBuf[idx] = Math.round(4 + 12 * fibers * limbal);
                  bBuf[idx] = Math.round(8 + 16 * fibers * limbal);
                }
              } else {
                // WHITE SCLERA + RED VEINS
                const vx = x - scleraShiftX;
                const vy = y - scleraShiftY;

                let veinStrength = 0;
                // Only test veins if not at very center
                for (let v = 0; v < this.veins.length; v++) {
                  const seg = this.veins[v];
                  const dSq = this.distToSegmentSq(vx, vy, seg.x0, seg.y0, seg.x1, seg.y1);
                  const thr = seg.thickness;
                  if (dSq < thr * thr * 2.2) {
                    const d = Math.sqrt(dSq);
                    const s = clamp01(1.0 - d / (thr * 1.45)) * seg.intensity;
                    if (s > veinStrength) veinStrength = s;
                  }
                }

                // Subtle redness near inner/outer corners (caruncle)
                const cornerRed = clamp01((Math.abs(normX) - 0.72) / 0.28) * 0.45;
                veinStrength = clamp01(veinStrength * veinPulse + cornerRed * 0.5);

                const baseWhite = clamp01(sphereShade * (0.32 + 0.68 * lidAO));
                const dithered = clamp01(baseWhite + bVal * 0.22);

                if (veinStrength > 0.22) {
                  // Draw red blood vein
                  const vChar = clamp01(0.45 + veinStrength * 0.55) * (0.4 + 0.6 * lidAO);
                  cBuf[idx] = Math.max(1, Math.round(vChar * maxChar));
                  rBuf[idx] = Math.round(lerp(220 * baseWhite, 245, veinStrength) * (0.45 + 0.55 * lidAO));
                  gBuf[idx] = Math.round(lerp(220 * baseWhite, 22, veinStrength));
                  bBuf[idx] = Math.round(lerp(220 * baseWhite, 34, veinStrength));
                } else {
                  // Crisp textured white sclera
                  const wLum = Math.round(dithered * maxChar);
                  cBuf[idx] = Math.max(1, wLum);
                  const wCol = Math.round(215 * baseWhite + 35 * dithered);
                  rBuf[idx] = wCol;
                  gBuf[idx] = Math.round(wCol * (1 - veinStrength * 0.35));
                  bBuf[idx] = Math.round(wCol * (1 - veinStrength * 0.4));
                }
              }
              continue;
            }
          }

          // Outside eye opening: subtle dark orbital brow / lash contour + Image 2 HUD reticles
          const absX = Math.abs(x);
          let outerGlow = 0;
          if (absX < 0.96) {
            const archOuter = Math.pow(Math.max(0, 1.0 - (x / 0.94) * (x / 0.94)), 0.7);
            const upperOuter = -eyeMaxHeight * 1.15 * archOuter - 0.08 + lidOffsetY * 0.5;
            const lowerOuter = eyeMaxHeight * 1.08 * archOuter + 0.09 + lidOffsetY * 0.2;
            const dLid = Math.min(Math.abs(y - upperOuter), Math.abs(y - lowerOuter));
            if (dLid < 0.14) {
              outerGlow = (1.0 - dLid / 0.14) * 0.34 * (1.0 - absX / 0.96);
            }
          }

          const ditherOuter = outerGlow + bVal * 0.16;
          if (ditherOuter > 0.12) {
            cBuf[idx] = Math.max(1, Math.min(maxChar, Math.round(ditherOuter * maxChar * 0.85)));
            const gray = Math.round(95 + outerGlow * 140);
            rBuf[idx] = gray;
            gBuf[idx] = gray;
            bBuf[idx] = gray;
          }
        }
      }

      // Overlay minimalist tracking reticle brackets inspired by Image 2
      this.drawHudMarkers(engine, irisCx, irisCy, halfW, halfH);
    }

    drawHudMarkers(engine, irisCx, irisCy, halfW, halfH) {
      const { cols, rows, charIdxBuf, rBuf, gBuf, bBuf, charset } = engine;
      const maxChar = charset.length - 1;

      const putRaw = (cx, cy, chIdx, r, g, b) => {
        if (cx < 0 || cx >= cols || cy < 0 || cy >= rows) return;
        const i = cy * cols + cx;
        charIdxBuf[i] = chIdx;
        rBuf[i] = r;
        gBuf[i] = g;
        bBuf[i] = b;
      };

      // Top center marker square (like Image 2)
      const topX = Math.round(cols * 0.5);
      const topY = Math.max(1, Math.round(rows * 0.08));
      const boxIdx = Math.max(1, Math.min(maxChar, Math.round(maxChar * 0.65)));
      putRaw(topX - 1, topY, boxIdx, 180, 185, 195);
      putRaw(topX + 1, topY, boxIdx, 180, 185, 195);

      // Gaze target reticle corners subtly tracking gaze
      const gxCol = Math.round(((irisCx + halfW) / (2 * halfW)) * cols);
      const gyRow = Math.round(((irisCy + halfH) / (2 * halfH)) * rows);
      const rx = Math.round(cols * 0.08);
      const ry = Math.round(rows * 0.14);
      const dotIdx = Math.max(1, Math.min(maxChar, 2));

      // Subtle corner ticks around gaze
      const corners = [
        [gxCol - rx, gyRow - ry],
        [gxCol + rx, gyRow - ry],
        [gxCol - rx, gyRow + ry],
        [gxCol + rx, gyRow + ry],
      ];
      for (const [cx, cy] of corners) {
        putRaw(cx, cy, dotIdx, 175, 45, 55);
      }
    }
  }

  /* ============================================================================
   * 3. BLACK HOLE PRESET ("Чёрная дыра" — Gargantua accretion disk & event horizon)
   * ========================================================================== */
  class BlackHolePreset {
    constructor() {
      this.id = 'blackhole';
      this.name = 'Чёрная дыра (Горизонт событий)';
      this.aspect = 16 / 9;
      this.time = 0;

      // Cached precomputed gravitational-lensing geometry
      this.cachedCols = 0;
      this.cachedRows = 0;
      this.geom = null;
    }

    reset() {
      this.time = 0;
    }

    seek(sec) {
      this.time = sec;
    }

    buildGeometry(cols, rows) {
      const total = cols * rows;
      const diskR = new Float32Array(total);
      const diskA = new Float32Array(total);
      const diskW = new Float32Array(total);

      const lensR = new Float32Array(total);
      const lensA = new Float32Array(total);
      const lensW = new Float32Array(total);

      const photonW = new Float32Array(total);
      const starBase = new Float32Array(total);
      const doppler = new Float32Array(total);
      const insideEH = new Uint8Array(total);

      const halfW = 1.65;
      const halfH = halfW / this.aspect;
      const ehR = 0.34; // Event horizon shadow radius
      const tilt = -0.22; // Slight cinematic tilt like Image 3
      const cosT = Math.cos(tilt);
      const sinT = Math.sin(tilt);

      for (let py = 0; py < rows; py++) {
        const wy = ((py + 0.5) / rows) * 2 * halfH - halfH;
        const rowOff = py * cols;

        for (let px = 0; px < cols; px++) {
          const wx = ((px + 0.5) / cols) * 2 * halfW - halfW;
          const idx = rowOff + px;

          // Rotate coordinates by disk tilt
          const x = wx * cosT - wy * sinT;
          const y = wx * sinT + wy * cosT;

          const r = Math.sqrt(x * x + y * y);
          const angle = Math.atan2(y, x);

          // 1. Event Horizon & Photon Ring
          if (r < ehR * 0.96) {
            insideEH[idx] = 1;
          }
          const dPhoton = Math.abs(r - ehR);
          if (dPhoton < 0.065) {
            // Sharp photon ring right on the edge of the event horizon
            const pGlow = Math.exp(-(dPhoton * dPhoton) / (0.022 * 0.022));
            // Asymmetric boost on the approaching (left/right) side
            photonW[idx] = pGlow * (0.78 + 0.35 * (x / (r + 0.001)));
          }

          // 2. Relativistic Doppler beaming (right side approaching & brighter, or left->right)
          // Match Image 3 where one side glows intensely bright white
          const beam = 1.0 + 0.58 * clamp01(x / 0.75 + 0.25) - 0.32 * clamp01(-x / 0.9);
          doppler[idx] = Math.max(0.32, Math.min(1.65, beam));

          // 3. Equatorial Accretion Disk (flattened ellipse crossing in front of EH)
          const diskFlat = 4.15;
          const dyDisk = y * diskFlat;
          const rDisk = Math.sqrt(x * x + dyDisk * dyDisk);
          const aDisk = Math.atan2(dyDisk, x);

          // Disk spans from just outside EH (~0.36) out to ~1.78
          // Front half (y >= -0.03) passes in front of event horizon; back half is behind EH
          const inFront = y >= -0.03;
          if (rDisk >= ehR * 1.01 && rDisk <= 1.78 && (inFront || r >= ehR * 0.96)) {
            const innerFade = clamp01((rDisk - ehR * 1.01) / 0.08);
            const outerFade = Math.pow(clamp01(1.0 - (rDisk - ehR) / (1.78 - ehR)), 1.25);
            // Taper vertically so it feels razor-thin & layered
            const thicknessFade = Math.exp(-Math.pow(y / 0.16, 2));
            diskR[idx] = rDisk;
            diskA[idx] = aDisk;
            diskW[idx] = innerFade * outerFade * (0.62 + 0.45 * thicknessFade);
          }

          // 4. Gravitationally Lensed Upper & Lower Einstein Arches (light bent from behind EH!)
          if (r >= ehR * 0.94 && r <= 0.88) {
            // Smooth arch peaking above & below the black hole
            const archDist = Math.abs(r - (ehR + 0.075));
            const archMask = Math.exp(-(archDist * archDist) / (0.14 * 0.14));
            // Strongest above & below the poles, blending smoothly into equatorial disk
            const poleFactor = Math.pow(Math.abs(Math.sin(angle)), 0.7);
            const lWeight = archMask * poleFactor * 0.92;
            if (lWeight > 0.03) {
              lensR[idx] = r;
              lensA[idx] = angle;
              lensW[idx] = lWeight;
            }
          }

          // 5. Sparse deterministic distant starfield outside gravitational shadow
          if (r > ehR * 1.25) {
            const h = Math.sin(px * 127.1 + py * 311.7) * 43758.5453;
            const frac = h - Math.floor(h);
            if (frac > 0.992) {
              starBase[idx] = 0.35 + (frac - 0.992) * 80;
            }
          }
        }
      }

      this.cachedCols = cols;
      this.cachedRows = rows;
      this.geom = {
        diskR,
        diskA,
        diskW,
        lensR,
        lensA,
        lensW,
        photonW,
        starBase,
        doppler,
        insideEH,
        halfW,
        halfH,
        cosT,
        sinT,
      };
    }

    updateAndRender(dt, engine, targetCols) {
      this.time += dt;
      const { cols, rows } = engine.prepareProceduralGrid(targetCols, this.aspect);
      if (cols !== this.cachedCols || rows !== this.cachedRows || !this.geom) {
        this.buildGeometry(cols, rows);
      }

      const g = this.geom;
      const total = cols * rows;
      const t = this.time;
      const charset = engine.charset;
      const maxChar = charset.length - 1;
      const cBuf = engine.charIdxBuf;
      const rBuf = engine.rBuf;
      const gBuf = engine.gBuf;
      const bBuf = engine.bBuf;

      // Orbiting dark planet/moon (like Image 3!)
      const planetOrbitA = t * 0.32 + 0.4;
      const planetX = Math.cos(planetOrbitA) * 0.88;
      const planetY = Math.sin(planetOrbitA) * 0.19 - 0.08;
      const planetInFront = Math.sin(planetOrbitA) >= 0;

      for (let py = 0; py < rows; py++) {
        const wy = ((py + 0.5) / rows) * 2 * g.halfH - g.halfH;
        const rowOff = py * cols;

        for (let px = 0; px < cols; px++) {
          const idx = rowOff + px;
          const dW = g.diskW[idx];
          const lW = g.lensW[idx];
          const pW = g.photonW[idx];

          let intensity = 0;
          let heat = 0; // 0 = cool dim outer edge, 1 = scorching inner core

          // Equatorial spinning accretion disk (Keplerian differential rotation!)
          if (dW > 0.005) {
            const r = g.diskR[idx];
            const omega = 1.85 / Math.pow(r, 1.15);
            const swirlAngle = g.diskA[idx] - t * omega + r * 6.2;
            const ringBands = 0.68 + 0.32 * Math.sin(r * 32.0 - t * 1.5);
            const plasma = sampleFbm2(swirlAngle * 2.2, r * 6.0);
            const streak = Math.pow(clamp01(plasma * 1.32), 1.2);
            const dVal = dW * (0.48 + 0.95 * streak * ringBands) * g.doppler[idx];
            intensity += dVal;
            heat = Math.max(heat, clamp01((1.25 - r) * 0.85 + streak * 0.45));
          }

          // Lensed upper/lower arches (also rotating!)
          if (lW > 0.005 && g.insideEH[idx] === 0) {
            const lr = g.lensR[idx];
            const lOmega = 1.9 / Math.pow(lr, 1.1);
            const lSwirl = g.lensA[idx] - t * lOmega + lr * 7.0;
            const lPlasma = sampleFbm2(lSwirl * 2.4, lr * 8.0);
            const lVal = lW * (0.4 + 0.85 * lPlasma) * g.doppler[idx];
            intensity += lVal * 0.88;
            heat = Math.max(heat, clamp01(0.55 + lPlasma * 0.45));
          }

          // Shimmering event horizon photon ring
          if (pW > 0.01) {
            const wx = ((px + 0.5) / cols) * 2 * g.halfW - g.halfW;
            const ang = Math.atan2(wy, wx);
            const shimmer = 0.84 + 0.16 * Math.sin(ang * 7.0 - t * 4.2);
            intensity += pW * shimmer * 1.15;
            heat = Math.max(heat, 0.92);
          }

          // Event horizon core occlusion (unless foreground equatorial disk covers it!)
          if (g.insideEH[idx] === 1 && dW <= 0.05) {
            intensity = 0;
          }

          // Distant stars
          if (intensity < 0.05 && g.starBase[idx] > 0) {
            const twinkle = 0.75 + 0.25 * Math.sin(t * 2.5 + idx);
            intensity = g.starBase[idx] * twinkle;
            heat = 0.4;
          }

          // Orbiting dark moon silhouette (when in front of background/disk)
          if (planetInFront || intensity < 0.15) {
            const wx = ((px + 0.5) / cols) * 2 * g.halfW - g.halfW;
            const dxP = wx - planetX;
            const dyP = wy - planetY;
            const dP = Math.sqrt(dxP * dxP + dyP * dyP);
            if (dP < 0.036) {
              // Subtle lit crescent rim facing the black hole
              const rim = clamp01((-dxP * planetX - dyP * planetY) / 0.03);
              intensity = dP > 0.025 ? 0.35 * rim : 0.02;
              heat = 0.6;
            }
          }

          if (intensity <= 0.04) {
            continue;
          }

          const clamped = clamp01(intensity);
          const ch = Math.max(1, Math.min(maxChar, Math.round(clamped * maxChar)));
          cBuf[idx] = ch;

          // Silver-white Gargantua glow with subtle warm gold/amber core (matches Image 3 + warm plasma)
          const rCol = Math.min(255, Math.round(255 * Math.pow(clamped, 0.78)));
          const gCol = Math.min(255, Math.round(255 * Math.pow(clamped, 0.88) * (0.86 + 0.14 * heat)));
          const bCol = Math.min(255, Math.round(255 * Math.pow(clamped, 1.05) * (0.72 + 0.28 * clamped)));
          rBuf[idx] = rCol;
          gBuf[idx] = gCol;
          bBuf[idx] = bCol;
        }
      }
    }
  }

  global.ASCII_PRESETS = {
    hands: new HandsPreset(),
    eye: new EyePreset(),
    blackhole: new BlackHolePreset(),
  };
})(window);
