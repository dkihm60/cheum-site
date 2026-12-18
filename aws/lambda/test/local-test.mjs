// Lambda 코드 시험 (AWS 계정 없이): 로컬 PostgreSQL 에 AWS용 스키마를 올려 API 흐름·권한·서명 주소를 확인
//   준비: PostgreSQL 이 떠 있고 DB 가 비어 있어야 합니다.
//   실행: DB_HOST=/tmp DB_PORT=5433 DB_USER=postgres DB_NAME=cheum_aws DB_SSL=false node test/local-test.mjs
import assert from 'node:assert/strict';

// S3 서명은 로컬 계산이라 임시 값으로 충분 (실제 S3 에는 접속하지 않음)
process.env.AWS_ACCESS_KEY_ID ||= 'AKIATESTTESTTESTTEST';
process.env.AWS_SECRET_ACCESS_KEY ||= 'testsecretkeytestsecretkeytestsecretkey00';
process.env.AWS_REGION ||= 'ap-northeast-2';
process.env.FILES_BUCKET ||= 'cheum-test-files';

const { api, dbinit } = await import('../src/index.mjs');
const { findOrphans } = await import('../src/cleanup.mjs');
const { closePool } = await import('../src/db.mjs');

let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m); };
const call = async (fn, body, method = 'POST') => {
  const r = await api({ requestContext: { http: { method } }, rawPath: '/rpc/' + fn, body: JSON.stringify(body ?? {}), isBase64Encoded: false });
  return { status: r.statusCode, json: r.body ? JSON.parse(r.body) : null };
};

// ---- DB 초기화 (2번 실행해도 안전, 관리자 비밀번호 지정)
const ADMIN_PW = 'Admin#Test2026';
let r = await dbinit({ adminPassword: ADMIN_PW });
ok(r.ok && r.adminPasswordSet, 'dbinit: 스키마 생성 + 관리자 비밀번호 설정');
r = await dbinit({});
ok(r.ok, 'dbinit 재실행(idempotent)');
let l = await call('login', { p_username: 'admin', p_password: '1234' });
ok(l.json.ok === false, '기본 비밀번호 1234 로는 로그인 불가(지정한 비밀번호로 교체됨)');
l = await call('login', { p_username: 'admin', p_password: ADMIN_PW });
ok(l.json.ok === true && l.json.role === 'admin', '관리자: 지정한 비밀번호로 로그인');
const adminTok = l.json.token;

// ---- 허용 목록 / 입력 검증
ok((await call('file_access', {})).status === 404, '내부 함수(file_access)는 외부에서 호출 불가');
ok((await call('_auth', {})).status === 404, '내부 함수(_auth)는 외부에서 호출 불가');
ok((await call('pg_sleep', { p_q: '1' })).status === 404, '목록에 없는 함수 호출 불가');
ok((await call('login', { p_username: 'a', p_password: 'b', evil: '1' })).status === 400, '정의되지 않은 인자 거부');
ok((await call('my_company', { p_token: "x'; drop table app_users;--" })).status === 400, 'UUID 아닌 토큰(SQL 삽입 시도) 거부');
const inj = await call('lookup_company', { p_q: "'; drop table companies;--" });
ok(inj.status === 200 && inj.json.items.length === 0, '삽입 시도 문자열은 단순 검색어로 처리(결과 없음), 테이블은 그대로');
ok((await call('lookup_company', { p_q: "그린' or '1'='1" })).json.items.length === 0, '따옴표 포함 검색어는 값으로만 처리(삽입 불가)');
ok((await call('login', {}, 'GET')).status === 405, 'GET 요청 거부');
ok((await api({ requestContext: { http: { method: 'POST' } }, rawPath: '/rpc/login', body: 'not json', isBase64Encoded: false })).statusCode === 400, '잘못된 JSON 거부');
ok((await api({ requestContext: { http: { method: 'POST' } }, rawPath: '/rpc/login', body: 'x'.repeat(600000), isBase64Encoded: false })).statusCode === 413, '과도하게 큰 요청 거부');
ok((await api({ requestContext: { http: { method: 'POST' } }, rawPath: '/admin', body: '{}', isBase64Encoded: false })).statusCode === 404, '정의되지 않은 경로 404');

// ---- 업체 등록·조회 (Supabase 때와 같은 응답 형식)
const reg = (name, biz, fileName, filePath) => call('register_company', { p: {
  name, biz_no: biz, address: '경기 안성시 보개면', phone: '031-821-0892', password: 'pw1234',
  sites: [{ site_name: name + ' 현장', manager: '임도교', contact: '010-8920-3655', files: [{ file_name: fileName, file_path: filePath, file_size: 100 }] }] } });
const A = await reg('다올에너지', '414-03-94858', '도면_A.pdf', 'aaaaaaaa-0000-4000-8000-000000000001/aaaa111122223333.pdf');
const B = await reg('한빛산업', '125-81-96240', '도면_B.dwg', 'bbbbbbbb-0000-4000-8000-000000000002/bbbb111122223333.dwg');
ok(A.status === 200 && A.json.ok && B.json.ok, '업체 2곳 신규등록');
ok((await call('register_company', { p: { name: 'x', biz_no: '414-03-94858', address: 'a', phone: '1', password: '1234', sites: [{ site_name: 's', manager: 'm', contact: 'c' }] } })).json.message.startsWith('ERR:'), '중복 사업자번호 → ERR: 메시지(화면이 그대로 표시)');
const lk = (await call('lookup_company', { p_q: '다올' })).json;
ok(lk.items.length === 1 && lk.items[0].phone.includes('****') && !JSON.stringify(lk).includes('도면_A'), '로그인 전 조회: 전화 가림·사업장/파일 비공개');
const la = (await call('company_login', { p_ref: lk.items[0].ref, p_password: 'pw1234' })).json;
const lb = (await call('login', { p_username: '1258196240', p_password: 'pw1234' })).json;
ok(la.ok && lb.ok, '업체 비밀번호 확인(로그인)');
const myA = (await call('my_company', { p_token: la.token })).json, myB = (await call('my_company', { p_token: lb.token })).json;
ok(myA.name === '다올에너지' && !JSON.stringify(myB).includes('도면_A'), '업체는 자기 회사 자료만 조회');
ok((await call('my_company', { p_token: '00000000-0000-4000-8000-000000000000' })).json.message === 'AUTH_REQUIRED', '로그인하지 않은 토큰 → AUTH_REQUIRED');
ok((await call('list_companies', { p_token: la.token })).json.message === 'FORBIDDEN', '업체는 전체 목록 조회 불가');
ok((await call('list_companies', { p_token: adminTok })).json.length === 2, '관리자는 전체 목록 조회');

// ---- 사업장 저장(업체: 본인 / 관리자: 지정 회사), 다른 회사 사업장 변조 시도
const siteA = myA.sites[0];
const sv = (await call('save_site', { p_token: la.token, p: { id: siteA.id, site_name: '수정된현장', manager: '임도교', contact: '010-0000-0000', files: siteA.files } })).json;
ok(sv.site_name === '수정된현장' && sv.files.length === 1, '업체: 사업장 저장 → 저장된 사업장·파일 반환');
await call('save_site', { p_token: lb.token, p: { id: siteA.id, site_name: '탈취', manager: 'x', contact: '1', files: [] } });
ok((await call('my_company', { p_token: la.token })).json.sites.find((s) => s.id === siteA.id).site_name === '수정된현장', '다른 업체가 사업장 ID 로 변조 시도 → A 자료 변경 안 됨');
ok((await call('delete_site', { p_token: lb.token, p_site_id: siteA.id })).json.ok === true && (await call('my_company', { p_token: la.token })).json.sites.some((s) => s.id === siteA.id), '다른 업체의 사업장 삭제 시도 → 삭제되지 않음');
const adm = (await call('save_site', { p_token: adminTok, p_company_id: myB.id, p: { site_name: '관리자추가', manager: 'k', contact: '010-1111-2222', files: [] } })).json;
ok(adm.site_name === '관리자추가', '관리자: 지정한 회사에 사업장 저장');

// ---- 파일: 업로드 서명 폼 / 다운로드 권한
let up = await call('file_upload_url', { name: '도면.dwg', size: 5 * 1048576, type: 'application/acad' });
ok(up.status === 200 && up.json.url.includes('cheum-test-files') && up.json.fields['Content-Type'] === 'application/acad' && /^[0-9a-f-]{36}\/[0-9a-f]{16}\.dwg$/.test(up.json.path), '업로드 서명 폼 발급(버킷·형식·무작위 경로)');
const policy = JSON.parse(Buffer.from(up.json.fields.Policy, 'base64').toString());
ok(JSON.stringify(policy.conditions).includes('content-length-range') && JSON.stringify(policy.conditions).includes('31457280'), '서명 정책에 최대 30MB 제한이 포함됨');
ok(up.json.fields.key.startsWith('files/' + up.json.path), '저장 위치 files/ 접두어');
ok((await call('file_upload_url', { name: 'virus.exe', size: 100 })).status === 400, '허용하지 않는 형식(exe) 거부');
ok((await call('file_upload_url', { name: 'big.pdf', size: 31 * 1048576 })).status === 400, '30MB 초과 거부');
ok((await call('file_upload_url', { name: 'zero.pdf', size: 0 })).status === 400, '빈 파일 거부');

const fileA = (await call('my_company', { p_token: la.token })).json.sites.flatMap((s) => s.files)[0] ?? null;
// 사업장이 삭제 시도 후 그대로이므로 A 의 파일 1개가 존재
ok(!!fileA, '시험용 A사 파일 존재');
let dl = await call('file_download_url', { p_token: la.token, p_file_id: fileA.id });
const u = new URL(dl.json.url);
ok(dl.status === 200 && u.searchParams.get('X-Amz-Signature') && u.searchParams.get('X-Amz-Expires') === '60' && u.searchParams.get('response-content-disposition').includes("filename*=UTF-8''%EB%8F%84%EB%A9%B4_A.pdf"), '본인 회사 파일 → 60초 서명 주소(원본 파일명 지정)');
ok((await call('file_download_url', { p_token: lb.token, p_file_id: fileA.id })).json.message === 'FORBIDDEN', '다른 회사 파일 다운로드 → FORBIDDEN');
ok((await call('file_download_url', { p_token: adminTok, p_file_id: fileA.id })).status === 200, '관리자는 모든 회사 파일 다운로드 가능');
ok((await call('file_download_url', { p_token: '00000000-0000-4000-8000-000000000000', p_file_id: fileA.id })).json.message === 'AUTH_REQUIRED', '로그인 없이 다운로드 → AUTH_REQUIRED');
ok((await call('file_download_url', { p_token: la.token, p_file_id: '00000000-0000-4000-8000-000000000009' })).status === 400, '없는 파일 → 오류');
ok((await call('file_download_url', { p_token: 'x', p_file_id: 'y' })).status === 400, '형식 오류 거부');

// ---- 고아 파일 정리 판정
const now = new Date('2026-12-18T00:00:00Z');
const objs = [
  { key: 'ref/1.pdf', lastModified: '2026-11-01T00:00:00Z' },      // 연결됨
  { key: 'old/2.pdf', lastModified: '2026-12-01T00:00:00Z' },      // 연결 안 됨 + 오래됨 → 삭제 대상
  { key: 'new/3.pdf', lastModified: '2026-12-17T00:00:00Z' },      // 연결 안 됨 + 최근(저장 전일 수 있음) → 유지
];
const orphans = findOrphans(objs, new Set(['ref/1.pdf']), now, 3);
ok(orphans.length === 1 && orphans[0] === 'old/2.pdf', '정리 대상 판정: 연결 안 됨 + 3일 경과 파일만 선택, 최근 업로드는 유지');

// ---- 로그인 잠금 (5회 실패)
for (let i = 0; i < 5; i++) await call('login', { p_username: '1258196240', p_password: 'bad' });
ok((await call('login', { p_username: '1258196240', p_password: 'pw1234' })).json.error === 'LOCKED', '5회 실패 → 잠금');

console.log(`\npass ${pass} fail ${fail}`);
await closePool();
process.exit(fail ? 1 : 0);
