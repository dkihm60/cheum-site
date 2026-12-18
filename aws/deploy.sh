#!/usr/bin/env bash
# 주식회사 채움 — AWS 전체 배포 (인프라 + DB 초기화 + 홈페이지)
#
#   ※ 이 스크립트는 "사용자가" AWS CloudShell 또는 AWS CLI 가 설정된 PC 에서 직접 실행합니다.
#   ※ 실행하면 사용자의 AWS 계정에 리소스가 만들어지고 요금이 발생합니다. (월 약 3만 원 안팎, aws/README.md 참고)
#
# 사용 예)
#   cd aws
#   CERT_ARN=arn:aws:acm:us-east-1:123456789012:certificate/xxxx ./deploy.sh
#
# 환경 변수(모두 선택)
#   STACK_NAME       스택 이름 (기본 cheum)
#   AWS_REGION       리전 (기본 ap-northeast-2 = 서울)
#   CERT_ARN         us-east-1 의 ACM 인증서 ARN. 없으면 CloudFront 기본 주소로만 접속하는 시험 모드
#   HOSTED_ZONE_ID   Route 53 호스팅 영역 ID (가비아 DNS 를 쓰면 비움)
#   ALARM_EMAIL      오류·용량 경보 이메일
#   CLEANUP_DRY_RUN  true(기본)=고아 파일 정리를 로그만 남김 / false=실제 삭제
#   SKIP_DB_INIT=1   DB 초기화 단계를 건너뜀(재배포 시)
set -euo pipefail
cd "$(dirname "$0")"

STACK_NAME="${STACK_NAME:-cheum}"
AWS_REGION="${AWS_REGION:-ap-northeast-2}"
export AWS_REGION AWS_DEFAULT_REGION="$AWS_REGION"
CERT_ARN="${CERT_ARN:-}"
HOSTED_ZONE_ID="${HOSTED_ZONE_ID:-}"
ALARM_EMAIL="${ALARM_EMAIL:-}"

say()  { printf '\n\033[1;34m▶ %s\033[0m\n' "$*"; }
fail() { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || fail "'$1' 가 필요합니다. ($2)"; }

need aws     "AWS CLI — CloudShell 에는 기본 설치되어 있습니다"
need python3 "Python 3"
need node    "Node.js 22 이상"
need npm     "npm"
if ! command -v sam >/dev/null 2>&1; then
  say "AWS SAM CLI 설치(pip)"
  pip3 install --user --quiet aws-sam-cli
  export PATH="$HOME/.local/bin:$PATH"
  need sam "AWS SAM CLI"
fi

say "대상 확인"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)" || fail "AWS 로그인(자격 증명)이 필요합니다."
echo "  AWS 계정 : $ACCOUNT"
echo "  리전     : $AWS_REGION"
echo "  스택     : $STACK_NAME"
echo "  인증서   : ${CERT_ARN:-(없음 → 시험 모드: CloudFront 기본 주소로만 접속)}"
echo "  Route 53 : ${HOSTED_ZONE_ID:-(사용 안 함)}"
read -r -p "위 설정으로 AWS 에 리소스를 만들고 요금이 발생하는 데 동의하면 yes 를 입력하세요: " ok
[ "$ok" = "yes" ] || fail "취소했습니다."

say "1/5  DB 스키마 파일 생성"
python3 db/make_schema_aws.py

say "2/5  Lambda 빌드"
sam build --template-file template.yaml

say "3/5  스택 배포 (처음에는 RDS 생성 때문에 10~15분 걸립니다)"
sam deploy \
  --stack-name "$STACK_NAME" --region "$AWS_REGION" \
  --capabilities CAPABILITY_IAM --resolve-s3 \
  --no-confirm-changeset --no-fail-on-empty-changeset \
  --parameter-overrides \
    "CertificateArn=$CERT_ARN" "HostedZoneId=$HOSTED_ZONE_ID" "AlarmEmail=$ALARM_EMAIL" "CleanupDryRun=${CLEANUP_DRY_RUN:-true}"

out() { aws cloudformation describe-stacks --stack-name "$STACK_NAME" --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }
DBINIT_FN="$(out DbInitFunctionName)"

if [ "${SKIP_DB_INIT:-}" != "1" ]; then
  say "4/5  DB 초기화 (테이블·함수·관리자 계정 생성 — 여러 번 실행해도 안전)"
  echo "  관리자(admin) 로그인 비밀번호를 정합니다. (8자 이상, 화면에는 표시되지 않습니다)"
  read -r -s -p "  관리자 비밀번호: " ADMIN_PW; echo
  read -r -s -p "  한 번 더 입력:   " ADMIN_PW2; echo
  [ "$ADMIN_PW" = "$ADMIN_PW2" ] || fail "비밀번호가 서로 다릅니다."
  [ "${#ADMIN_PW}" -ge 8 ] || fail "비밀번호는 8자 이상이어야 합니다."
  PAYLOAD="$(mktemp)"; RESULT="$(mktemp)"
  python3 -c 'import json,sys; print(json.dumps({"adminPassword": sys.argv[1]}))' "$ADMIN_PW" > "$PAYLOAD"
  aws lambda invoke --function-name "$DBINIT_FN" --cli-binary-format raw-in-base64-out \
      --payload "file://$PAYLOAD" "$RESULT" --query FunctionError --output text | grep -qx None || { cat "$RESULT"; fail "DB 초기화에 실패했습니다. 위 오류와 CloudWatch 로그를 확인하세요."; }
  cat "$RESULT"; echo
  unset ADMIN_PW ADMIN_PW2
  rm -f -- "$PAYLOAD" "$RESULT"
else
  say "4/5  DB 초기화 건너뜀 (SKIP_DB_INIT=1)"
fi

say "5/5  홈페이지 업로드"
STACK_NAME="$STACK_NAME" AWS_REGION="$AWS_REGION" ./deploy-site.sh

say "완료"
echo "  API 주소      : $(out ApiUrl)"
echo "  CloudFront    : https://$(out DistributionDomain)"
echo
echo "다음 단계: aws/README.md 의 '5. 도메인 연결' 과 '6. 확인 목록'을 진행하세요."
