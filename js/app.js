/**
 * Main controller for ASCII Studio.
 * Handles source switching (3 default presets + user video),
 * global OS cursor tracking for Eye, F7 clean mode,
 * low-CPU throttled render loop, drag & drop, FFmpeg streaming fallback, and export.
 */
(function () {
  'use strict';

  const DEFAULT_TITLE = 'ASCII Studio — Конвертер видео в ASCII';

  const canvas = document.getElementById('ascii-canvas');
  const stageWrap = document.getElementById('stage-wrap');
  const stageHint = document.getElementById('stage-hint');
  const dropOverlay = document.getElementById('drop-overlay');
  const statusOverlay = document.getElementById('status-overlay');
  const statusText = document.getElementById('status-text');
  const perfBadge = document.getElementById('perf-badge');

  const fileInput = document.getElementById('file-input');
  const videoEl = document.getElementById('source-video');
  const btnUpload = document.getElementById('btn-upload');
  const btnUserVideo = document.getElementById('btn-user-video');
  const tabButtons = Array.from(document.querySelectorAll('.tab-btn[data-source]'));

  const btnPlay = document.getElementById('btn-play');
  const btnLoop = document.getElementById('btn-loop');
  const btnMute = document.getElementById('btn-mute');
  const audioGroup = document.getElementById('audio-group');
  const scrubber = document.getElementById('scrubber');
  const timeCurrentEl = document.getElementById('time-current');
  const timeTotalEl = document.getElementById('time-total');

  const ctrlCols = document.getElementById('ctrl-cols');
  const valCols = document.getElementById('val-cols');
  const ctrlFps = document.getElementById('ctrl-fps');
  const ctrlCharset = document.getElementById('ctrl-charset');
  const ctrlColor = document.getElementById('ctrl-color');
  const ctrlContrast = document.getElementById('ctrl-contrast');
  const valContrast = document.getElementById('val-contrast');
  const ctrlInvert = document.getElementById('ctrl-invert');
  const ctrlSpeed = document.getElementById('ctrl-speed');
  const ctrlVolume = document.getElementById('ctrl-volume');

  const settingsPanel = document.getElementById('settings-panel');
  const btnToggleSettings = document.getElementById('btn-toggle-settings');
  const btnCleanMode = document.getElementById('btn-clean-mode');
  const btnSnapshot = document.getElementById('btn-snapshot');
  const btnRecord = document.getElementById('btn-record');

  const engine = new window.AsciiEngine(canvas);
  const presets = window.ASCII_PRESETS;

  const state = {
    source: 'hands', // 'hands' | 'eye' | 'blackhole' | 'video'
    playing: true,
    loop: true,
    speed: 1.0,
    targetCols: 108,
    targetFps: 24,
    isScrubbing: false,
    cleanMode: false,
    videoUrl: null,
    videoIsObjectUrl: false,
    videoName: '',
    videoReady: false,
    loadGen: 0,
    recorder: null,
    recordedChunks: [],
  };

  let rafId = 0;
  let lastRenderTime = 0;
  let fpsWindowStart = performance.now();
  let fpsFrames = 0;
  let avgRenderMs = 0.5;
  let dirtyStatic = true;

  // Global OS cursor tracking state for Eye preset
  let cursorEventSource = null;
  let cursorPollTimer = 0;
  let lastLocalPointerAt = 0;

  function applyGlobalCursorPos(pos) {
    if (state.source !== 'eye' || !pos) return;
    if (performance.now() - lastLocalPointerAt < 140) return;
    const borderX = Math.max(0, (window.outerWidth - window.innerWidth) * 0.5);
    const titleBarH = Math.max(0, window.outerHeight - window.innerHeight - borderX);
    const clientX = pos.x - (window.screenX + borderX);
    const clientY = pos.y - (window.screenY + titleBarH);
    const { nx, ny } = engine.clientToNormalized(clientX, clientY);
    presets.eye.setCursor(nx, ny);
    if (!state.playing) {
      ensureLoopRunning();
    }
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '00:00';
    const total = Math.floor(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function updateStageHint() {
    if (state.cleanMode) {
      stageHint.classList.add('hidden');
      return;
    }
    if (state.source === 'eye') {
      stageHint.textContent = 'Глаз следит за курсором везде на экране · Клик — моргнуть · F7 — чистый вид';
      stageHint.classList.remove('hidden');
    } else if (state.source === 'hands') {
      stageHint.textContent = 'Руки: сближение → лёгкое покачивание → отдаление · F7 — чистый вид';
      stageHint.classList.remove('hidden');
    } else if (state.source === 'blackhole') {
      stageHint.textContent = 'Чёрная дыра: аккреционный диск и горизонт событий · F7 — чистый вид';
      stageHint.classList.remove('hidden');
    } else {
      stageHint.classList.add('hidden');
    }
  }

  function setCleanMode(enabled) {
    state.cleanMode = !!enabled;
    document.body.classList.toggle('clean-mode', state.cleanMode);
    btnCleanMode.classList.toggle('active', state.cleanMode);
    // Clear window title text in clean mode ("даже названия быть не должно")
    document.title = state.cleanMode ? '\u200B' : DEFAULT_TITLE;
    updateStageHint();
    requestAnimationFrame(() => {
      engine.resizeCanvas(stageWrap.clientWidth, stageWrap.clientHeight);
      requestStaticRedraw();
    });
  }

  function startCursorPollingFallback() {
    if (cursorPollTimer || window.location.protocol === 'file:') return;
    let inFlight = false;
    cursorPollTimer = setInterval(async () => {
      if (state.source !== 'eye' || document.hidden || inFlight) return;
      inFlight = true;
      try {
        const resp = await fetch('/api/cursor');
        if (resp.ok) {
          applyGlobalCursorPos(await resp.json());
        }
      } catch {
        // ignore
      } finally {
        inFlight = false;
      }
    }, 45);
  }

  function connectGlobalCursor() {
    if (cursorEventSource || cursorPollTimer || window.location.protocol === 'file:' || typeof EventSource === 'undefined') {
      return;
    }
    try {
      cursorEventSource = new EventSource('/api/cursor-stream');
      cursorEventSource.onmessage = (ev) => {
        try {
          applyGlobalCursorPos(JSON.parse(ev.data));
        } catch {
          // ignore
        }
      };
      cursorEventSource.onerror = () => {
        if (cursorEventSource) {
          cursorEventSource.close();
          cursorEventSource = null;
        }
        startCursorPollingFallback();
      };
    } catch {
      cursorEventSource = null;
      startCursorPollingFallback();
    }
  }

  function disconnectGlobalCursor() {
    if (cursorEventSource) {
      cursorEventSource.close();
      cursorEventSource = null;
    }
    if (cursorPollTimer) {
      clearInterval(cursorPollTimer);
      cursorPollTimer = 0;
    }
  }

  function setActiveSource(sourceId) {
    if (sourceId === 'video' && !state.videoReady) return;

    state.source = sourceId;
    for (const btn of tabButtons) {
      btn.classList.toggle('active', btn.dataset.source === sourceId);
    }

    if (sourceId === 'eye') {
      connectGlobalCursor();
    } else {
      disconnectGlobalCursor();
    }

    if (sourceId === 'video') {
      audioGroup.classList.remove('hidden');
      videoEl.loop = state.loop;
      videoEl.playbackRate = state.speed;
      if (state.playing) {
        videoEl.play().catch(() => {});
      }
    } else {
      audioGroup.classList.add('hidden');
      if (!videoEl.paused) videoEl.pause();
      if (presets[sourceId] && presets[sourceId].reset) {
        presets[sourceId].reset();
      }
    }

    if (sourceId === 'eye' && !state.playing) {
      setPlaying(true);
    }

    updateStageHint();
    updateTransportUI();
    requestStaticRedraw();
    ensureLoopRunning();
  }

  function setPlaying(playing) {
    state.playing = playing;
    btnPlay.textContent = playing ? '❚❚' : '▶';

    if (state.source === 'video' && state.videoReady) {
      if (playing) {
        videoEl.play().catch(() => {});
      } else {
        videoEl.pause();
      }
    }

    if (playing) {
      lastRenderTime = performance.now();
      ensureLoopRunning();
    } else {
      requestStaticRedraw();
    }
  }

  function updateTransportUI() {
    if (state.isScrubbing) return;

    if (state.source === 'hands') {
      const p = presets.hands;
      timeCurrentEl.textContent = formatTime(p.time);
      timeTotalEl.textContent = formatTime(p.duration);
      scrubber.disabled = false;
      scrubber.value = Math.round((p.time / p.duration) * 1000);
    } else if (state.source === 'blackhole') {
      timeCurrentEl.textContent = formatTime(presets.blackhole.time);
      timeTotalEl.textContent = '∞';
      scrubber.disabled = true;
      scrubber.value = 0;
    } else if (state.source === 'eye') {
      timeCurrentEl.textContent = 'LIVE';
      timeTotalEl.textContent = '∞';
      scrubber.disabled = true;
      scrubber.value = 0;
    } else if (state.source === 'video' && state.videoReady) {
      const dur = videoEl.duration || 0;
      const cur = videoEl.currentTime || 0;
      timeCurrentEl.textContent = formatTime(cur);
      timeTotalEl.textContent = formatTime(dur);
      scrubber.disabled = dur <= 0;
      scrubber.value = dur > 0 ? Math.round((cur / dur) * 1000) : 0;
    }
  }

  function requestStaticRedraw() {
    dirtyStatic = true;
    ensureLoopRunning();
  }

  function renderOneFrame(dt) {
    const t0 = performance.now();

    try {
      if (state.source === 'hands') {
        presets.hands.updateAndRender(dt, engine, state.targetCols);
      } else if (state.source === 'eye') {
        presets.eye.updateAndRender(dt, engine, state.targetCols);
      } else if (state.source === 'blackhole') {
        presets.blackhole.updateAndRender(dt, engine, state.targetCols);
      } else if (
        state.source === 'video' &&
        state.videoReady &&
        videoEl.readyState >= 2 &&
        videoEl.videoWidth > 0 &&
        videoEl.videoHeight > 0
      ) {
        engine.sampleMedia(videoEl, videoEl.videoWidth, videoEl.videoHeight, state.targetCols);
      }

      engine.render();
    } catch (err) {
      console.error('Frame render error:', err);
    }

    const elapsedMs = performance.now() - t0;
    avgRenderMs = avgRenderMs * 0.85 + elapsedMs * 0.15;
    fpsFrames++;

    const now = performance.now();
    if (now - fpsWindowStart >= 500) {
      const actualFps = Math.round((fpsFrames * 1000) / (now - fpsWindowStart));
      perfBadge.textContent = `${actualFps} FPS · ${avgRenderMs.toFixed(1)} ms`;
      fpsFrames = 0;
      fpsWindowStart = now;
    }

    updateTransportUI();
  }

  function tick(now) {
    rafId = 0;

    if (document.hidden) {
      return;
    }

    const minInterval = 1000 / state.targetFps;
    const elapsed = now - lastRenderTime;

    const eyeMoving =
      state.source === 'eye' &&
      (Math.abs(presets.eye.targetX - presets.eye.gazeX) > 0.004 ||
        Math.abs(presets.eye.targetY - presets.eye.gazeY) > 0.004 ||
        presets.eye.blinkProgress >= 0);

    if (elapsed >= minInterval || dirtyStatic) {
      const dt = state.playing ? Math.min(0.1, Math.max(0.001, elapsed / 1000)) * state.speed : 0;
      lastRenderTime = now - (elapsed % minInterval);
      dirtyStatic = false;
      renderOneFrame(dt);
    }

    if (state.playing || eyeMoving) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function ensureLoopRunning() {
    if (!rafId && !document.hidden) {
      rafId = requestAnimationFrame(tick);
    }
  }

  const resizeObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const { width, height } = entry.contentRect;
      engine.resizeCanvas(width, height);
      requestStaticRedraw();
    }
  });
  resizeObserver.observe(stageWrap);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (state.source === 'video' && !videoEl.paused) {
        videoEl.pause();
      }
    } else {
      lastRenderTime = performance.now();
      if (state.source === 'video' && state.playing && state.videoReady) {
        videoEl.play().catch(() => {});
      }
      ensureLoopRunning();
    }
  });

  // Local pointer tracking (supplements global OS cursor stream when pointer is inside window)
  window.addEventListener(
    'pointermove',
    (e) => {
      if (state.source !== 'eye') return;
      lastLocalPointerAt = performance.now();
      const { nx, ny } = engine.clientToNormalized(e.clientX, e.clientY);
      presets.eye.setCursor(nx, ny);
      if (!state.playing) {
        ensureLoopRunning();
      }
    },
    { passive: true }
  );

  canvas.addEventListener('click', () => {
    if (state.source === 'eye') {
      presets.eye.triggerBlink();
      ensureLoopRunning();
    }
  });

  for (const btn of tabButtons) {
    btn.addEventListener('click', () => {
      setActiveSource(btn.dataset.source);
    });
  }

  // Built-in fast File Browser Modal elements
  const fileModal = document.getElementById('file-modal');
  const fileSidebar = document.getElementById('file-sidebar');
  const fileListEl = document.getElementById('file-list');
  const filePathInput = document.getElementById('file-path-input');
  const fileSearchInput = document.getElementById('file-search-input');
  const fileSortSelect = document.getElementById('file-sort-select');
  const fileShowAll = document.getElementById('file-show-all');
  const fileFootHint = document.getElementById('file-foot-hint');
  const btnDirUp = document.getElementById('btn-dir-up');
  const btnCloseModal = document.getElementById('btn-close-modal');
  const btnModalCancel = document.getElementById('btn-modal-cancel');
  const btnModalOpen = document.getElementById('btn-modal-open');
  const btnSystemPicker = document.getElementById('btn-system-picker');

  const browserState = {
    currentDir: '',
    parentDir: null,
    items: [],
    selectedPath: null,
    selectedName: '',
  };

  function formatSize(bytes) {
    if (!bytes || bytes <= 0) return '';
    if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' КБ';
    if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' МБ';
    return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' ГБ';
  }

  function closeFileModal() {
    fileModal.classList.add('hidden');
  }

  function renderFileList() {
    const query = fileSearchInput.value.trim().toLowerCase();
    const sortBy = fileSortSelect.value;

    let list = browserState.items;
    if (query) {
      list = list.filter((it) => it.name.toLowerCase().includes(query));
    }

    const sorted = list.slice().sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      if (sortBy === 'date' && !a.isDir && !b.isDir) {
        return b.mtimeMs - a.mtimeMs;
      }
      return a.name.localeCompare(b.name, 'ru', { sensitivity: 'base' });
    });

    fileListEl.innerHTML = '';
    if (sorted.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'file-empty';
      empty.textContent = query ? 'Ничего не найдено по фильтру' : 'В этой папке нет видеофайлов';
      fileListEl.appendChild(empty);
      return;
    }

    for (const item of sorted) {
      const row = document.createElement('div');
      row.className = 'file-row' + (browserState.selectedPath === item.path ? ' selected' : '');

      const left = document.createElement('div');
      left.className = 'file-row-left';

      const badge = document.createElement('span');
      badge.className = 'file-badge' + (item.isDir ? ' dir' : '');
      badge.textContent = item.isDir ? 'DIR' : item.ext || 'FILE';

      const nameEl = document.createElement('span');
      nameEl.className = 'file-name';
      nameEl.textContent = item.name;
      nameEl.title = item.name;

      left.appendChild(badge);
      left.appendChild(nameEl);

      const meta = document.createElement('span');
      meta.className = 'file-meta';
      meta.textContent = item.isDir ? 'Папка' : formatSize(item.size);

      row.appendChild(left);
      row.appendChild(meta);

      row.addEventListener('click', () => {
        if (item.isDir) {
          browseDirectory(item.path);
        } else {
          browserState.selectedPath = item.path;
          browserState.selectedName = item.name;
          btnModalOpen.disabled = false;
          fileFootHint.textContent = item.name;
          renderFileList();
        }
      });

      row.addEventListener('dblclick', () => {
        if (!item.isDir) {
          selectAndPlayLocalPath(item.path);
        }
      });

      fileListEl.appendChild(row);
    }
  }

  function renderSidebar(places, drives) {
    fileSidebar.innerHTML = '';
    const addBtn = (entry) => {
      const b = document.createElement('button');
      b.className = 'side-btn' + (browserState.currentDir.toLowerCase() === entry.path.toLowerCase() ? ' active' : '');
      b.textContent = entry.label;
      b.title = entry.path;
      b.addEventListener('click', () => browseDirectory(entry.path));
      fileSidebar.appendChild(b);
    };
    for (const p of places || []) addBtn(p);
    if (drives && drives.length) {
      const sep = document.createElement('div');
      sep.className = 'side-sep';
      fileSidebar.appendChild(sep);
      for (const d of drives) addBtn(d);
    }
  }

  async function browseDirectory(dirPath) {
    const allFlag = fileShowAll.checked ? '1' : '0';
    const qs = new URLSearchParams({ all: allFlag });
    if (dirPath) qs.set('dir', dirPath);

    try {
      const resp = await fetch(`/api/browse?${qs.toString()}`);
      if (!resp.ok) return false;
      const data = await resp.json();

      browserState.currentDir = data.dir || '';
      browserState.parentDir = data.parent || null;
      browserState.items = data.items || [];
      browserState.selectedPath = null;
      browserState.selectedName = '';
      btnModalOpen.disabled = true;
      btnDirUp.disabled = !browserState.parentDir;
      filePathInput.value = browserState.currentDir;
      fileFootHint.textContent = data.error ? data.error : 'Выберите видео или перетащите файл в окно';

      renderSidebar(data.places, data.drives);
      renderFileList();
      return true;
    } catch {
      return false;
    }
  }

  async function selectAndPlayLocalPath(filePath) {
    if (!filePath) return;
    closeFileModal();
    try {
      const resp = await fetch('/api/select-local', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: filePath }),
      });
      if (!resp.ok) {
        alert('Не удалось открыть выбранный файл.');
        return;
      }
      const picked = await resp.json();
      if (picked && picked.url) {
        await loadPickedServerVideo(picked);
      }
    } catch {
      alert('Ошибка при открытии файла.');
    }
  }

  async function openBuiltInFileBrowser() {
    if (window.location.protocol === 'file:') {
      fileInput.click();
      return;
    }
    fileSearchInput.value = '';
    fileModal.classList.remove('hidden');
    const ok = await browseDirectory(browserState.currentDir);
    if (!ok) {
      closeFileModal();
      fileInput.click();
    }
  }

  btnUpload.addEventListener('click', openBuiltInFileBrowser);
  btnCloseModal.addEventListener('click', closeFileModal);
  btnModalCancel.addEventListener('click', closeFileModal);
  btnModalOpen.addEventListener('click', () => {
    if (browserState.selectedPath) {
      selectAndPlayLocalPath(browserState.selectedPath);
    }
  });
  btnDirUp.addEventListener('click', () => {
    if (browserState.parentDir) {
      browseDirectory(browserState.parentDir);
    }
  });
  filePathInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      browseDirectory(filePathInput.value.trim());
    }
  });
  fileSearchInput.addEventListener('input', renderFileList);
  fileSortSelect.addEventListener('change', renderFileList);
  fileShowAll.addEventListener('change', () => browseDirectory(browserState.currentDir));
  fileModal.addEventListener('click', (e) => {
    if (e.target === fileModal) closeFileModal();
  });

  let pickInFlight = false;
  btnSystemPicker.addEventListener('click', async () => {
    if (pickInFlight) return;
    pickInFlight = true;
    closeFileModal();
    try {
      const resp = await fetch('/api/pick-video');
      if (!resp.ok) return;
      const data = await resp.json();
      if (data && !data.cancelled && data.url) {
        await loadPickedServerVideo(data);
      }
    } catch {
      // ignore
    } finally {
      pickInFlight = false;
    }
  });

  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files[0]) {
      loadUserVideo(fileInput.files[0]);
      fileInput.value = '';
    }
  });

  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    dropOverlay.classList.remove('hidden');
  });
  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.classList.add('hidden');
  });
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.classList.add('hidden');
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) {
      loadUserVideo(file);
    }
  });

  function showStatus(msg) {
    statusText.textContent = msg;
    statusOverlay.classList.remove('hidden');
  }

  function hideStatus() {
    statusOverlay.classList.add('hidden');
  }

  async function transcodeViaEndpoint(endpoint, headers, body, displayName) {
    if (window.location.protocol === 'file:') {
      return null;
    }
    showStatus(`Конвертация ${displayName} через FFmpeg…`);
    try {
      const resp = await fetch(endpoint, { method: 'POST', headers, body });
      if (!resp.ok) return null;
      const data = await resp.json();
      return data && data.url ? data.url : null;
    } catch {
      return null;
    } finally {
      hideStatus();
    }
  }

  function unloadCurrentVideo() {
    state.videoReady = false;
    try {
      videoEl.pause();
      videoEl.removeAttribute('src');
      videoEl.load();
    } catch {
      // ignore
    }
    if (state.videoUrl && state.videoIsObjectUrl) {
      URL.revokeObjectURL(state.videoUrl);
    }
    state.videoUrl = null;
    state.videoIsObjectUrl = false;
  }

  function attachVideoSource(url, isObjectUrl, displayName, gen, fallbackTranscode) {
    state.videoUrl = url;
    state.videoIsObjectUrl = isObjectUrl;
    state.videoName = displayName;

    videoEl.muted = false;
    videoEl.volume = parseFloat(ctrlVolume.value);
    btnMute.textContent = '🔊';

    let settled = false;

    const cleanup = () => {
      videoEl.removeEventListener('loadeddata', onReady);
      videoEl.removeEventListener('canplay', onReady);
      videoEl.removeEventListener('error', onError);
    };

    const onReady = () => {
      if (settled || gen !== state.loadGen) return;
      if (!videoEl.videoWidth || !videoEl.videoHeight) return;
      settled = true;
      cleanup();
      state.videoReady = true;
      btnUserVideo.textContent = displayName;
      btnUserVideo.title = displayName;
      btnUserVideo.classList.remove('hidden');
      setPlaying(true);
      setActiveSource('video');
    };

    const onError = async () => {
      if (settled || gen !== state.loadGen) return;
      settled = true;
      cleanup();

      if (fallbackTranscode) {
        const transcodedUrl = await fallbackTranscode();
        if (gen !== state.loadGen) return;
        if (transcodedUrl) {
          if (isObjectUrl) URL.revokeObjectURL(url);
          attachVideoSource(transcodedUrl, false, displayName, gen, null);
          return;
        }
      }

      alert(
        `Не удалось открыть «${displayName}».\n\nПопробуйте MP4/WebM/MOV или запустите программу через «Запустить ASCII Studio.bat», чтобы работала авто-конвертация FFmpeg.`
      );
    };

    videoEl.addEventListener('loadeddata', onReady);
    videoEl.addEventListener('canplay', onReady);
    videoEl.addEventListener('error', onError);
    videoEl.src = url;
    videoEl.load();
  }

  async function loadPickedServerVideo(picked) {
    const gen = ++state.loadGen;
    unloadCurrentVideo();

    const ext = (picked.ext || '').replace(/^\./, '').toLowerCase();
    const needsTranscodeImmediately = ['gif', 'avi', 'wmv', 'flv', 'mkv'].includes(ext);
    const transcodeFromDisk = () => transcodeViaEndpoint(`/api/transcode-picked/${picked.token}`, {}, undefined, picked.name);

    if (needsTranscodeImmediately) {
      const transcodedUrl = await transcodeFromDisk();
      if (gen !== state.loadGen) return;
      if (transcodedUrl) {
        attachVideoSource(transcodedUrl, false, picked.name, gen, null);
        return;
      }
    }

    attachVideoSource(picked.url, false, picked.name, gen, transcodeFromDisk);
  }

  async function loadUserVideo(file) {
    const gen = ++state.loadGen;
    unloadCurrentVideo();

    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const needsTranscodeImmediately = ['gif', 'avi', 'wmv', 'flv', 'mkv'].includes(ext);
    const transcodeUpload = () =>
      transcodeViaEndpoint(
        '/api/transcode',
        { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name) },
        file,
        file.name
      );

    if (needsTranscodeImmediately) {
      const transcodedUrl = await transcodeUpload();
      if (gen !== state.loadGen) return;
      if (transcodedUrl) {
        attachVideoSource(transcodedUrl, false, file.name, gen, null);
        return;
      }
    }

    const url = URL.createObjectURL(file);
    attachVideoSource(url, true, file.name, gen, needsTranscodeImmediately ? null : transcodeUpload);
  }

  videoEl.addEventListener('ended', () => {
    if (!state.loop && state.source === 'video') {
      setPlaying(false);
    }
  });

  btnPlay.addEventListener('click', () => setPlaying(!state.playing));

  btnLoop.addEventListener('click', () => {
    state.loop = !state.loop;
    btnLoop.classList.toggle('active', state.loop);
    videoEl.loop = state.loop;
  });

  ctrlSpeed.addEventListener('change', () => {
    state.speed = parseFloat(ctrlSpeed.value) || 1;
    videoEl.playbackRate = state.speed;
  });

  btnMute.addEventListener('click', () => {
    videoEl.muted = !videoEl.muted;
    btnMute.textContent = videoEl.muted ? '🔇' : '🔊';
  });

  ctrlVolume.addEventListener('input', () => {
    const v = parseFloat(ctrlVolume.value);
    videoEl.volume = v;
    if (v === 0) {
      videoEl.muted = true;
      btnMute.textContent = '🔇';
    } else if (videoEl.muted) {
      videoEl.muted = false;
      btnMute.textContent = '🔊';
    }
  });

  scrubber.addEventListener('pointerdown', () => {
    state.isScrubbing = true;
  });
  scrubber.addEventListener('pointerup', () => {
    state.isScrubbing = false;
  });
  scrubber.addEventListener('input', () => {
    const frac = parseFloat(scrubber.value) / 1000;
    if (state.source === 'hands') {
      presets.hands.seek(frac * presets.hands.duration);
      requestStaticRedraw();
    } else if (state.source === 'video' && state.videoReady && videoEl.duration > 0) {
      videoEl.currentTime = frac * videoEl.duration;
      requestStaticRedraw();
    }
  });

  ctrlCols.addEventListener('input', () => {
    state.targetCols = parseInt(ctrlCols.value, 10);
    valCols.textContent = String(state.targetCols);
    requestStaticRedraw();
  });

  ctrlFps.addEventListener('change', () => {
    state.targetFps = parseInt(ctrlFps.value, 10);
  });

  ctrlCharset.addEventListener('change', () => {
    engine.setCharset(ctrlCharset.value);
    requestStaticRedraw();
  });

  ctrlColor.addEventListener('change', () => {
    engine.setColorMode(ctrlColor.value);
    requestStaticRedraw();
  });

  ctrlContrast.addEventListener('input', () => {
    const c = parseFloat(ctrlContrast.value);
    valContrast.textContent = c.toFixed(2);
    engine.setTone(c, 0, ctrlInvert.checked);
    requestStaticRedraw();
  });

  ctrlInvert.addEventListener('change', () => {
    engine.setTone(parseFloat(ctrlContrast.value), 0, ctrlInvert.checked);
    requestStaticRedraw();
  });

  btnToggleSettings.addEventListener('click', () => {
    const hidden = settingsPanel.classList.toggle('hidden');
    btnToggleSettings.classList.toggle('active', !hidden);
  });

  btnCleanMode.addEventListener('click', () => setCleanMode(!state.cleanMode));

  btnSnapshot.addEventListener('click', () => {
    const text = engine.exportText();
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ascii-${state.source}-${Date.now()}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  });

  btnRecord.addEventListener('click', () => {
    if (state.recorder && state.recorder.state === 'recording') {
      state.recorder.stop();
      return;
    }

    if (typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
      alert('Запись WebM не поддерживается этим браузером.');
      return;
    }

    const stream = canvas.captureStream(state.targetFps);
    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : 'video/webm';

    state.recordedChunks = [];
    const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 3500000 });
    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) state.recordedChunks.push(ev.data);
    };
    rec.onstop = () => {
      btnRecord.classList.remove('recording');
      btnRecord.textContent = 'REC';
      const blob = new Blob(state.recordedChunks, { type: 'video/webm' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `ascii-${state.source}-${Date.now()}.webm`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    };

    state.recorder = rec;
    rec.start(250);
    btnRecord.classList.add('recording');
    btnRecord.textContent = 'STOP';
  });

  window.addEventListener('keydown', (e) => {
    if (e.code === 'F7') {
      e.preventDefault();
      setCleanMode(!state.cleanMode);
      return;
    }
    if (e.code === 'Escape') {
      if (!fileModal.classList.contains('hidden')) {
        e.preventDefault();
        closeFileModal();
        return;
      }
      if (state.cleanMode) {
        e.preventDefault();
        setCleanMode(false);
        return;
      }
    }
    if (!fileModal.classList.contains('hidden')) {
      return;
    }
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) {
      if (e.code === 'Space' && e.target.type !== 'range') return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      setPlaying(!state.playing);
    } else if (e.key === '1') {
      setActiveSource('hands');
    } else if (e.key === '2') {
      setActiveSource('eye');
    } else if (e.key === '3') {
      setActiveSource('blackhole');
    }
  });

  window.addEventListener('beforeunload', () => {
    disconnectGlobalCursor();
  });

  engine.resizeCanvas(stageWrap.clientWidth, stageWrap.clientHeight);
  setActiveSource('hands');
})();
