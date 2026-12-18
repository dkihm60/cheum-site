// 주식회사 채움 견적의뢰 API — AWS Lambda (API Gateway HTTP API 연동)
//
//  POST /rpc/<함수>            DB 함수 호출 (login, save_site … : rpc.mjs 의 허용 목록만)
//  POST /rpc/file_upload_url   첨부파일 업로드용 서명 폼 발급   (S3로 브라우저가 직접 업로드)
//  POST /rpc/file_download_url 첨부파일 다운로드 임시 주소 발급 (본인 회사/관리자만)
//
// 화면 쪽 호출 방식은 Supabase(PostgREST)와 동일: 본문=JSON 인자, 응답=JSON, 오류={message}
import fs from 'node:fs';
import { randomUUID, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { getPool } from './db.mjs';
import { callRpc, HttpError, mapDbError } from './rpc.mjs';
import { createStorage } from './storage.mjs';
import { findOrphans } from './cleanup.mjs';

export const EXT_OK = ['pdf', 'jpg', 'jpeg', 'png', 'gif', 'zip', 'xls', 'xlsx', 'doc', 'docx', 'hwp', 'hwpx', 'ppt', 'pptx', 'dwg', 'dxf', 'txt'];
export const MAX_BYTES = Number(process.env.MAX_FILE_MB || 30) * 1024 * 1024;
const MAX_BODY = 512 * 1024; // JSON 본문 상한 (파일 자체는 S3로 직접 올라가므로 여기 오지 않음)

const json = (status, body) => ({
  statusCode: status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  body: JSON.stringify(body === undefined ? null : body),
});

let storage = null;
const getStorage = () => (storage ||= createStorage());

function parseBody(event) {
  let raw = event.body || '';
  if (event.isBase64Encoded) raw = Buffer.from(raw, 'base64').toString('utf8');
  if (raw.length > MAX_BODY) throw new HttpError(413, 'ERR:요청이 너무 큽니다.');
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new HttpError(400, 'ERR:요청 값이 올바르지 않습니다.'); }
}

const extOf = (n) => { const m = /\.([A-Za-z0-9]{1,5})$/.exec(n || ''); return m ? m[1].toLowerCase() : ''; };

/** 업로드용 서명 폼 발급. 신규등록(로그인 전)에서도 쓰이므로 형식·크기만 제한한다. */
async function fileUploadUrl(body) {
  const ext = extOf(body.name);
  const size = Number(body.size);
  if (!EXT_OK.includes(ext)) throw new HttpError(400, 'ERR:첨부할 수 없는 파일 형식입니다.');
  if (!Number.isFinite(size) || size < 1 || size > MAX_BYTES) throw new HttpError(400, `ERR:파일 크기는 ${Math.round(MAX_BYTES / 1048576)}MB 이하만 가능합니다.`);
  const contentType = typeof body.type === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(body.type) ? body.type : 'application/octet-stream';
  const key = `${randomUUID()}/${randomBytes(8).toString('hex')}.${ext}`;       // 추측 불가능한 경로 (DB의 file_path 형식과 동일)
  const { url, fields } = await getStorage().presignUpload({ key, contentType, maxBytes: MAX_BYTES });
  return { url, fields, path: key, contentType };
}

/** 다운로드 임시 주소 발급: DB 함수(file_access)가 로그인한 업체=본인 회사 파일, 관리자=전체 만 허용 */
async function fileDownloadUrl(pool, body) {
  if (typeof body.p_token !== 'string' || typeof body.p_file_id !== 'string') throw new HttpError(400, 'ERR:요청 값이 올바르지 않습니다.');
  let info;
  try {
    const r = await pool.query('select public.file_access($1::uuid, $2::uuid) as r', [body.p_token, body.p_file_id]);
    info = r.rows[0].r;
  } catch (e) { throw mapDbError(e); }
  const url = await getStorage().presignDownload({ key: info.file_path, name: info.file_name });
  return { url, file_name: info.file_name };
}

/** API Gateway(HTTP API v2) 진입점 */
export async function api(event) {
  try {
    const method = event.requestContext?.http?.method || event.httpMethod;
    const rawPath = event.rawPath || event.path || '';
    if (method === 'OPTIONS') return { statusCode: 204, headers: {}, body: '' };       // (CORS는 API Gateway 설정이 처리)
    const m = /^\/rpc\/([a-z_]+)$/.exec(rawPath);
    if (!m) return json(404, { message: 'Not found' });
    if (method !== 'POST') return json(405, { message: 'Method not allowed' });

    const fn = m[1], body = parseBody(event), pool = getPool();
    if (fn === 'file_upload_url') return json(200, await fileUploadUrl(body));
    if (fn === 'file_download_url') return json(200, await fileDownloadUrl(pool, body));
    return json(200, await callRpc(pool, fn, body));
  } catch (e) {
    const err = e instanceof HttpError ? e : mapDbError(e);
    const out = { message: err.message };
    if (err.code) out.code = err.code;
    return json(err.status || 500, out);
  }
}

/** DB 초기화(1회): 테이블·함수·기본 관리자 생성. 인터넷에 공개되지 않고 `aws lambda invoke` 로만 실행합니다.
 *  event.adminPassword 가 있으면 기본 관리자(admin)의 비밀번호를 그 값으로 설정합니다(8자 이상). */
export async function dbinit(event = {}) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sql = fs.readFileSync(path.join(here, '..', 'schema.aws.sql'), 'utf8');
  const pool = getPool();
  await pool.query(sql);
  let adminPasswordSet = false;
  if (typeof event.adminPassword === 'string') {
    if (event.adminPassword.length < 8) throw new Error('adminPassword 는 8자 이상이어야 합니다.');
    await pool.query("update public.app_users set pass_hash = extensions.crypt($1, extensions.gen_salt('bf')) where username = 'admin' and role = 'admin'", [event.adminPassword]);
    adminPasswordSet = true;
  }
  return { ok: true, adminPasswordSet };
}

/** 매일 1회(EventBridge): DB 어디에도 연결되지 않은 첨부파일(삭제된 사업장·저장하지 않고 떠난 업로드)을 S3에서 정리.
 *  DRY_RUN=true(기본)이면 삭제하지 않고 로그만 남깁니다. */
export async function cleanup() {
  const dryRun = (process.env.CLEANUP_DRY_RUN ?? 'true') !== 'false';
  const days = Number(process.env.ORPHAN_DAYS || 3);
  const pool = getPool(), st = getStorage();
  const objects = await st.list();
  const ref = await pool.query('select file_path from public.site_files');
  const orphans = findOrphans(objects, new Set(ref.rows.map((r) => r.file_path)), new Date(), days);
  console.log(JSON.stringify({ scanned: objects.length, orphans: orphans.length, dryRun, sample: orphans.slice(0, 10) }));
  if (!dryRun && orphans.length) await st.deleteMany(orphans);
  return { scanned: objects.length, orphans: orphans.length, deleted: dryRun ? 0 : orphans.length, dryRun };
}
