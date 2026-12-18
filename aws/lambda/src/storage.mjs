// 첨부파일 저장소: 운영(S3, 비공개 버킷 + 유효시간이 짧은 서명 주소) / 개발·시험(로컬 폴더)
import fs from 'node:fs';
import path from 'node:path';
import { S3Client, GetObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const PREFIX = 'files/';
const rfc5987 = (s) => encodeURIComponent(s).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
export const attachment = (name) => `attachment; filename*=UTF-8''${rfc5987(name)}`;

export class S3Storage {
  constructor(env = process.env) {
    this.bucket = env.FILES_BUCKET;
    this.s3 = new S3Client({ region: env.AWS_REGION || 'ap-northeast-2' });
  }

  /** 브라우저가 S3로 바로 올리는 서명된 폼(최대 크기·형식 고정, 10분 유효) */
  async presignUpload({ key, contentType, maxBytes }) {
    const { url, fields } = await createPresignedPost(this.s3, {
      Bucket: this.bucket, Key: PREFIX + key, Expires: 600,
      Fields: { 'Content-Type': contentType },
      Conditions: [['content-length-range', 1, maxBytes], ['eq', '$Content-Type', contentType]],
    });
    return { url, fields };
  }

  /** 다운로드용 임시 주소(60초) — 원본 파일명으로 내려받도록 지정 */
  async presignDownload({ key, name }) {
    return getSignedUrl(this.s3, new GetObjectCommand({
      Bucket: this.bucket, Key: PREFIX + key,
      ResponseContentDisposition: attachment(name), ResponseContentType: 'application/octet-stream',
    }), { expiresIn: 60 });
  }

  async list() {
    const out = []; let token;
    do {
      const r = await this.s3.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: PREFIX, ContinuationToken: token }));
      for (const o of r.Contents || []) out.push({ key: o.Key.slice(PREFIX.length), lastModified: o.LastModified, size: o.Size });
      token = r.IsTruncated ? r.NextContinuationToken : undefined;
    } while (token);
    return out;
  }

  async deleteMany(keys) {
    for (let i = 0; i < keys.length; i += 1000) {
      const chunk = keys.slice(i, i + 1000);
      await this.s3.send(new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: chunk.map((k) => ({ Key: PREFIX + k })), Quiet: true } }));
    }
  }
}

/** 개발·시험 전용 (운영에서는 사용하지 않음) */
export class LocalStorage {
  constructor(env = process.env) {
    this.dir = path.resolve(env.LOCAL_FILES_DIR);
    this.base = env.LOCAL_BASE_URL || '';
    fs.mkdirSync(this.dir, { recursive: true });
  }
  async presignUpload({ key, contentType }) { return { url: `${this.base}/_local/upload`, fields: { key, 'Content-Type': contentType } }; }
  async presignDownload({ key, name }) { return `${this.base}/_local/download?key=${encodeURIComponent(key)}&name=${encodeURIComponent(name)}`; }
  file(key) {
    const p = path.resolve(this.dir, key);
    if (!p.startsWith(this.dir + path.sep)) throw new Error('bad key');
    return p;
  }
  async list() {
    const out = [];
    const walk = (d, rel) => {
      for (const n of fs.readdirSync(d)) {
        const p = path.join(d, n), r = rel ? rel + '/' + n : n, st = fs.statSync(p);
        if (st.isDirectory()) walk(p, r); else out.push({ key: r, lastModified: st.mtime, size: st.size });
      }
    };
    walk(this.dir, '');
    return out;
  }
  async deleteMany(keys) { for (const k of keys) { try { fs.unlinkSync(this.file(k)); } catch { /* 이미 없음 */ } } }
}

export function createStorage(env = process.env) { return env.LOCAL_FILES_DIR ? new LocalStorage(env) : new S3Storage(env); }
