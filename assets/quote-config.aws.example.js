/* AWS 사용 시 설정 예시 (aws/README.md 참고)
   배포 스크립트(aws/deploy-site.sh)가 이 형식으로 quote-config.js 를 자동 생성합니다.
   - provider : 'aws'
   - url      : API Gateway 주소 (CloudFormation 출력값 ApiUrl, 끝에 / 없이)
*/
window.CHEUM_API = {
  provider: 'aws',
  url: 'https://xxxxxxxxxx.execute-api.ap-northeast-2.amazonaws.com'
};
