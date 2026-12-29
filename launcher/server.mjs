#!/usr/bin/env node
/**
 * Super Hero New York — Native PC & Meta Quest 3S Local HTTP Server
 * Zero-dependency ES module serving ../dist over HTTP on 0.0.0.0:4173..4185.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_DIR = path.resolve(__dirname, '..', 'dist');
const REAL_DIST_DIR = fs.existsSync(DIST_DIR) ? fs.realpathSync(DIST_DIR) : DIST_DIR;

const HOST = '0.0.0.0';
const PORT_START = 4173;
const PORT_END = 4185;

// Parse optional CLI flags: --port=<n>, --port-file=<path>
let requestedPort = null;
let portFilePath = null;
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith('--port=')) {
    const parsed = Number.parseInt(arg.slice('--port='.length), 10);
    if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) {
      requestedPort = parsed;
    }
  } else if (arg.startsWith('--port-file=')) {
    portFilePath = arg.slice('--port-file='.length);
  }
}

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.wasm': 'application/wasm',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
});

function isLoopbackAddress(addr) {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function getLanIpv4Addresses() {
  const result = [];
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info && info.family === 'IPv4' && !info.internal) {
        result.push(info.address);
      }
    }
  }
  return result;
}

function isPathInsideDir(baseDir, candidatePath) {
  const rel = path.relative(baseDir, candidatePath);
  if (!rel) return true;
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  return true;
}

function resolveDistFile(rawUrlPath) {
  // Reject raw backslash / encoded traversal early
  if (rawUrlPath.includes('\\') || /%5c/i.test(rawUrlPath) || /%00/.test(rawUrlPath)) {
    return { status: 400 };
  }

  let decoded;
  try {
    decoded = decodeURIComponent(rawUrlPath);
  } catch {
    return { status: 400 };
  }

  if (decoded.includes('\0') || decoded.includes('\\')) {
    return { status: 400 };
  }

  // Block explicit traversal segments before path resolution
  const segments = decoded.split('/');
  for (const seg of segments) {
    if (seg === '..') {
      return { status: 403 };
    }
  }

  const relativePath = decoded.replace(/^\/+/, '');
  let targetPath = path.resolve(DIST_DIR, relativePath || 'index.html');

  if (!isPathInsideDir(DIST_DIR, targetPath)) {
    return { status: 403 };
  }

  let stat;
  try {
    stat = fs.statSync(targetPath);
  } catch {
    return { status: 404 };
  }

  if (stat.isDirectory()) {
    targetPath = path.join(targetPath, 'index.html');
    if (!isPathInsideDir(DIST_DIR, targetPath)) {
      return { status: 403 };
    }
    try {
      stat = fs.statSync(targetPath);
    } catch {
      return { status: 404 };
    }
  }

  if (!stat.isFile()) {
    return { status: 404 };
  }

  // Symlink escape defense
  try {
    const realTarget = fs.realpathSync(targetPath);
    if (!isPathInsideDir(REAL_DIST_DIR, realTarget)) {
      return { status: 403 };
    }
  } catch {
    return { status: 404 };
  }

  return { status: 200, filePath: targetPath, stat };
}

let server = null;
let shuttingDown = false;

function gracefulShutdown(reason = 'shutdown') {
  if (shuttingDown) return;
  shuttingDown = true;
  if (portFilePath) {
    try {
      if (fs.existsSync(portFilePath)) fs.unlinkSync(portFilePath);
    } catch {
      // ignore cleanup error
    }
  }
  const forceTimer = setTimeout(() => process.exit(0), 1500);
  forceTimer.unref();
  if (server) {
    server.close(() => {
      process.exit(0);
    });
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
  } else {
    process.exit(0);
  }
  void reason;
}

function createServer() {
  return http.createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const rawUrl = req.url || '/';
    const rawPathOnly = rawUrl.split('?')[0].split('#')[0];
    if (/(?:^|\/)\.\.(?:\/|$)/.test(rawPathOnly) || rawPathOnly.includes('\\') || /%5c/i.test(rawPathOnly)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(method === 'HEAD' ? undefined : 'Forbidden');
      return;
    }
    let pathname;
    try {
      const parsed = new URL(rawUrl, 'http://127.0.0.1');
      pathname = parsed.pathname;
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    // Health check endpoint
    if (pathname === '/__health') {
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-App': 'super-hero-new-york',
      });
      res.end(method === 'HEAD' ? undefined : 'ok');
      return;
    }

    // Localhost-only graceful shutdown endpoint
    if (pathname === '/__shutdown') {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }
      if (method !== 'POST') {
        res.writeHead(405, {
          'Content-Type': 'text/plain; charset=utf-8',
          Allow: 'POST',
        });
        res.end('Method Not Allowed');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end('shutting down', () => {
        setImmediate(() => gracefulShutdown('http-shutdown'));
      });
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, {
        'Content-Type': 'text/plain; charset=utf-8',
        Allow: 'GET, HEAD',
      });
      res.end('Method Not Allowed');
      return;
    }

    const resolved = resolveDistFile(pathname);
    if (resolved.status !== 200) {
      const msg =
        resolved.status === 400
          ? 'Bad Request'
          : resolved.status === 403
            ? 'Forbidden'
            : 'Not Found';
      res.writeHead(resolved.status, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(method === 'HEAD' ? undefined : msg);
      return;
    }

    const { filePath, stat } = resolved;
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const isHtml = ext === '.html' || ext === '.htm';
    const cacheControl = isHtml ? 'no-cache' : 'public, max-age=3600';

    const commonHeaders = {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
    };

    // Support byte-range requests (useful for MP3 audio and large binary world/GLB assets)
    const rangeHeader = req.headers.range;
    if (rangeHeader && stat.size > 0) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (match) {
        let start = match[1] ? Number.parseInt(match[1], 10) : 0;
        let end = match[2] ? Number.parseInt(match[2], 10) : stat.size - 1;
        if (!match[1] && match[2]) {
          // suffix range bytes=-N
          const suffixLen = Number.parseInt(match[2], 10);
          start = Math.max(0, stat.size - suffixLen);
          end = stat.size - 1;
        }
        if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= stat.size) {
          res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
          res.end();
          return;
        }
        end = Math.min(end, stat.size - 1);
        const chunkLen = end - start + 1;
        res.writeHead(206, {
          ...commonHeaders,
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Content-Length': String(chunkLen),
        });
        if (method === 'HEAD') {
          res.end();
          return;
        }
        const stream = fs.createReadStream(filePath, { start, end });
        stream.on('error', () => {
          if (!res.headersSent) res.writeHead(500);
          res.end();
        });
        stream.pipe(res);
        return;
      }
    }

    res.writeHead(200, {
      ...commonHeaders,
      'Content-Length': String(stat.size),
    });

    if (method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
  });
}

function tryListen(ports, index = 0) {
  if (index >= ports.length) {
    console.error(`ERROR: All ports ${ports[0]}..${ports[ports.length - 1]} are in use.`);
    process.exit(1);
  }
  const port = ports[index];
  const candidate = createServer();

  candidate.once('error', (err) => {
    if (err && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) {
      tryListen(ports, index + 1);
    } else {
      console.error('Server error:', err);
      process.exit(1);
    }
  });

  candidate.listen(port, HOST, () => {
    server = candidate;
    if (portFilePath) {
      try {
        fs.writeFileSync(portFilePath, String(port), 'utf8');
      } catch (err) {
        console.error('Warning: failed to write port file:', err.message);
      }
    }
    console.log(`READY http://127.0.0.1:${port}`);
    const lanIps = getLanIpv4Addresses();
    if (lanIps.length > 0) {
      for (const ip of lanIps) {
        console.log(`LAN   http://${ip}:${port} (Meta Quest 3S / Wi-Fi)`);
      }
    } else {
      console.log(`LAN   http://localhost:${port}`);
    }
    console.log(`SERVE ${DIST_DIR}`);
  });
}

if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
  console.error(`ERROR: Missing build output at ${path.join(DIST_DIR, 'index.html')}. Run "npm run build" first.`);
  process.exit(1);
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

const portsToTry = requestedPort
  ? [requestedPort]
  : Array.from({ length: PORT_END - PORT_START + 1 }, (_, i) => PORT_START + i);

tryListen(portsToTry);
