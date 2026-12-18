#!/usr/bin/env python3
"""supabase/schema.sql 에서 AWS(RDS PostgreSQL)용 스키마를 생성한다.

- Supabase 전용 부분(Storage 버킷·정책, PostgREST 알림)을 제거
- RDS 에는 anon/authenticated 역할이 없으므로 이름만 같은 빈 역할을 만들어 기존 GRANT/REVOKE 를 그대로 사용
- 파일 다운로드 권한 확인 함수(file_access)를 추가

    python3 aws/db/make_schema_aws.py      →  aws/lambda/schema.aws.sql
"""
import pathlib, re, sys

root = pathlib.Path(__file__).resolve().parents[2]
src = (root / "supabase" / "schema.sql").read_text(encoding="utf-8")

# 1) Storage 구간 제거 ( '파일 저장소 (Storage)' 머리글 ~ 파일 끝 )
mark = re.search(r"^-- -+ 파일 저장소 \(Storage\)", src, re.M)
if not mark:
    sys.exit("Storage 구간을 찾을 수 없습니다 (supabase/schema.sql 형식이 바뀌었는지 확인)")
body = src[: mark.start()].rstrip() + "\n"
body = body.replace("notify pgrst, 'reload schema';", "")
assert "storage." not in body and "pgrst" not in body, "Supabase 전용 구문이 남아 있습니다"

prelude = """-- =====================================================================
--  주식회사 채움 견적의뢰 — AWS(RDS PostgreSQL) 스키마  (자동 생성 파일: 직접 고치지 마세요)
--  생성: python3 aws/db/make_schema_aws.py   (원본: supabase/schema.sql)
-- =====================================================================
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
create schema if not exists extensions;

"""

extra = """
-- ---------------------------------------------------------------- AWS 전용: 파일 다운로드 권한 확인
-- 로그인한 업체 → 본인 회사의 파일만 / 관리자 → 전체. 통과하면 S3 임시 다운로드 주소를 발급합니다.
create or replace function public.file_access(p_token uuid, p_file_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare u public.app_users; r record;
begin
  u := public._auth(p_token);
  select f.file_path, f.file_name, s.company_id into r
    from public.site_files f join public.sites s on s.id = f.site_id
   where f.id = p_file_id;
  if not found then raise exception 'ERR:파일을 찾을 수 없습니다.'; end if;
  if u.role <> 'admin' and r.company_id is distinct from u.company_id then raise exception 'FORBIDDEN'; end if;
  return jsonb_build_object('file_path', r.file_path, 'file_name', r.file_name);
end $$;
revoke execute on function public.file_access(uuid, uuid) from public, anon, authenticated;
"""

out = root / "aws" / "lambda" / "schema.aws.sql"
out.write_text(prelude + body + extra, encoding="utf-8")
print(f"생성: {out.relative_to(root)}  ({out.stat().st_size:,} bytes)")
