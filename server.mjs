import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const noLaunch = process.argv.includes('--no-launch');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ogg': 'video/ogg',
  '.ogv': 'video/ogg',
};

function findExecutable(candidates, commandName) {
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  try {
    const out = execFileSync('where.exe', [commandName], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const first = out.split(/\r?\n/).find((l) => l.trim().length > 0);
    if (first && fs.existsSync(first.trim())) return first.trim();
  } catch {
    // ignore
  }
  return null;
}

const FFMPEG_BIN = findExecutable(
  [
    path.join(
      process.env.LOCALAPPDATA || '',
      'Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-9.0.2-full_build\\bin\\ffmpeg.exe'
    ),
  ],
  'ffmpeg'
);

const BROWSER_BIN =
  findExecutable(
    [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    ],
    'msedge'
  ) ||
  findExecutable(
    [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    ],
    'chrome'
  );

// Track transcoded temp videos & user-picked local files for HTTP Range streaming
const transcodedVideos = new Map();
const pickedLocalFiles = new Map();
let activePickerProc = null;

function cleanupTranscoded() {
  for (const filePath of transcodedVideos.values()) {
    try {
      fs.unlinkSync(filePath);
    } catch {
      // ignore
    }
  }
  transcodedVideos.clear();
  pickedLocalFiles.clear();
}

/* ============================================================================
 * Global Windows Cursor Watcher (on-demand only while Eye preset is active)
 * ========================================================================== */
const sseClients = new Set();
let cursorProc = null;

function stopCursorWatcher() {
  if (cursorProc) {
    try {
      cursorProc.kill();
    } catch {
      // ignore
    }
    cursorProc = null;
  }
}

function startCursorWatcher() {
  if (cursorProc) return;

  const psScript = [
    'Add-Type -AssemblyName System.Windows.Forms;',
    '$lx = -99999; $ly = -99999;',
    'while ($true) {',
    '  $p = [System.Windows.Forms.Cursor]::Position;',
    '  if ($p.X -ne $lx -or $p.Y -ne $ly) {',
    '    $lx = $p.X; $ly = $p.Y;',
    '    [Console]::Out.WriteLine("$lx,$ly");',
    '    [Console]::Out.Flush();',
    '  }',
    '  Start-Sleep -Milliseconds 35;',
    '}',
  ].join(' ');

  cursorProc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });

  let buf = '';
  cursorProc.stdout.on('data', (chunk) => {
    buf += chunk.toString();
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const parts = line.split(',');
      if (parts.length === 2) {
        const payload = `data: {"x":${Number(parts[0])},"y":${Number(parts[1])}}\n\n`;
        for (const clientRes of sseClients) {
          try {
            clientRes.write(payload);
          } catch {
            sseClients.delete(clientRes);
          }
        }
      }
    }
  });

  cursorProc.on('error', () => {
    cursorProc = null;
  });

  cursorProc.on('exit', () => {
    cursorProc = null;
    if (sseClients.size > 0) {
      setTimeout(startCursorWatcher, 500);
    }
  });
}

function handleCursorStream(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write(': connected\n\n');
  sseClients.add(res);
  startCursorWatcher();

  req.on('close', () => {
    sseClients.delete(res);
    if (sseClients.size === 0) {
      stopCursorWatcher();
    }
  });
}

const VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.webm',
  '.mov',
  '.mkv',
  '.avi',
  '.wmv',
  '.flv',
  '.m4v',
  '.gif',
  '.ts',
  '.mts',
  '.m2ts',
  '.3gp',
  '.ogv',
]);

function getQuickLocations() {
  const home = os.homedir();
  const candidates = [
    { label: 'Загрузки', path: path.join(home, 'Downloads') },
    { label: 'Видео', path: path.join(home, 'Videos') },
    { label: 'Рабочий стол', path: path.join(home, 'Desktop') },
    { label: 'Документы', path: path.join(home, 'Documents') },
    { label: 'Пользователь', path: home },
  ];
  const places = candidates.filter((c) => {
    try {
      return fs.statSync(c.path).isDirectory();
    } catch {
      return false;
    }
  });
  // Detect available drive letters (C:\ .. Z:\)
  const drives = [];
  for (let code = 67; code <= 90; code++) {
    const drv = String.fromCharCode(code) + ':\\';
    try {
      if (fs.existsSync(drv)) {
        drives.push({ label: `Диск (${drv.slice(0, 2)})`, path: drv });
      }
    } catch {
      // ignore
    }
  }
  return { places, drives };
}

function handleBrowse(req, res, fullUrl) {
  const urlObj = new URL(fullUrl, 'http://127.0.0.1');
  const showAll = urlObj.searchParams.get('all') === '1';
  let targetDir = urlObj.searchParams.get('dir') || '';

  if (!targetDir) {
    const dl = path.join(os.homedir(), 'Downloads');
    targetDir = fs.existsSync(dl) ? dl : os.homedir();
  }

  targetDir = path.resolve(targetDir);

  let entries;
  try {
    entries = fs.readdirSync(targetDir, { withFileTypes: true });
  } catch (err) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        dir: targetDir,
        parent: path.dirname(targetDir) !== targetDir ? path.dirname(targetDir) : null,
        error: err && err.code === 'EACCES' ? 'Нет доступа к этой папке' : 'Не удалось открыть папку',
        items: [],
        ...getQuickLocations(),
      })
    );
    return;
  }

  const items = [];
  for (const ent of entries) {
    if (ent.name.startsWith('$') || ent.name === 'System Volume Information') continue;
    const itemPath = path.join(targetDir, ent.name);
    let isDir = false;
    let size = 0;
    let mtimeMs = 0;
    try {
      if (ent.isDirectory()) {
        isDir = true;
      } else if (ent.isFile()) {
        isDir = false;
      } else {
        const st = fs.statSync(itemPath);
        isDir = st.isDirectory();
        size = st.size;
        mtimeMs = st.mtimeMs;
      }
      if (!mtimeMs) {
        const st = fs.statSync(itemPath);
        size = st.size;
        mtimeMs = st.mtimeMs;
      }
    } catch {
      continue;
    }

    if (isDir) {
      items.push({
        name: ent.name,
        path: itemPath,
        isDir: true,
        ext: '',
        size: 0,
        mtimeMs,
      });
    } else {
      const ext = path.extname(ent.name).toLowerCase();
      if (showAll || VIDEO_EXTENSIONS.has(ext)) {
        items.push({
          name: ent.name,
          path: itemPath,
          isDir: false,
          ext: ext.replace(/^\./, '').toUpperCase(),
          size,
          mtimeMs,
        });
      }
    }
  }

  const parentDir = path.dirname(targetDir);
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(
    JSON.stringify({
      dir: targetDir,
      parent: parentDir !== targetDir ? parentDir : null,
      items,
      ...getQuickLocations(),
    })
  );
}

function handleSelectLocal(req, res) {
  let body = '';
  req.on('data', (chunk) => {
    if (body.length < 16384) body += chunk.toString('utf8');
  });
  req.on('end', () => {
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Invalid JSON' }));
      return;
    }
    const chosen = parsed && parsed.path ? path.resolve(String(parsed.path)) : '';
    try {
      if (!chosen || !fs.statSync(chosen).isFile()) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'File not found' }));
        return;
      }
    } catch {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'File not accessible' }));
      return;
    }

    const token = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (pickedLocalFiles.size >= 8) {
      const oldest = pickedLocalFiles.keys().next().value;
      pickedLocalFiles.delete(oldest);
    }
    pickedLocalFiles.set(token, chosen);

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        token,
        name: path.basename(chosen),
        ext: path.extname(chosen).toLowerCase(),
        url: `/api/picked/${token}`,
      })
    );
  });
}

/* ============================================================================
 * Out-of-process Classic Windows Video Picker (optional fallback)
 * ========================================================================== */
function handlePickVideo(req, res) {
  if (activePickerProc) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ cancelled: true, busy: true }));
    return;
  }

  const pickerScript = path.join(__dirname, 'pick_video.ps1');
  const proc = spawn(
    'powershell.exe',
    ['-NoProfile', '-Sta', '-ExecutionPolicy', 'Bypass', '-File', pickerScript],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  activePickerProc = proc;

  let out = '';
  proc.stdout.on('data', (d) => {
    out += d.toString('utf8');
  });

  req.on('close', () => {
    if (!res.writableEnded && activePickerProc === proc) {
      try {
        proc.kill();
      } catch {}
    }
  });

  proc.on('error', () => {
    if (activePickerProc === proc) activePickerProc = null;
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Picker launch failed' }));
    }
  });

  proc.on('close', () => {
    if (activePickerProc === proc) activePickerProc = null;
    if (res.headersSent) return;

    const chosen = out.trim();
    if (!chosen || !fs.existsSync(chosen)) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ cancelled: true }));
      return;
    }

    const token = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (pickedLocalFiles.size >= 8) {
      const oldest = pickedLocalFiles.keys().next().value;
      pickedLocalFiles.delete(oldest);
    }
    pickedLocalFiles.set(token, chosen);

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        cancelled: false,
        token,
        name: path.basename(chosen),
        ext: path.extname(chosen).toLowerCase(),
        url: `/api/picked/${token}`,
      })
    );
  });
}

/* ============================================================================
 * Safe FFmpeg Transcoding + HTTP Range Streaming
 * ========================================================================== */
function transcodeFileToTempMp4(inPath, deleteInputAfter, res) {
  if (!FFMPEG_BIN) {
    if (deleteInputAfter) fs.unlink(inPath, () => {});
    res.writeHead(501, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'FFmpeg not found' }));
    return;
  }

  const token = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const outPath = path.join(os.tmpdir(), `ascii-out-${token}.mp4`);

  let finished = false;
  const fail = (status, msg) => {
    if (finished) return;
    finished = true;
    if (deleteInputAfter) fs.unlink(inPath, () => {});
    fs.unlink(outPath, () => {});
    if (!res.headersSent) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: msg }));
    }
  };

  // Ensure even dimensions and optional audio track so libx264 never fails
  const args = [
    '-y',
    '-i',
    inPath,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-vf',
    'scale=w=min(640\\,iw):h=-2,pad=ceil(iw/2)*2:ceil(ih/2)*2',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    '24',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    outPath,
  ];

  const ff = spawn(FFMPEG_BIN, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] });
  ff.on('error', () => fail(500, 'FFmpeg spawn failed'));
  ff.on('close', (code) => {
    if (deleteInputAfter) fs.unlink(inPath, () => {});
    if (code !== 0 || !fs.existsSync(outPath)) {
      fail(500, 'FFmpeg transcode failed');
      return;
    }
    if (transcodedVideos.size >= 3) {
      const oldestKey = transcodedVideos.keys().next().value;
      const oldPath = transcodedVideos.get(oldestKey);
      transcodedVideos.delete(oldestKey);
      if (oldPath) fs.unlink(oldPath, () => {});
    }
    transcodedVideos.set(token, outPath);
    finished = true;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ url: `/api/video/${token}` }));
  });
}

function handleTranscode(req, res) {
  const rawName = req.headers['x-filename'] ? decodeURIComponent(String(req.headers['x-filename'])) : 'input.bin';
  const ext = path.extname(rawName).replace(/[^a-zA-Z0-9.]/g, '') || '.bin';
  const token = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const inPath = path.join(os.tmpdir(), `ascii-in-${token}${ext}`);

  let failed = false;
  const fail = (status, msg) => {
    if (failed) return;
    failed = true;
    fs.unlink(inPath, () => {});
    if (!res.headersSent) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: msg }));
    }
  };

  const writeStream = fs.createWriteStream(inPath);
  req.on('error', () => fail(400, 'Request stream error'));
  writeStream.on('error', () => fail(500, 'Temp write error'));
  req.pipe(writeStream);
  writeStream.on('finish', () => {
    if (!failed) transcodeFileToTempMp4(inPath, true, res);
  });
}

function handleTranscodePicked(req, res, token) {
  const filePath = pickedLocalFiles.get(token);
  if (!filePath || !fs.existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'File not found' }));
    return;
  }
  transcodeFileToTempMp4(filePath, false, res);
}

function streamFileWithRange(req, res, filePath, contentType) {
  if (!filePath || !fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  const stat = fs.statSync(filePath);
  const total = stat.size;
  const range = req.headers.range;

  if (range) {
    const match = range.match(/bytes=(\d+)-(\d*)/);
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    const start = Math.min(Number(match[1]), total - 1);
    const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath, { start, end });
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': total,
      'Accept-Ranges': 'bytes',
      'Content-Type': contentType,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  if (req.method === 'GET' && urlPath === '/api/browse') {
    handleBrowse(req, res, req.url || '/api/browse');
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/select-local') {
    handleSelectLocal(req, res);
    return;
  }

  if (req.method === 'GET' && urlPath === '/api/pick-video') {
    handlePickVideo(req, res);
    return;
  }

  if (req.method === 'GET' && urlPath === '/api/cursor-stream') {
    handleCursorStream(req, res);
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/transcode') {
    handleTranscode(req, res);
    return;
  }

  if (req.method === 'POST' && urlPath.startsWith('/api/transcode-picked/')) {
    const token = urlPath.slice('/api/transcode-picked/'.length);
    handleTranscodePicked(req, res, token);
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && urlPath.startsWith('/api/video/')) {
    const token = urlPath.slice('/api/video/'.length);
    streamFileWithRange(req, res, transcodedVideos.get(token), 'video/mp4');
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && urlPath.startsWith('/api/picked/')) {
    const token = urlPath.slice('/api/picked/'.length);
    const filePath = pickedLocalFiles.get(token);
    const ext = filePath ? path.extname(filePath).toLowerCase() : '.mp4';
    streamFileWithRange(req, res, filePath, MIME_TYPES[ext] || 'video/mp4');
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    res.end('Method Not Allowed');
    return;
  }

  const safeRel = path.normalize(urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, ''));
  if (safeRel.startsWith('..') || path.isAbsolute(safeRel)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  const fullPath = path.join(__dirname, safeRel);
  if (!fullPath.startsWith(__dirname)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(fullPath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(fullPath).pipe(res);
  });
});

function shutdown() {
  if (activePickerProc) {
    try {
      activePickerProc.kill();
    } catch {}
    activePickerProc = null;
  }
  stopCursorWatcher();
  cleanupTranscoded();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 400);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  const url = `http://127.0.0.1:${addr.port}/`;
  console.log(`ASCII Studio listening at ${url}`);

  if (noLaunch) return;

  if (BROWSER_BIN) {
    const profileDir = path.join(os.tmpdir(), 'ascii-studio-window-profile');
    const child = spawn(
      BROWSER_BIN,
      [
        `--app=${url}`,
        '--window-size=1180,760',
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
      ],
      { detached: false, stdio: 'ignore' }
    );
    child.on('exit', shutdown);
  } else {
    spawn('cmd', ['/c', 'start', '', url], { windowsHide: true, stdio: 'ignore' });
  }
});
