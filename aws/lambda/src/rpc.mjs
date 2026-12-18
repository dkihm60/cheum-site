// 화면이 호출하는 DB 함수 목록(허용 목록)과 호출 로직.
// - 함수 이름·인자 이름·타입은 모두 아래 목록에 있는 것만 허용 → SQL 삽입 불가
// - 값은 전부 매개변수($1…)로 전달
// - 권한 판단(로그인 토큰, 관리자/업체 구분, 잠금)은 DB 함수가 수행 (Supabase 때와 동일한 로직)

export const RPC = {
  login:                [['p_username', 'text'], ['p_password', 'text']],
  logout:               [['p_token', 'uuid']],
  lookup_company:       [['p_q', 'text']],
  company_login:        [['p_ref', 'uuid'], ['p_password', 'text']],
  register_company:     [['p', 'jsonb']],
  my_company:           [['p_token', 'uuid']],
  save_company:         [['p_token', 'uuid'], ['p', 'jsonb']],
  save_site:            [['p_token', 'uuid'], ['p', 'jsonb'], ['p_company_id', 'uuid']],
  delete_company:       [['p_token', 'uuid'], ['p_id', 'uuid']],
  delete_site:          [['p_token', 'uuid'], ['p_site_id', 'uuid']],
  list_companies:       [['p_token', 'uuid']],
  list_users:           [['p_token', 'uuid']],
  save_user:            [['p_token', 'uuid'], ['p', 'jsonb']],
  delete_user:          [['p_token', 'uuid'], ['p_id', 'uuid']],
  change_password:      [['p_token', 'uuid'], ['p_old', 'text'], ['p_new', 'text']],
  set_company_password: [['p_token', 'uuid'], ['p_new', 'text'], ['p_company_id', 'uuid']],
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TEXT = 4000;

export class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}
const bad = () => new HttpError(400, 'ERR:요청 값이 올바르지 않습니다.');

function coerce(type, v) {
  if (v === null || v === undefined) return null;
  if (type === 'uuid') { if (typeof v !== 'string' || !UUID.test(v)) throw bad(); return v; }
  if (type === 'text') { if (typeof v !== 'string' || v.length > MAX_TEXT) throw bad(); return v; }
  if (type === 'jsonb') { if (typeof v !== 'object') throw bad(); return JSON.stringify(v); }
  throw bad();
}

export async function callRpc(pool, fn, args) {
  const spec = Object.prototype.hasOwnProperty.call(RPC, fn) ? RPC[fn] : null;
  if (!spec) throw new HttpError(404, 'Could not find the function', 'PGRST202');
  if (args === null || typeof args !== 'object' || Array.isArray(args)) throw bad();
  const names = spec.map((s) => s[0]);
  for (const k of Object.keys(args)) if (!names.includes(k)) throw bad();

  const named = [], values = [];
  for (const [name, type] of spec) {
    if (!(name in args)) continue;                       // 생략한 인자는 DB 함수의 기본값 사용
    values.push(coerce(type, args[name]));
    named.push(`${name} => $${values.length}::${type}`);
  }
  try {
    const r = await pool.query(`select public.${fn}(${named.join(', ')}) as r`, values);
    return r.rows[0].r;
  } catch (e) {
    throw mapDbError(e);
  }
}

/** DB 오류 → 화면이 이해하는 오류(예: ERR:…, AUTH_REQUIRED, FORBIDDEN)로 변환. 내부 정보는 숨김 */
export function mapDbError(e) {
  if (e instanceof HttpError) return e;
  if (e && e.code === 'P0001' && typeof e.message === 'string') return new HttpError(400, e.message);   // raise exception
  if (e && ['22P02', '22023', '22003'].includes(e.code)) return bad();                                      // 형식 오류
  console.error('db error', e && e.code, e && e.message);
  return new HttpError(500, 'SERVER_ERROR');
}
