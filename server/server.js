// BakerFlow V3.0 온라인 버전 백엔드 서버
// Express + SQLite, 고정 API키 인증

const express = require('express');
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.API_KEY;

if (!API_KEY) {
  console.error('ERROR: API_KEY 환경변수가 설정되지 않았습니다. .env 파일을 확인하세요.');
  process.exit(1);
}

// --- DB 초기화 ---
const db = new Database(path.join(__dirname, 'bakerflow.db'));
db.exec(`
  CREATE TABLE IF NOT EXISTS data (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )
`);

// --- 업로드 폴더 (공정 메모 이미지 등) ---
const UPLOAD_DIR = path.join(__dirname, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const IMG_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

// --- 미들웨어 ---
app.use(express.json({ limit: '5mb' }));

// 업로드된 이미지 조회 (<img> 태그는 헤더를 못 보내므로 인증 없이 제공, 파일명은 랜덤)
app.use('/api/uploads', express.static(UPLOAD_DIR, { maxAge: '365d', immutable: true }));

// API키 인증 (헬스체크 제외)
app.use((req, res, next) => {
  if (req.path === '/api/health') return next();
  const key = req.header('X-API-Key');
  if (key !== API_KEY) {
    return res.status(401).json({ error: 'Unauthorized: invalid or missing X-API-Key header' });
  }
  next();
});

// --- 라우트 ---

// 헬스체크 (인증 불필요)
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

// 데이터 조회
// 예: GET /api/data/calcPresets
app.get('/api/data/:key', (req, res) => {
  const row = db.prepare('SELECT key, value, updated_at FROM data WHERE key = ?').get(req.params.key);
  if (!row) {
    return res.status(404).json({ error: 'Not found', key: req.params.key });
  }
  res.json(row);
});

// 데이터 저장 (전체 덮어쓰기 - upsert)
// 예: PUT /api/data/calcPresets  body: { "value": "{...json string...}" }
app.put('/api/data/:key', (req, res) => {
  const { value, base, force } = req.body;
  if (typeof value !== 'string') {
    return res.status(400).json({ error: 'body.value must be a string (e.g. JSON.stringify(...) result)' });
  }
  // 저장 보호: 화면이 알고 있는 저장 시각(base)이 현재와 다르면 덮어쓰지 않고 거절
  // baking.* 은 base 없는 저장(보호 기능 이전에 열어 둔 화면)도 거절. 의도적인 덮어쓰기는 force: true
  const cur = db.prepare('SELECT value, updated_at FROM data WHERE key = ?').get(req.params.key);
  const curVer = cur ? cur.updated_at : 0;
  if (force !== true) {
    const stale = base === undefined ? (!!cur && req.params.key.startsWith('baking.')) : base !== curVer;
    if (stale) {
      return res.status(409).json({ error: 'conflict: newer data exists', key: req.params.key, updated_at: curVer, value: cur ? cur.value : null });
    }
  }
  const now = Math.max(Date.now(), curVer + 1); // 항상 이전보다 큰 값
  db.prepare(`
    INSERT INTO data (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(req.params.key, value, now);
  res.json({ key: req.params.key, updated_at: now });
});

// 이미지 업로드 (body: 이미지 바이너리 그대로, Content-Type: image/*)
// 응답: { url: "/api/uploads/xxxx.jpg" }
app.post('/api/upload', express.raw({ type: 'image/*', limit: '10mb' }), (req, res) => {
  const ext = IMG_EXT[(req.headers['content-type'] || '').split(';')[0].trim()];
  if (!ext || !Buffer.isBuffer(req.body) || !req.body.length) {
    return res.status(400).json({ error: 'jpeg/png/webp/gif 이미지만 업로드할 수 있어요' });
  }
  const name = `${Date.now().toString(36)}-${crypto.randomBytes(8).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, name), req.body);
  res.json({ url: `/api/uploads/${name}` });
});

// 전체 데이터 한 번에 조회 (앱 초기 로딩용 - { key: value, ... } 형태)
app.get('/api/bootstrap', (req, res) => {
  const rows = db.prepare('SELECT key, value, updated_at FROM data').all();
  const result = {};
  const versions = {};
  for (const row of rows) { result[row.key] = row.value; versions[row.key] = row.updated_at; }
  result.__versions = versions; // 저장 보호용 (key별 저장 시각)
  res.json(result);
});

// 데이터 삭제
app.delete('/api/data/:key', (req, res) => {
  db.prepare('DELETE FROM data WHERE key = ?').run(req.params.key);
  res.json({ key: req.params.key, deleted: true });
});

// 전체 key 목록 (디버그/확인용)
app.get('/api/data', (req, res) => {
  const rows = db.prepare('SELECT key, updated_at FROM data').all();
  res.json(rows);
});

app.listen(PORT, () => {
  console.log(`BakerFlow API server running on port ${PORT}`);
});
