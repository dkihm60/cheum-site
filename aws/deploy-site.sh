#!/usr/bin/env bash
# 홈페이지 파일을 S3 에 올리고 CloudFront 캐시를 갱신합니다. (화면·이미지를 고칠 때마다 다시 실행)
#
#   ※ 사용자가 직접 실행합니다. 실행 전에 deploy.sh 로 스택이 만들어져 있어야 합니다.
#   · assets/quote-config.js 는 이 스크립트가 AWS API 주소로 자동 생성해서 올립니다(저장소의 파일은 바뀌지 않음).
#   · 실행: STACK_NAME=cheum AWS_REGION=ap-northeast-2 ./deploy-site.sh
set -euo pipefail
cd "$(dirname "$0")"

STACK_NAME="${STACK_NAME:-cheum}"
AWS_REGION="${AWS_REGION:-ap-northeast-2}"
export AWS_REGION AWS_DEFAULT_REGION="$AWS_REGION"
REPO_ROOT="$(cd .. && pwd)"

out() { aws cloudformation describe-stacks --stack-name "$STACK_NAME" --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }
SITE_BUCKET="$(out SiteBucketName)"
DIST_ID="$(out DistributionId)"
API_URL="$(out ApiUrl)"
[ -n "$SITE_BUCKET" ] && [ "$SITE_BUCKET" != "None" ] || { echo "스택($STACK_NAME)의 출력값을 찾을 수 없습니다. 먼저 deploy.sh 를 실행하세요." >&2; exit 1; }

STAGE="$(mktemp -d)"
trap 'rm -rf -- "$STAGE"' EXIT

echo "▶ 올릴 파일 정리"
tar -C "$REPO_ROOT" -cf - \
  --exclude=.git --exclude=aws --exclude=supabase --exclude=tools --exclude=node_modules \
  --exclude='*.md' --exclude=CNAME --exclude=.nojekyll --exclude=start.html \
  --exclude='open_site.*' --exclude='assets/quote-config.aws.example.js' . | tar -C "$STAGE" -xf -

cat > "$STAGE/assets/quote-config.js" <<EOF
/* 자동 생성(aws/deploy-site.sh): AWS API 사용 설정 */
window.CHEUM_API = { provider: 'aws', url: '${API_URL}' };
EOF

echo "▶ S3 업로드: s3://$SITE_BUCKET"
# 스크립트·스타일: 5분 / 이미지: 1일 / HTML: 항상 최신 확인 (수정 후 바로 반영되도록)
aws s3 sync "$STAGE" "s3://$SITE_BUCKET" --delete --exclude '*.html' --exclude 'assets/img/*' --cache-control 'public, max-age=300'
aws s3 sync "$STAGE" "s3://$SITE_BUCKET" --delete --exclude '*' --include 'assets/img/*' --cache-control 'public, max-age=86400'
aws s3 sync "$STAGE" "s3://$SITE_BUCKET" --delete --exclude '*' --include '*.html' --cache-control 'no-cache'

echo "▶ CloudFront 캐시 갱신"
aws cloudfront create-invalidation --distribution-id "$DIST_ID" --paths '/*' --query 'Invalidation.Id' --output text

echo
echo "완료. CloudFront 주소: https://$(out DistributionDomain)"
