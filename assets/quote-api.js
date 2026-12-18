/* 채움 견적의뢰 — 서버 호출 + 공통 유틸 (SDK 없이 fetch만 사용)
   서버는 설정(assets/quote-config.js)으로 선택합니다: provider 'supabase'(기본) 또는 'aws'(API Gateway + Lambda + RDS + S3) */
(function () {
  'use strict';
  var cfg = window.CHEUM_API || window.CHEUM_SUPABASE || {};
  var PROVIDER = cfg.provider === 'aws' ? 'aws' : 'supabase';
  var BASE = String(cfg.url || '').replace(/\/+$/, '');
  var KEY = cfg.anonKey || '';
  var READY = PROVIDER === 'aws' ? !!BASE : !!(BASE && KEY);
  var RPC_BASE = PROVIDER === 'aws' ? '/rpc/' : '/rest/v1/rpc/';
  var BUCKET = 'quote-files';
  /* 새 Publishable 키(sb_publishable_…)는 apikey 헤더로만 보내고, 예전 JWT형 anon 키는 Authorization 에도 보냅니다 */
  function hdr(extra) {
    var h = {};
    if (PROVIDER !== 'aws') { h.apikey = KEY; if (/^eyJ/.test(KEY)) h.Authorization = 'Bearer ' + KEY; }
    for (var k in extra) h[k] = extra[k];
    return h;
  }
  var MAX_MB = 30;
  var EXT_OK = ['pdf', 'jpg', 'jpeg', 'png', 'gif', 'zip', 'xls', 'xlsx', 'doc', 'docx', 'hwp', 'hwpx', 'ppt', 'pptx', 'dwg', 'dxf', 'txt'];
  var MSG = {
    AUTH_REQUIRED: '로그인이 필요하거나 접속 시간이 만료되었습니다. 다시 로그인해 주세요.',
    FORBIDDEN: '권한이 없습니다.',
    LOCKED: '로그인 시도가 5회 실패하여 10분간 잠겼습니다. 잠시 후 다시 시도해 주세요.',
    BAD_LOGIN: '아이디 또는 비밀번호가 맞지 않습니다.'
  };

  /* 로그인 토큰은 화면(메모리)에만 보관합니다. 새로고침·탭 닫기·주소 이동 시 사라져 다시 로그인해야 하며,
     그때 서버의 세션도 함께 종료합니다. (브라우저 저장소에는 저장하지 않음) */
  var mem = {};
  function token(scope, v) {
    var k = 'cheum_tok_' + scope;
    if (v === undefined) return mem[k] || null;
    mem[k] = v || null;
    return v;
  }
  try { sessionStorage.removeItem('cheum_tok_admin'); sessionStorage.removeItem('cheum_tok_customer'); } catch (e) { /* 이전 버전이 남긴 토큰 정리 */ }
  function endSessions() {
    if (!READY) return;
    Object.keys(mem).forEach(function (k) {
      var t = mem[k]; if (!t) return; mem[k] = null;
      try {
        fetch(BASE + RPC_BASE + 'logout', { method: 'POST', keepalive: true, headers: hdr({ 'Content-Type': 'application/json' }), body: JSON.stringify({ p_token: t }) });
      } catch (e) { /* 무시 */ }
    });
  }
  window.addEventListener('pagehide', endSessions);
  function msgOf(m) {
    m = String(m || '');
    if (m.indexOf('ERR:') === 0) return m.slice(4);
    return MSG[m] || '처리 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.';
  }
  function rpc(fn, args) {
    if (!READY) return Promise.reject(new Error('서비스 연결 설정이 아직 되어 있지 않습니다.'));
    return fetch(BASE + RPC_BASE + fn, {
      method: 'POST',
      headers: hdr({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(args || {})
    }).then(function (res) {
      return res.text().then(function (t) {
        var j = null; try { j = t ? JSON.parse(t) : null; } catch (e) { /* 비 JSON */ }
        if (!res.ok) {
          var m = j && j.message, c = j && j.code, err;
          if (m && (m.indexOf('ERR:') === 0 || MSG[m])) err = new Error(msgOf(m));
          else if (c === 'PGRST202' || res.status === 404) err = new Error('서버 설정이 최신이 아닙니다. 관리자에게 문의해 주세요. [함수 없음: ' + fn + ']');
          else if (res.status === 401 || res.status === 403) err = new Error('서버 접근 키가 올바르지 않거나 권한이 없습니다. [' + res.status + ']');
          else err = new Error('처리 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요. [' + (c || res.status) + (m ? ': ' + String(m).slice(0, 80) : '') + ']');
          err.code = m; throw err;
        }
        return j;
      });
    }, function () { throw new Error('서버에 연결할 수 없습니다. 인터넷 연결을 확인해 주세요.'); });
  }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var a = new Uint8Array(16); crypto.getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  function extOf(n) { var m = /\.([A-Za-z0-9]{1,5})$/.exec(n || ''); return m ? m[1].toLowerCase() : ''; }
  function checkFile(f) {
    if (EXT_OK.indexOf(extOf(f.name)) < 0) return '"' + f.name + '" — 첨부할 수 없는 파일 형식입니다. (' + EXT_OK.join(', ') + ')';
    if (f.size > MAX_MB * 1024 * 1024) return '"' + f.name + '" — 파일 크기는 ' + MAX_MB + 'MB 이하만 가능합니다.';
    if (f.size === 0) return '"' + f.name + '" — 빈 파일입니다.';
    return '';
  }
  /* 첨부파일 업로드: supabase=저장소로 직접 / aws=서버가 발급한 서명 폼으로 S3 에 직접 */
  function upload(file) {
    if (PROVIDER === 'aws') return uploadAws(file);
    var path = uuid() + '/' + uuid().replace(/-/g, '').slice(0, 16) + '.' + extOf(file.name);
    return fetch(BASE + '/storage/v1/object/' + BUCKET + '/' + path, {
      method: 'POST',
      headers: hdr({ 'Content-Type': file.type || 'application/octet-stream', 'x-upsert': 'false' }),
      body: file
    }).then(function (res) {
      if (!res.ok) throw new Error('"' + file.name + '" 업로드에 실패했습니다.');
      return { file_name: file.name, file_path: path, file_size: file.size };
    }, function () { throw new Error('"' + file.name + '" 업로드 중 연결이 끊어졌습니다.'); });
  }
  function uploadAws(file) {
    var type = file.type || 'application/octet-stream';
    return rpc('file_upload_url', { name: file.name, size: file.size, type: type }).then(function (u) {
      var fd = new FormData();
      Object.keys(u.fields).forEach(function (k) { fd.append(k, u.fields[k]); });
      fd.append('file', file);                                    // S3 규칙: file 항목은 맨 마지막
      return fetch(u.url, { method: 'POST', body: fd }).then(function (res) {
        if (!res.ok) throw new Error('"' + file.name + '" 업로드에 실패했습니다.');
        return { file_name: file.name, file_path: u.path, file_size: file.size };
      }, function () { throw new Error('"' + file.name + '" 업로드 중 연결이 끊어졌습니다.'); });
    });
  }
  function fileUrl(path, name) { return BASE + '/storage/v1/object/public/' + BUCKET + '/' + path + (name ? '?download=' + encodeURIComponent(name) : ''); }

  /* 첨부파일 다운로드: supabase=공개 링크 / aws=로그인 토큰으로 권한 확인 후 60초짜리 임시 주소 발급 */
  function startDownload(url, name) {
    var a = document.createElement('a');
    a.href = url; a.download = name || ''; a.rel = 'noopener'; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
  }
  function download(file, tok) {
    if (PROVIDER !== 'aws') { startDownload(fileUrl(file.file_path, file.file_name), file.file_name); return Promise.resolve(); }
    return rpc('file_download_url', { p_token: tok, p_file_id: file.id }).then(function (r) { startDownload(r.url, r.file_name || file.file_name); });
  }

  /* 사업자등록번호 검증번호(체크섬) */
  function digits(s) { return String(s || '').replace(/\D/g, ''); }
  function validBiz(s) {
    var d = digits(s); if (d.length !== 10) return false;
    var w = [1, 3, 7, 1, 3, 7, 1, 3, 5], sum = 0, i;
    for (i = 0; i < 9; i++) sum += +d[i] * w[i];
    sum += Math.floor(+d[8] * 5 / 10);
    return (10 - sum % 10) % 10 === +d[9];
  }
  function fmtBiz(s) {
    var d = digits(s).slice(0, 10);
    if (d.length > 5) return d.slice(0, 3) + '-' + d.slice(3, 5) + '-' + d.slice(5);
    if (d.length > 3) return d.slice(0, 3) + '-' + d.slice(3);
    return d;
  }
  function fmtPhone(s) {
    var d = digits(s).slice(0, 11);
    if (!d) return '';
    if (/^1[0-9]{3}/.test(d) && d.length <= 8) return d.length > 4 ? d.slice(0, 4) + '-' + d.slice(4) : d;
    var a = d.indexOf('02') === 0 ? 2 : 3;
    if (d.length <= a) return d;
    var rest = d.slice(a);
    if (rest.length <= 4) return d.slice(0, a) + '-' + rest;
    return d.slice(0, a) + '-' + rest.slice(0, rest.length - 4) + '-' + rest.slice(-4);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function size(n) {
    n = +n || 0; return n < 1024 ? n + 'B' : n < 1048576 ? Math.round(n / 1024) + 'KB' : (n / 1048576).toFixed(1) + 'MB';
  }

  window.Cheum = {
    ready: READY, provider: PROVIDER, rpc: rpc, upload: upload, download: download, fileUrl: fileUrl, checkFile: checkFile,
    token: token, validBiz: validBiz, fmtBiz: fmtBiz, fmtPhone: fmtPhone, digits: digits,
    esc: esc, size: size, EXT_OK: EXT_OK, MAX_MB: MAX_MB
  };
})();
