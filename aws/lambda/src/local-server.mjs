// 개발·시험 전용 로컬 서버 (AWS 없이 Lambda 코드 + PostgreSQL + 정적 사이트를 한 번에 확인)
//   · /rpc/*            → Lambda 핸들러(api)를 그대로 호출 (API Gateway 이벤트 형식으로 변환)
//   · /_local/upload    → S3 업로드 흉내 (서명 폼 POST)
//   · /_local/download  → S3 다운로드 흉내
//   · 그 외             → 저장소 루트의 정적 파일 (홈페이지)
// 사용: DB_HOST=... DB_USER=... LOCAL_FILES_DIR=/tmp/files node src/local-server.mjs
// ※ 운영(AWS)에서는 사용하지 않습니다.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { api, MAX_BYTES } from './index.mjs';
import { createStorage, attachment } from './storage.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.env.SITE_ROOT || path.join(here, '..', '..', '..'));
const PORT = Number(process.env.PORT || 8787);
process.env.LOCAL_FILES_DIR ||= path.join(process.env.TMPDIR || '/tmp', 'cheum-local-files');
process.env.LOCAL_BASE_URL ||= `http://127.0.0.1:${PORT}`;
const store = createStorage();

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' };

const readBody = (req) => new Promise((res, rej) => { const b = []; req.on('data', (c) => b.push(c)); req.on('end', () => res(Buffer.concat(b).toString('utf8'))); req.on('error', rej); });
const send = (res, status, headers, body) => { res.writeHead(status, { ...cors, ...headers }); res.end(body); };

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    if (req.method === 'OPTIONS') return send(res, 204, {}, '');

    if (u.pathname.startsWith('/rpc/')) {
      const r = await api({ requestContext: { http: { method: req.method } }, rawPath: u.pathname, body: await readBody(req), isBase64Encoded: false });
      return send(res, r.statusCode, r.headers, r.body);
    }
    if (u.pathname === '/_local/upload' && req.method === 'POST') {          // S3 서명 폼 업로드 흉내
      const fd = await new Request('http://x/', { method: 'POST', headers: req.headers, body: Readable.toWeb(req), duplex: 'half' }).formData();
      const key = String(fd.get('key') || ''), file = fd.get('file');
      if (!key || !file || file.size < 1 || file.size > MAX_BYTES) return send(res, 400, {}, 'EntityTooLarge');
      const p = store.file(key);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, Buffer.from(await file.arrayBuffer()));
      return send(res, 204, {}, '');
    }
    if (u.pathname === '/_local/download') {                                   // S3 임시 다운로드 주소 흉내
      const p = store.file(u.searchParams.get('key') || '');
      if (!fs.existsSync(p)) return send(res, 404, {}, 'NoSuchKey');
      return send(res, 200, { 'content-type': 'application/octet-stream', 'content-disposition': attachment(u.searchParams.get('name') || 'download') }, fs.readFileSync(p));
    }
    if (u.pathname === '/assets/quote-config.js' && process.env.LOCAL_CONFIG !== 'off') {   // 시험용: 이 서버를 API 로 사용
      return send(res, 200, { 'content-type': TYPES['.js'] }, `window.CHEUM_API={provider:'aws',url:location.origin};`);
    }
    // 정적 파일(홈페이지)
    let rel = decodeURIComponent(u.pathname); if (rel.endsWith('/')) rel += 'index.html';
    const f = path.resolve(ROOT, '.' + rel);
    if (!f.startsWith(ROOT + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return send(res, 404, { 'content-type': 'text/plain' }, 'Not found');
    return send(res, 200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }, fs.readFileSync(f));
  } catch (e) {
    console.error(e);
    send(res, 500, { 'content-type': 'application/json' }, JSON.stringify({ message: 'SERVER_ERROR' }));
  }
}).listen(PORT, '127.0.0.1', () => console.log(`local server http://127.0.0.1:${PORT}  (site root: ${ROOT})`));
