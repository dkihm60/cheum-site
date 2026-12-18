// 고아 파일 판정: DB(site_files)에 없고 업로드한 지 `days`일이 지난 파일만 정리 대상
// (업로드 후 아직 저장하지 않은 새 파일을 지우지 않도록 유예 기간을 둡니다)
export function findOrphans(objects, referencedPaths, now, days = 3) {
  const limit = now.getTime() - days * 24 * 60 * 60 * 1000;
  return objects
    .filter((o) => !referencedPaths.has(o.key) && new Date(o.lastModified).getTime() < limit)
    .map((o) => o.key);
}
