# 주식회사 채움 — AWS 구축 안내서

> **상태: 준비만 되어 있고 AWS에는 올라가 있지 않습니다.**
> 이 폴더의 파일은 사용자가 아래 순서대로 **직접 실행할 때만** AWS 계정에 리소스를 만듭니다.
> 지금 운영 중인 사이트(GitHub Pages + Supabase, `main` 브랜치)는 이 작업과 무관하게 그대로 동작합니다.

## 1. 구성

```
 방문자 ─ HTTPS ─▶ CloudFront ─▶ S3 (홈페이지 파일, 비공개)
   │                 └ cheum56.com → www.cheum56.com 자동 이동
   │
   ├─ API 호출 ─▶ API Gateway(HTTP API) ─▶ Lambda ─▶ RDS PostgreSQL (업체·사업장·계정, 외부 비공개)
   │                                         └─ 서명된 임시 주소 발급
   └─ 파일 업로드·다운로드 ─────────────────────────▶ S3 (첨부파일, 비공개)
                                   Lambda(매일 03:30) ─ 어디에도 연결되지 않은 파일 정리
```

| 구성 요소 | AWS 서비스 | 하는 일 |
|---|---|---|
| 홈페이지 | S3 + CloudFront + ACM 인증서 | 화면 파일 제공, HTTPS, www 주소로 통일 |
| API | API Gateway + Lambda(Node.js 24) | 조회·로그인·저장·삭제 (현재 Supabase 함수와 동일한 규칙) |
| 데이터베이스 | RDS PostgreSQL 16 (`db.t4g.micro`) | 업체·사업장·사용자 DB. 인터넷에서 직접 접속 불가(VPC 내부) |
| 첨부파일 | 비공개 S3 | **로그인한 본인 회사·관리자에게만** 60초짜리 임시 주소를 발급 |
| 정리 작업 | EventBridge + Lambda | 삭제된 사업장의 파일·저장하지 않고 떠난 업로드를 S3에서 정리 |
| 보관 | CloudWatch Logs 30일, RDS 자동 백업 7일 | |

### Supabase 와 달라지는 점
- **첨부파일 접근 통제가 강화됩니다.** Supabase는 링크를 아는 사람이면 누구나 받을 수 있었지만, AWS 구성은 파일마다 권한을 확인하고 60초 임시 주소를 발급합니다(본인 회사 / 관리자만).
- 삭제한 사업장·파일의 원본이 S3에 남지 않습니다(정리 작업이 처리).
- Supabase 무료 요금제의 "7일 미접속 시 일시정지"가 없습니다.
- **DB는 새로 만듭니다.** 현재 Supabase에는 실사용 데이터가 없으므로 이전할 데이터가 없습니다. (시험으로 올린 업체·파일은 옮기지 않습니다.)

## 2. 예상 비용 (서울 리전, 대략)

| 항목 | 월 비용 |
|---|---|
| RDS `db.t4g.micro` + 20GB 저장 | 약 1.8~2.2만 원 |
| CloudFront / S3 / Lambda / API Gateway | 방문자가 적으면 수천 원 이내 (무료 사용량 포함) |
| Secrets Manager 1건 | 약 500원 |
| Route 53 호스팅 영역(선택) | 약 700원 |
| **합계** | **월 약 2.5~3.5만 원** |

- 위 금액은 환율·사용량에 따라 달라지는 **추정치**입니다. AWS 콘솔 **Billing → Budgets** 에서 월 예산(예: 5만 원)과 이메일 경보를 먼저 만들어 두세요.
- 가장 큰 항목은 RDS(항상 켜져 있는 데이터베이스)입니다. NAT 게이트웨이(월 약 5만 원)는 쓰지 않도록 설계했습니다.

## 3. 준비물
1. **AWS 계정**과 관리자 권한이 있는 IAM 사용자 (루트 계정은 평소 사용 금지, **MFA 설정 권장**)
2. 도메인 DNS 를 바꿀 수 있는 계정 (현재 가비아)
3. **AWS CloudShell** (콘솔 오른쪽 위 `>_` 아이콘, 리전은 **서울 ap-northeast-2**). 설치 없이 AWS CLI·Node.js 를 사용할 수 있습니다.

## 4. 구축 순서

### 4-1. 코드 내려받기 (CloudShell)
```bash
git clone --branch aws-ready https://github.com/dkihm60/cheum-site.git
cd cheum-site/aws
```

### 4-2. HTTPS 인증서 발급 (ACM) — 반드시 **미국 동부(버지니아 북부, us-east-1)**
CloudFront 인증서는 서울이 아니라 us-east-1 에서만 사용할 수 있습니다.
1. 콘솔 오른쪽 위 리전을 **us-east-1** 로 바꾸고 **Certificate Manager → 인증서 요청 → 퍼블릭 인증서**
2. 도메인 이름 2개: `cheum56.com`, `www.cheum56.com` / 검증 방법: **DNS 검증**
3. 인증서 상세 화면에 나오는 **CNAME 이름/값 2쌍**을 도메인 DNS 에 추가합니다.
   - 가비아: 호스트에는 이름(`_abc…` 부분만), 값에는 `_xyz….acm-validations.aws.` (끝의 점 포함), 타입 CNAME
4. 상태가 **발급됨**이 될 때까지 기다립니다(보통 수 분~30분). **ARN** 을 복사해 둡니다.
   `arn:aws:acm:us-east-1:123456789012:certificate/xxxxxxxx-...`

### 4-3. 배포 (CloudShell, 서울 리전)
```bash
CERT_ARN=arn:aws:acm:us-east-1:123456789012:certificate/xxxxxxxx-... ./deploy.sh
```
- 계정·리전을 보여 주고 **`yes` 를 입력해야** 진행합니다. 처음에는 RDS 생성 때문에 10~15분 걸립니다.
- 중간에 **관리자(admin) 로그인 비밀번호**를 정합니다(8자 이상). 기본값 `1234` 는 AWS 구성에서는 쓰지 않습니다.
- 인증서 없이 먼저 시험하려면 `CERT_ARN` 없이 `./deploy.sh` 를 실행합니다(시험 모드: `https://xxxx.cloudfront.net` 주소로만 접속). 나중에 `CERT_ARN=… ./deploy.sh` (`SKIP_DB_INIT=1` 추가)로 도메인을 연결할 수 있습니다.
- Route 53 을 쓰는 경우 `HOSTED_ZONE_ID=Z…` 도 함께 지정합니다(4-5 참고). 오류·용량 경보를 받으려면 `ALARM_EMAIL=you@example.com`.

스크립트가 하는 일: ① DB 스키마 파일 생성 ② Lambda 빌드 ③ 스택 생성(네트워크·RDS·S3·CloudFront·API·Lambda·로그·경보) ④ DB 초기화와 관리자 비밀번호 설정 ⑤ 홈페이지 업로드 + 캐시 갱신.

### 4-4. 시험 (도메인을 바꾸기 전)
배포가 끝나면 출력되는 `https://xxxx.cloudfront.net` 주소로 먼저 확인합니다. (이때 `cheum56.com` 은 아직 GitHub Pages 에 연결된 상태입니다.)
- `…/admin.html` 에서 `admin` + 정한 비밀번호로 로그인 → **비밀번호 변경**
- `…/quote.html` 에서 신규등록 → 사업장 저장 → 파일 여러 개 업로드 → 다운로드 → 관리자 화면에서 조회

### 4-5. 도메인 연결 (실제 전환)
**방법 A. Route 53 사용 (권장 — 루트 주소 cheum56.com 도 HTTPS 로 연결됨)**
1. Route 53 → 호스팅 영역 생성 → 도메인 `cheum56.com`. 만들어진 **네임서버 4개**를 메모합니다.
2. ⚠ **현재 가비아 DNS 에 있는 다른 레코드(메일 MX, SPF/TXT 등)를 Route 53 에 똑같이 만들어 둡니다.** 빠뜨리면 전환 후 메일이 끊길 수 있습니다. (가비아 DNS 설정 화면에서 전체 레코드를 먼저 캡처해 두세요.)
3. 4-2 의 인증서 검증용 CNAME 2개도 Route 53 에 그대로 추가합니다.
4. 호스팅 영역 ID(`Z…`)로 재배포: `CERT_ARN=… HOSTED_ZONE_ID=Z… SKIP_DB_INIT=1 ./deploy.sh` → 루트·www 레코드가 자동으로 CloudFront 에 연결됩니다.
5. 가비아 → 도메인 관리 → **네임서버 변경**을 Route 53 의 4개로 바꿉니다. (전파 수 분~수 시간)

**방법 B. 가비아 DNS 유지**
- `www` 를 **CNAME → `xxxx.cloudfront.net`**(출력값 `DistributionDomain`)으로 바꾸면 `https://www.cheum56.com` 은 동작합니다.
- 루트 주소 `cheum56.com` 은 CloudFront 로 직접 연결할 수 없습니다(가비아가 루트 CNAME/ALIAS 미지원). 가비아 "포워딩"은 HTTPS 를 지원하지 않아 `https://cheum56.com` 접속은 오류가 납니다. **그래서 권장하지 않습니다.**

### 4-6. 되돌리기 (문제가 생기면)
- 전환 **전에** 현재 DNS 값을 기록해 두세요: A 레코드 4개 `185.199.108.153` ~ `185.199.111.153`, CNAME `www → dkihm60.github.io.`
- 방법 A: 가비아 네임서버를 원래 값으로 되돌립니다. 방법 B: `www` CNAME 을 원래 값으로 되돌립니다.
- 되돌려도 GitHub Pages(`main`)는 그대로 살아 있으므로 서비스가 즉시 복구됩니다. (전환 후 최소 1~2주는 GitHub Pages 를 유지하세요.)

## 5. 확인 목록 (전환 후)

| 확인 | 기대 결과 |
|---|---|
| `https://cheum56.com` | `https://www.cheum56.com` 으로 이동 |
| 주소창 자물쇠 | 인증서 정상 |
| `/quote.html` 신규등록 → 편집 화면 | 사업장 저장, 파일 여러 개 업로드 |
| 파일 `다운로드` 버튼 | 원본 파일명으로 저장 |
| 다른 회사 계정으로 같은 파일 요청 | 권한 없음 (보이지도 않음) |
| `/admin.html` | 로그인 후 전체 업체 조회, 모든 파일 다운로드 |
| 새로고침(F5) | 로그인 화면으로 돌아감 |
| CloudWatch Logs `/aws/lambda/…ApiFunction…` | 오류 없음 |

## 6. 운영

| 작업 | 방법 |
|---|---|
| 화면·이미지 수정 반영 | 저장소 수정 후 `aws-ready`(또는 병합한 브랜치)를 pull → `cd aws && ./deploy-site.sh` |
| API·DB 로직 수정 반영 | `SKIP_DB_INIT=1 ./deploy.sh` 로 Lambda 갱신. DB 함수가 바뀐 경우 `aws lambda invoke --function-name <DbInitFunctionName> --cli-binary-format raw-in-base64-out --payload '{}' out.json` (여러 번 실행해도 안전, 관리자 비밀번호는 바뀌지 않음) |
| 관리자 비밀번호 변경 | 관리자 화면 → 비밀번호 변경 |
| 고아 파일 정리 켜기 | 처음 며칠은 **로그만** 남깁니다. CloudWatch 로그(`…CleanupFunction…`)에서 `orphans` 개수가 정상인지 본 뒤 `CLEANUP_DRY_RUN=false SKIP_DB_INIT=1 ./deploy.sh` |
| 백업 | RDS 자동 백업 7일 + 스택 삭제 시 마지막 스냅샷 보관. 중요한 변경 전에는 RDS 콘솔에서 수동 스냅샷 |
| 비용 확인 | Billing → Cost Explorer / Budgets |
| 오류 알림 | `ALARM_EMAIL` 을 지정하면 API 오류(5분 5회)·DB 여유 공간(3GB 미만) 경보 메일 발송 |

## 7. 보안 요약
- DB 는 외부 공개 없음(VPC 내부, Lambda 보안 그룹에서 오는 5432 만 허용), 저장소 암호화, 자동 백업, 삭제 보호.
- 두 S3 버킷은 모두 퍼블릭 접근 차단. 홈페이지는 CloudFront 만 읽을 수 있고, 첨부파일은 서명된 임시 주소로만 접근.
- 업로드 서명에는 **파일당 최대 30MB·형식(pdf, 이미지, hwp, doc, xls, dwg 등)** 제한이 포함됩니다.
- API 는 허용 목록의 함수만 호출 가능, 모든 값은 매개변수로 전달(SQL 삽입 불가), 초당 호출 수 제한(API Gateway).
- 권한(로그인 토큰, 업체/관리자 구분, 로그인 5회 실패 잠금)은 DB 함수가 판단합니다. 시험에서 다른 회사의 사업장 수정·삭제·파일 다운로드 시도가 모두 거부됨을 확인했습니다.
- DB 비밀번호는 Secrets Manager 가 생성하며 Lambda 환경 변수로 전달됩니다(Lambda 설정을 볼 수 있는 IAM 사용자는 볼 수 있으므로 관리자 권한을 최소 인원에게만 부여하세요).
- 신규등록은 공개 기능이라 스팸 등록이 생길 수 있습니다. 필요하면 AWS WAF(월 비용 발생) 또는 캡차를 추가하세요.

## 8. 삭제(정리)
1. RDS 삭제 보호 해제: 콘솔 → RDS → `cheum…` → 수정 → 삭제 보호 해제
2. `aws cloudformation delete-stack --stack-name cheum` (RDS 는 마지막 스냅샷이 남습니다)
3. 두 S3 버킷(`SiteBucket`, `FilesBucket`)은 데이터 보호를 위해 자동 삭제되지 않습니다. 비우고 직접 삭제하세요.
4. Route 53 호스팅 영역, us-east-1 의 ACM 인증서, RDS 스냅샷도 필요 없으면 삭제하세요.

## 9. 파일 구성

| 경로 | 내용 |
|---|---|
| `template.yaml` | 인프라 전체(CloudFormation/SAM). `cfn-lint` 검사 통과 |
| `deploy.sh` | 인프라 배포 + DB 초기화 + 홈페이지 업로드 |
| `deploy-site.sh` | 홈페이지만 다시 업로드 |
| `lambda/src/` | API 코드 (`index.mjs` 진입점, `rpc.mjs` 허용 목록, `storage.mjs` S3, `cleanup.mjs`, `local-server.mjs` 로컬 시험용) |
| `lambda/schema.aws.sql` | RDS 용 DB 스키마 (**자동 생성** — `python3 db/make_schema_aws.py`) |
| `lambda/test/local-test.mjs` | API·권한·서명 주소 시험 (AWS 계정 불필요) |
| `../assets/quote-config.aws.example.js` | 화면의 AWS 설정 예시 (`deploy-site.sh` 가 자동 생성하므로 직접 만들 필요 없음) |

## 10. 개발자용: 로컬 시험 (AWS 계정 없이)
PostgreSQL 이 필요합니다.
```bash
cd aws/lambda && npm install
createdb cheum_aws
DB_HOST=localhost DB_USER=postgres DB_NAME=cheum_aws DB_SSL=false npm test          # API·권한·서명 주소 42개 항목
# 화면까지 한 번에 확인 (S3 대신 로컬 폴더 사용)
DB_HOST=localhost DB_USER=postgres DB_NAME=cheum_aws DB_SSL=false PORT=8765 \
  LOCAL_FILES_DIR=/tmp/cheum-files node src/local-server.mjs      # http://127.0.0.1:8765
```
> `schema.sql`(Supabase)을 고쳤다면 `python3 aws/db/make_schema_aws.py` 로 `schema.aws.sql` 을 다시 만드세요.
