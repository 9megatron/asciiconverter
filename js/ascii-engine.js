/**
 * Ultra-lightweight ASCII conversion & Canvas 2D Glyph-Atlas blitting engine.
 * Zero per-frame fillText calls, zero GC allocations, constant ~1ms render time
 * regardless of video noise or color complexity.
 */
(function (global) {
  'use strict';

  const CHARSETS = {
    standard: ' .:-=+*#%@',
    bitmap: ' .:+x*#@',
    detailed: " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$",
    blocks: ' ░▒▓█',
  };

  const PALETTES = {
    color: { mode: 'color', label: 'Авто / Цвет' },
    mono: { mode: 'tint', rgb: [242, 245, 250], label: 'Белый монохром' },
    green: { mode: 'tint', rgb: [64, 255, 128], label: 'Терминал (зелёный)' },
    amber: { mode: 'tint', rgb: [255, 184, 64], label: 'Янтарный' },
  };

  const CELL_W = 8;
  const CELL_H = 14;
  const BG_ABGR = 0xff050303; // #030305 in little-endian ABGR

  class AsciiEngine {
    constructor(displayCanvas) {
      this.canvas = displayCanvas;
      this.ctx = displayCanvas.getContext('2d', { alpha: false, desynchronized: true });

      // Offscreen sampler for <video> / <canvas>
      this.sampleCanvas = document.createElement('canvas');
      this.sampleCtx = this.sampleCanvas.getContext('2d', { willReadFrequently: true });

      // Offscreen pixel buffer for glyph blitting (drawn once per frame via drawImage)
      this.frameCanvas = document.createElement('canvas');
      this.frameCtx = this.frameCanvas.getContext('2d', { alpha: false });
      this.frameImageData = null;
      this.frameBuf32 = null;

      this.cols = 108;
      this.rows = 44;
      this.charsetName = 'bitmap';
      this.charset = CHARSETS.bitmap;
      this.colorMode = 'color';
      this.contrast = 1.08;
      this.brightness = 0;
      this.invert = false;

      // Preallocated cell buffers
      this.capacity = 0;
      this.charIdxBuf = new Uint8Array(0);
      this.rBuf = new Uint8Array(0);
      this.gBuf = new Uint8Array(0);
      this.bBuf = new Uint8Array(0);

      // Lookup tables
      this.contrastLut = new Uint8Array(256);
      this.lumToCharIdx = new Uint8Array(256);
      this.glyphMasks = []; // Array of Uint8Array(CELL_W * CELL_H)

      this.fontFamily = '"Cascadia Mono", "Consolas", "Courier New", monospace';
      this.charAspect = CELL_W / CELL_H;

      this.rebuildLuts();
      this.rebuildGlyphAtlas();

      this.charW = CELL_W;
      this.charH = CELL_H;
      this.offsetX = 0;
      this.offsetY = 0;
      this.viewportW = 960;
      this.viewportH = 540;
      this.dpr = 1;
    }

    rebuildGlyphAtlas() {
      const atlasCanvas = document.createElement('canvas');
      atlasCanvas.width = CELL_W;
      atlasCanvas.height = CELL_H;
      const actx = atlasCanvas.getContext('2d', { willReadFrequently: true });
      actx.font = `600 12px ${this.fontFamily}`;
      actx.textBaseline = 'middle';
      actx.textAlign = 'center';

      const len = this.charset.length;
      this.glyphMasks = new Array(len);
      const cellPixels = CELL_W * CELL_H;

      for (let i = 0; i < len; i++) {
        const mask = new Uint8Array(cellPixels);
        const ch = this.charset[i];
        if (ch !== ' ') {
          actx.clearRect(0, 0, CELL_W, CELL_H);
          actx.fillStyle = '#ffffff';
          actx.fillText(ch, CELL_W * 0.5, CELL_H * 0.52);
          const data = actx.getImageData(0, 0, CELL_W, CELL_H).data;
          for (let p = 0; p < cellPixels; p++) {
            // Boost slight subpixel alpha for crispness
            let a = data[p * 4 + 3];
            if (a > 0 && a < 255) {
              a = Math.min(255, Math.round(a * 1.15));
            }
            mask[p] = a;
          }
        }
        this.glyphMasks[i] = mask;
      }
    }

    setCharset(name) {
      if (CHARSETS[name]) {
        this.charsetName = name;
        this.charset = CHARSETS[name];
        this.rebuildLuts();
        this.rebuildGlyphAtlas();
      }
    }

    setColorMode(mode) {
      if (PALETTES[mode]) {
        this.colorMode = mode;
      }
    }

    setTone(contrast, brightness, invert) {
      this.contrast = contrast;
      this.brightness = brightness;
      this.invert = !!invert;
      this.rebuildLuts();
    }

    rebuildLuts() {
      const c = this.contrast;
      const b = this.brightness;
      const len = this.charset.length;
      const maxIdx = len - 1;

      for (let i = 0; i < 256; i++) {
        let v = ((i - 128) * c + 128 + b) | 0;
        if (v < 0) v = 0;
        else if (v > 255) v = 255;
        this.contrastLut[i] = v;

        const norm = this.invert ? 255 - i : i;
        if (norm < 10) {
          this.lumToCharIdx[i] = 0;
        } else {
          let idx = Math.round(((norm - 10) / 245) * maxIdx);
          if (idx < 0) idx = 0;
          if (idx > maxIdx) idx = maxIdx;
          this.lumToCharIdx[i] = idx;
        }
      }
    }

    ensureGrid(cols, rows) {
      const total = cols * rows;
      this.cols = cols;
      this.rows = rows;
      if (total > this.capacity) {
        this.capacity = total;
        this.charIdxBuf = new Uint8Array(total);
        this.rBuf = new Uint8Array(total);
        this.gBuf = new Uint8Array(total);
        this.bBuf = new Uint8Array(total);
      }
      if (this.sampleCanvas.width !== cols || this.sampleCanvas.height !== rows) {
        this.sampleCanvas.width = cols;
        this.sampleCanvas.height = rows;
      }
      const fw = cols * CELL_W;
      const fh = rows * CELL_H;
      if (this.frameCanvas.width !== fw || this.frameCanvas.height !== fh || !this.frameImageData) {
        this.frameCanvas.width = fw;
        this.frameCanvas.height = fh;
        this.frameImageData = this.frameCtx.createImageData(fw, fh);
        this.frameBuf32 = new Uint32Array(this.frameImageData.data.buffer);
      }
    }

    computeRowsForAspect(cols, mediaAspect) {
      const safeAspect = mediaAspect > 0.1 ? mediaAspect : 16 / 9;
      let rows = Math.round((cols * this.charAspect) / safeAspect);
      if (rows < 16) rows = 16;
      if (rows > 110) rows = 110;
      return rows;
    }

    resizeCanvas(containerW, containerH) {
      this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      this.viewportW = Math.max(320, Math.floor(containerW));
      this.viewportH = Math.max(240, Math.floor(containerH));

      const targetPxW = Math.round(this.viewportW * this.dpr);
      const targetPxH = Math.round(this.viewportH * this.dpr);
      if (this.canvas.width !== targetPxW || this.canvas.height !== targetPxH) {
        this.canvas.width = targetPxW;
        this.canvas.height = targetPxH;
      }
      this.recomputeCellLayout();
    }

    recomputeCellLayout() {
      const pad = 12;
      const availW = Math.max(100, this.viewportW - pad * 2);
      const availH = Math.max(100, this.viewportH - pad * 2);

      const scaleX = availW / (this.cols * CELL_W);
      const scaleY = availH / (this.rows * CELL_H);
      const scale = Math.min(scaleX, scaleY);

      this.charW = CELL_W * scale;
      this.charH = CELL_H * scale;
      this.gridRenderW = this.cols * this.charW;
      this.gridRenderH = this.rows * this.charH;
      this.offsetX = Math.floor((this.viewportW - this.gridRenderW) * 0.5);
      this.offsetY = Math.floor((this.viewportH - this.gridRenderH) * 0.5);
    }

    /**
     * Safely samples a <video> or <canvas> element into the ASCII cell buffers.
     */
    sampleMedia(sourceEl, sourceW, sourceH, targetCols) {
      if (!sourceW || !sourceH) return false;
      const aspect = sourceW / sourceH;
      const rows = this.computeRowsForAspect(targetCols, aspect);
      const sizeChanged = targetCols !== this.cols || rows !== this.rows;
      this.ensureGrid(targetCols, rows);
      if (sizeChanged) {
        this.recomputeCellLayout();
      }

      try {
        this.sampleCtx.clearRect(0, 0, targetCols, rows);
        this.sampleCtx.drawImage(sourceEl, 0, 0, targetCols, rows);
      } catch {
        return false;
      }
      const pixels = this.sampleCtx.getImageData(0, 0, targetCols, rows).data;

      const total = targetCols * rows;
      const lut = this.contrastLut;
      const lumMap = this.lumToCharIdx;
      const cBuf = this.charIdxBuf;
      const rBuf = this.rBuf;
      const gBuf = this.gBuf;
      const bBuf = this.bBuf;

      for (let i = 0, p = 0; i < total; i++, p += 4) {
        const r = lut[pixels[p]];
        const g = lut[pixels[p + 1]];
        const b = lut[pixels[p + 2]];
        const lum = (77 * r + 150 * g + 29 * b) >> 8;
        cBuf[i] = lumMap[lum];
        rBuf[i] = r;
        gBuf[i] = g;
        bBuf[i] = b;
      }
      return true;
    }

    prepareProceduralGrid(targetCols, aspect) {
      const rows = this.computeRowsForAspect(targetCols, aspect);
      const sizeChanged = targetCols !== this.cols || rows !== this.rows;
      this.ensureGrid(targetCols, rows);
      if (sizeChanged) {
        this.recomputeCellLayout();
      }
      const total = this.cols * this.rows;
      this.charIdxBuf.fill(0, 0, total);
      return { cols: this.cols, rows: this.rows };
    }

    /**
     * Stamps all ASCII cells directly into Uint32Array ImageData and draws once.
     */
    render() {
      const buf32 = this.frameBuf32;
      if (!buf32) return;

      buf32.fill(BG_ABGR);

      const cols = this.cols;
      const rows = this.rows;
      const fw = cols * CELL_W;
      const masks = this.glyphMasks;
      const maxChar = masks.length - 1 || 1;
      const cBuf = this.charIdxBuf;
      const rBuf = this.rBuf;
      const gBuf = this.gBuf;
      const bBuf = this.bBuf;

      const palette = PALETTES[this.colorMode] || PALETTES.color;
      const isColor = palette.mode === 'color';
      const tintRgb = palette.rgb;

      for (let cy = 0; cy < rows; cy++) {
        const rowCellOff = cy * cols;
        const basePy = cy * CELL_H * fw;

        for (let cx = 0; cx < cols; cx++) {
          const idx = rowCellOff + cx;
          const chIdx = cBuf[idx];
          if (chIdx === 0) continue;

          const mask = masks[chIdx];
          if (!mask) continue;

          let cr, cg, cb;
          if (isColor) {
            cr = rBuf[idx];
            cg = gBuf[idx];
            cb = bBuf[idx];
          } else {
            const shade = 0.25 + 0.75 * (chIdx / maxChar);
            cr = (tintRgb[0] * shade) | 0;
            cg = (tintRgb[1] * shade) | 0;
            cb = (tintRgb[2] * shade) | 0;
          }

          const basePx = basePy + cx * CELL_W;
          for (let py = 0, mIdx = 0; py < CELL_H; py++) {
            let dst = basePx + py * fw;
            for (let px = 0; px < CELL_W; px++, mIdx++, dst++) {
              const a = mask[mIdx];
              if (a === 0) continue;
              if (a === 255) {
                buf32[dst] = 0xff000000 | (cb << 16) | (cg << 8) | cr;
              } else {
                const inv = 255 - a;
                const r = (cr * a + 3 * inv) >> 8;
                const g = (cg * a + 3 * inv) >> 8;
                const b = (cb * a + 5 * inv) >> 8;
                buf32[dst] = 0xff000000 | (b << 16) | (g << 8) | r;
              }
            }
          }
        }
      }

      this.frameCtx.putImageData(this.frameImageData, 0, 0);

      const ctx = this.ctx;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.fillStyle = '#030305';
      ctx.fillRect(0, 0, this.viewportW, this.viewportH);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(this.frameCanvas, this.offsetX, this.offsetY, this.gridRenderW, this.gridRenderH);
    }

    clientToNormalized(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      const localX = clientX - rect.left;
      const localY = clientY - rect.top;
      const gridW = this.gridRenderW || this.viewportW;
      const gridH = this.gridRenderH || this.viewportH;
      const nx = ((localX - this.offsetX) / gridW) * 2 - 1;
      const ny = ((localY - this.offsetY) / gridH) * 2 - 1;
      return {
        nx: Math.max(-1.6, Math.min(1.6, nx)),
        ny: Math.max(-1.6, Math.min(1.6, ny)),
      };
    }

    exportText() {
      const lines = new Array(this.rows);
      const cols = this.cols;
      const charset = this.charset;
      const cBuf = this.charIdxBuf;
      for (let y = 0; y < this.rows; y++) {
        let line = '';
        const off = y * cols;
        for (let x = 0; x < cols; x++) {
          line += charset[cBuf[off + x]] || ' ';
        }
        lines[y] = line;
      }
      return lines.join('\n');
    }
  }

  global.AsciiEngine = AsciiEngine;
  global.ASCII_CHARSETS = CHARSETS;
  global.ASCII_PALETTES = PALETTES;
})(window);
