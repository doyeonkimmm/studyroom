// server.js
const express = require('express');
const fs = require('fs').promises;
const fssync = require('fs');
const path = require('path');

const app = express();
const PORT = 3000;
const FILE_PATH = path.join(__dirname, 'entexit.txt'); // CSV 파일로 사용
const HEADER = '학번,이름,시간,상태';

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// 루트 경로(/) 접속 시 index.html 제공
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ====== 유틸 ======
// KST(Asia/Seoul) 기준 YYYY-MM-DD HH:MM:SS
function nowKST() {
  const tz = 'Asia/Seoul';
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: tz }));
  const pad = (n) => String(n).padStart(2, '0');
  const yyyy = d.getFullYear();
  const mm = pad(d.getMonth() + 1);
  const dd = pad(d.getDate());
  const hh = pad(d.getHours());
  const mi = pad(d.getMinutes());
  const ss = pad(d.getSeconds());
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

// 파일이 없거나 비어 있으면 제목줄 보장
async function ensureFileWithHeader() {
  try {
    if (!fssync.existsSync(FILE_PATH)) {
      await fs.writeFile(FILE_PATH, HEADER + '\n', 'utf8');
      return;
    }
    const data = await fs.readFile(FILE_PATH, 'utf8');
    if (!data.trim()) {
      await fs.writeFile(FILE_PATH, HEADER + '\n', 'utf8');
      return;
    }
    const firstLine = data.split(/\r?\n/)[0];
    if (firstLine.trim() !== HEADER) {
      // 기존 데이터가 있으면 헤더가 없을 수 있으므로 앞에 붙여줌
      await fs.writeFile(FILE_PATH, HEADER + '\n' + data, 'utf8');
    }
  } catch (e) {
    console.error('ensureFileWithHeader error:', e);
    throw e;
  }
}

// CSV 파싱(아주 단순: 셀에 콤마가 없다는 전제. 이름에 콤마 금지로 해결)
function parseCSVLine(line) {
  // 기대: 학번,이름,시간,상태
  const parts = line.split(',');
  if (parts.length < 4) return null;
  const [studentId, name, time, status] = parts.map(s => s.trim());
  return { studentId, name, time, status };
}

async function readAllRecords() {
  await ensureFileWithHeader();
  const data = await fs.readFile(FILE_PATH, 'utf8');
  const lines = data.split(/\r?\n/).filter(Boolean);

  // 첫 줄은 헤더 제외
  const records = [];
  for (let i = 1; i < lines.length; i++) {
    const r = parseCSVLine(lines[i]);
    if (r) records.push(r);
  }
  return records;
}

async function appendRecordCSV(studentId, name, time, status) {
  await ensureFileWithHeader();
  const line = `${studentId},${name},${time},${status}\n`;
  await fs.appendFile(FILE_PATH, line, 'utf8');
}

// ====== 검증 규칙 ======
function validateStudentId(studentId) {
  // 숫자 5자리 (필요 시 {8}을 {7,10} 등으로 조정 가능)
  return /^\d{5}$/.test(studentId);
}
function validateName(name) {
  // 한글/영문/띄어쓰기, 2~20자, 콤마 금지
  if (name.includes(',')) return false;
  return /^[A-Za-z가-힣\s]{2,20}$/.test(name);
}

// ====== 상태 계산 ======
function buildIndexes(records) {
  const lastById = new Map();       // 학번 -> 마지막 레코드
  const currentInNames = new Map(); // 현재 입실 중 이름 -> 학번

  for (const r of records) {
    lastById.set(r.studentId, r);
  }
  for (const [sid, r] of lastById.entries()) {
    if (r.status === '입실') {
      currentInNames.set(r.name, sid);
    }
  }
  return { lastById, currentInNames };
}

function isSameDayStr(tsStr, tz = 'Asia/Seoul') {
  // 간단 비교: YYYY-MM-DD 부분만 비교
  return tsStr.slice(0, 10) === nowKST().slice(0, 10);
}

// ====== API ======
app.post('/submit', async (req, res) => {
  try {
    let { studentId, name } = req.body;
    studentId = String(studentId || '').trim();
    name = String(name || '').trim();

    // 입력 검증
    if (!studentId || !name) {
      return res.status(400).json({ ok: false, message: '학번과 이름을 모두 입력하세요.' });
    }
    if (!validateStudentId(studentId)) {
      return res.status(400).json({ ok: false, message: '학번은 숫자 5자리로 입력하세요.' });
    }
    if (!validateName(name)) {
      return res.status(400).json({ ok: false, message: '이름은 한글/영문/띄어쓰기 2~20자, 쉼표(,) 금지입니다.' });
    }

    const records = await readAllRecords();
    const { lastById, currentInNames } = buildIndexes(records);

    // 학번 기존 이름과 불일치 방지
    if (lastById.has(studentId)) {
      const prev = lastById.get(studentId);
      if (prev.name !== name) {
        return res.status(400).json({
          ok: false,
          message: `해당 학번은 기존 이름(${prev.name})으로 등록되어 있습니다. 이름을 확인하세요.`
        });
      }
    }

    // 중복 이름 방지: 현재 '입실' 상태에서 동일 이름이 다른 학번으로 사용 중이면 거부
    if (currentInNames.has(name)) {
      const holderId = currentInNames.get(name);
      const myLast = lastById.get(studentId);
      const amIn = myLast && myLast.status === '입실';
      const somebodyElseUsingSameName = holderId !== studentId;

      if (somebodyElseUsingSameName) {
        return res.status(400).json({
          ok: false,
          message: `현재 동일 이름(${name})이 학번 ${holderId}로 '입실' 상태입니다. 이름 중복을 방지하기 위해 처리할 수 없습니다.`
        });
      }
      // 같은 학번이면 통과(본인)
    }

    const last = lastById.get(studentId);
    const timestamp = nowKST();
    let newStatus, alertMessage;

    if (last && last.status === '입실') {
      newStatus = '퇴실';
      alertMessage = '퇴실처리 되었습니다.';
    } else {
      newStatus = '입실';
      alertMessage = '입실처리 되었습니다.';
    }

    await appendRecordCSV(studentId, name, timestamp, newStatus);
    return res.json({ ok: true, message: alertMessage, record: { studentId, name, time: timestamp, status: newStatus } });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ ok: false, message: '서버 오류가 발생했습니다.' });
  }
});

// 관리용: 현재 입실 중 목록
app.get('/api/current', async (req, res) => {
  try {
    const records = await readAllRecords();
    const { lastById } = buildIndexes(records);
    const current = [];
    for (const [sid, r] of lastById.entries()) {
      if (r.status === '입실') current.push(r);
    }
    // 학번 오름차순
    current.sort((a, b) => a.studentId.localeCompare(b.studentId));
    res.json({ ok: true, data: current });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, message: '서버 오류' });
  }
});

// 관리용: 오늘 기록(최신순)
app.get('/api/today', async (req, res) => {
  try {
    const records = await readAllRecords();
    const today = records.filter(r => isSameDayStr(r.time)).reverse();
    res.json({ ok: true, data: today });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, message: '서버 오류' });
  }
});

// 관리용: 검색(학번/이름 포함 검색)
app.get('/api/search', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    if (!q) return res.json({ ok: true, data: [] });
    const records = await readAllRecords();
    const lower = q.toLowerCase();
    const hit = records.filter(r =>
      r.studentId.includes(q) || r.name.toLowerCase().includes(lower)
    ).reverse();
    res.json({ ok: true, data: hit });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, message: '서버 오류' });
  }
});

// CSV 원본 다운로드
app.get('/download', async (req, res) => {
  try {
    await ensureFileWithHeader();
    res.download(FILE_PATH, 'entexit.csv');
  } catch (e) {
    console.error(e);
    res.status(500).send('다운로드 오류');
  }
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
