'use strict';

const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '.env') });

const PORT = Number(process.env.PORT || 8787);
const TOKEN = (process.env.YANDEX_DISK_TOKEN || '').trim();
const FOLDER = normalizeDiskPath(process.env.YANDEX_DISK_FOLDER || '/NextGen_temp_media');
const MAX_BYTES = 500 * 1024 * 1024;
const ROOT = path.join(__dirname, '..');
const META_FILE = path.join(__dirname, 'media-meta.json');
const CACHE_DIR = path.join(__dirname, 'media-cache');
const WHISPER_SCRIPT = path.join(__dirname, 'transcribe_whisper.py');
const FRAMES_SCRIPT = path.join(__dirname, 'extract_frames.py');
const VIDEO_FRAMES = 6;
const WHISPER_MODEL = (process.env.WHISPER_MODEL || 'small').trim() || 'small';
const PYTHON_BIN = (process.env.PYTHON_BIN || 'python').trim() || 'python';
const AI_BASE_URL = (process.env.AI_BASE_URL || '').trim().replace(/\/+$/, '');
const AI_API_KEY = (process.env.AI_API_KEY || '').trim();
const CURSOR_API_KEY = (process.env.CURSOR_API_KEY || '').trim();
const AI_PROVIDER = (process.env.AI_PROVIDER || (CURSOR_API_KEY && !process.env.AI_BASE_URL ? 'cursor' : 'portal')).trim().toLowerCase();
const USE_CURSOR = AI_PROVIDER === 'cursor';
const AI_MODEL = USE_CURSOR
  ? ((process.env.CURSOR_MODEL || 'auto').trim() || 'auto')
  : ((process.env.AI_MODEL || 'claude-sonnet-5').trim() || 'claude-sonnet-5');
const CURSOR_CWD = path.join(__dirname, 'cursor-empty');

const upload = multer({
  dest: path.join(__dirname, 'uploads'),
  limits: { fileSize: MAX_BYTES }
});

const HOST = (process.env.HOST || '0.0.0.0').trim() || '0.0.0.0';
const ACCESS_CODE = (process.env.ACCESS_CODE || '').trim();
const ACCESS_COOKIE = 'ng_access';
const ACCESS_TOKEN = ACCESS_CODE
  ? crypto.createHash('sha256').update(`nextgen:${ACCESS_CODE}`).digest('hex')
  : '';
const DATA_DIR = path.join(__dirname, 'data');
const SHARED_FILE = path.join(DATA_DIR, 'shared.json');
const TASKS_FILE = path.join(DATA_DIR, 'tasks.json');
const PUBLIC_PAGES = {
  '/primer_rm_sotrudnik.html': path.join(ROOT, 'primer_rm_sotrudnik.html'),
  '/Инструкция_пользователя.html': path.join(ROOT, 'Инструкция_пользователя.html')
};

const app = express();
app.set('trust proxy', 'loopback');
app.use(cors());
app.use(express.json({ limit: '2mb' }));

function readCookie(req, name) {
  const raw = String(req.headers.cookie || '');
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}

function hasAccess(req) {
  if (!ACCESS_TOKEN) return true;
  const got = Buffer.from(readCookie(req, ACCESS_COOKIE));
  const want = Buffer.from(ACCESS_TOKEN);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

const loginFails = new Map();
function loginBlocked(ip) {
  const f = loginFails.get(ip);
  return Boolean(f && f.count >= 10 && Date.now() - f.at < 15 * 60 * 1000);
}

app.get('/login', (_req, res) => res.type('html').send(LOGIN_PAGE));

app.post('/api/login', (req, res) => {
  const ip = req.ip || 'unknown';
  if (loginBlocked(ip)) {
    return res.status(429).json({ ok: false, error: 'Слишком много попыток. Подожди 15 минут.' });
  }
  const code = String((req.body && req.body.code) || '').trim();
  if (!ACCESS_CODE || code !== ACCESS_CODE) {
    const f = loginFails.get(ip) || { count: 0, at: 0 };
    loginFails.set(ip, { count: f.count + 1, at: Date.now() });
    return res.status(401).json({ ok: false, error: 'Неверный пароль.' });
  }
  loginFails.delete(ip);
  grantAccess(req, res);
  res.json({ ok: true });
});

function grantAccess(req, res) {
  res.cookie(ACCESS_COOKIE, ACCESS_TOKEN, {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure,
    maxAge: 60 * 24 * 60 * 60 * 1000
  });
}

app.use((req, res, next) => {
  if (!ACCESS_CODE || req.method !== 'GET' || typeof req.query.key !== 'string') return next();
  const ip = req.ip || 'unknown';
  const got = Buffer.from(req.query.key.trim());
  const want = Buffer.from(ACCESS_CODE);
  const ok = !loginBlocked(ip) && got.length === want.length && crypto.timingSafeEqual(got, want);
  const params = new URL(req.originalUrl, 'http://local').searchParams;
  params.delete('key');
  const rest = params.toString();
  const cleanUrl = `${req.path}${rest ? `?${rest}` : ''}`;
  if (!ok) {
    const f = loginFails.get(ip) || { count: 0, at: 0 };
    loginFails.set(ip, { count: f.count + 1, at: Date.now() });
    return res.redirect(`/login?next=${encodeURIComponent(cleanUrl)}`);
  }
  loginFails.delete(ip);
  grantAccess(req, res);
  res.redirect(cleanUrl);
});

app.use((req, res, next) => {
  if (req.path === '/api/health' || hasAccess(req)) return next();
  if (req.path.startsWith('/api/')) {
    return res.status(401).json({ ok: false, error: 'Нужен пароль доступа. Обнови страницу.' });
  }
  res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
});

app.get('/', (_req, res) => res.redirect('/primer_rm_sotrudnik.html'));
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  let p = req.path;
  try { p = decodeURIComponent(p); } catch (_) { /* keep raw */ }
  if (PUBLIC_PAGES[p]) return res.sendFile(PUBLIC_PAGES[p]);
  next();
});

app.get('/api/access/info', (_req, res) => {
  res.json({ ok: true, protected: Boolean(ACCESS_CODE), accessCode: ACCESS_CODE || null });
});

function readJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJsonFile(file, data) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
  fs.renameSync(tmp, file);
}

const SHARED_KEYS = {
  'nextgenDemoBoard.v2': 'board',
  'nextgenDemoConsent.v2': 'log',
  'nextgenDemoFeedback.v1': 'log',
  'nextgenDemoCustomQuestions.v1': 'log',
  'nextgenDemoErrors.v1': 'map'
};

function mergeShared(kind, current, incoming) {
  if (kind === 'map') {
    const base = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
    const add = incoming && typeof incoming === 'object' && !Array.isArray(incoming) ? incoming : {};
    return { ...base, ...add };
  }
  const base = Array.isArray(current) ? current : [];
  const add = Array.isArray(incoming) ? incoming : [];
  if (kind === 'board') {
    const byCode = new Map(base.map(r => [r.code, r]));
    for (const row of add) {
      if (!row || !row.code) continue;
      const old = byCode.get(row.code);
      if (!old || (Number(row.ts) || 0) >= (Number(old.ts) || 0)) byCode.set(row.code, row);
    }
    return [...byCode.values()].sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0)).slice(0, 1000);
  }
  const seen = new Set();
  const out = [];
  for (const row of [...add, ...base]) {
    const k = JSON.stringify(row);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(row);
  }
  return out.slice(0, 1000);
}

app.post('/api/shared/sync', (req, res) => {
  const incoming = (req.body && req.body.data) || {};
  const store = readJsonFile(SHARED_FILE, {});
  let changed = false;
  for (const [key, kind] of Object.entries(SHARED_KEYS)) {
    if (!(key in incoming)) continue;
    const merged = mergeShared(kind, store[key], incoming[key]);
    if (JSON.stringify(merged) !== JSON.stringify(store[key])) {
      store[key] = merged;
      changed = true;
    }
  }
  if (changed) writeJsonFile(SHARED_FILE, store);
  const out = {};
  for (const key of Object.keys(SHARED_KEYS)) if (key in store) out[key] = store[key];
  res.json({ ok: true, data: out });
});

app.put('/api/tasks/:code', (req, res) => {
  const code = String(req.params.code || '').toUpperCase();
  const task = req.body && req.body.task;
  if (!/^Z-[A-Z0-9]{4,10}$/.test(code) || !task || task.code !== code) {
    return res.status(400).json({ ok: false, error: 'Неверное задание.' });
  }
  const all = readJsonFile(TASKS_FILE, {});
  all[code] = task;
  writeJsonFile(TASKS_FILE, all);
  res.json({ ok: true });
});

app.get('/api/tasks/:code', (req, res) => {
  const code = String(req.params.code || '').toUpperCase();
  const task = readJsonFile(TASKS_FILE, {})[code];
  if (!task) return res.status(404).json({ ok: false, error: 'Задание не найдено.' });
  res.json({ ok: true, task });
});

function normalizeDiskPath(p) {
  let s = String(p || '').trim().replace(/\\/g, '/');
  if (!s.startsWith('/')) s = '/' + s;
  return s.replace(/\/+$/, '') || '/';
}

function diskHeaders() {
  return {
    Authorization: `OAuth ${TOKEN}`,
    Accept: 'application/json'
  };
}

function aiEnabled() {
  if (USE_CURSOR) return Boolean(CURSOR_API_KEY);
  return Boolean(AI_BASE_URL && AI_API_KEY && AI_MODEL);
}

async function diskFetch(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { ...diskHeaders(), ...(options.headers || {}) }
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { ok: res.ok, status: res.status, data };
}

async function aiFetch(pathname, body) {
  if (!aiEnabled()) {
    const err = new Error('AI не настроен: проверьте AI_BASE_URL, AI_API_KEY и AI_MODEL в server/.env');
    err.status = 400;
    throw err;
  }
  const res = await fetch(`${AI_BASE_URL}${pathname}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${AI_API_KEY}`,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify(body)
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!res.ok) {
    const err = new Error((data && (data.error?.message || data.error || data.message)) || 'AI не ответил');
    err.status = res.status || 502;
    err.details = data;
    throw err;
  }
  return data;
}

let cursorQueue = Promise.resolve();

async function cursorChat(messages) {
  if (!CURSOR_API_KEY) {
    const err = new Error('AI не настроен: добавьте CURSOR_API_KEY в server/.env');
    err.status = 400;
    throw err;
  }
  const texts = [];
  const images = [];
  for (const m of messages) {
    const parts = Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content || '') }];
    const chunk = [];
    for (const p of parts) {
      if (p.type === 'text') chunk.push(p.text);
      if (p.type === 'image_url') {
        const match = /^data:([^;]+);base64,(.+)$/.exec(p.image_url?.url || '');
        if (match) {
          images.push({ data: match[2], mimeType: match[1] });
          chunk.push(`[изображение ${images.length}]`);
        }
      }
    }
    const label = m.role === 'system' ? 'ИНСТРУКЦИЯ' : m.role === 'assistant' ? 'ПРЕДЫДУЩИЙ ОТВЕТ' : 'ЗАПРОС';
    texts.push(`### ${label}\n${chunk.join('\n')}`);
  }
  texts.push('Ответь только итоговым текстом, без инструментов и без пояснений о себе.');

  // 1 CPU / 1 GB on the server: run Cursor agents one at a time.
  const job = cursorQueue.then(async () => {
    const { Agent, CursorAgentError } = await import('@cursor/sdk');
    fs.mkdirSync(CURSOR_CWD, { recursive: true });
    let agent;
    try {
      agent = await Agent.create({
        apiKey: CURSOR_API_KEY,
        model: { id: AI_MODEL },
        tools: [],
        local: { cwd: CURSOR_CWD }
      });
      const run = await agent.send(images.length ? { text: texts.join('\n\n'), images } : texts.join('\n\n'));
      const result = await run.wait();
      if (result.status !== 'finished') {
        const err = new Error(result.error?.message || `Cursor: ${result.status}`);
        err.status = 502;
        throw err;
      }
      return result.result;
    } catch (e) {
      if (e instanceof CursorAgentError && !e.status) e.status = e.isRetryable ? 503 : 502;
      throw e;
    } finally {
      if (agent) await agent[Symbol.asyncDispose]().catch(() => {});
    }
  });
  cursorQueue = job.catch(() => {});
  return job;
}

async function aiChat(messages, options = {}) {
  if (USE_CURSOR) {
    const content = await cursorChat(messages);
    if (!content || !String(content).trim()) throw new Error('AI вернул пустой ответ');
    return String(content).trim();
  }
  const data = await aiFetch('/v1/chat/completions', {
    model: AI_MODEL,
    messages,
    temperature: options.temperature ?? 0.2,
    max_tokens: options.maxTokens ?? 700
  });
  const content = data?.choices?.[0]?.message?.content;
  if (!content || !String(content).trim()) {
    const err = new Error('AI вернул пустой ответ');
    err.details = data;
    throw err;
  }
  return String(content).trim();
}

function buildRuleBasedReply(message, context) {
  const lower = message.toLowerCase().replace(/ё/g, 'е');
  let reply = '';

  if (/трудоустр|офер|offer|выйти.*компани|перейти.*компани|работа.*у\s*(них|вас)|устроиться|предложат\s*работу|попросят\s*трудоустр/.test(lower)) {
    reply = [
      'Если на интервью спрашивают «готовы ли устроиться к нам / почему хотите к нам»:',
      '1) Скажи интерес к роли и задачам (не «лишь бы офер»).',
      '2) Свяжи свой опыт с тем, что нужно заказчику: 1–2 совпадения.',
      '3) Покажи мотивацию спокойно: чему хочешь научиться и чем полезен(на) команде.',
      '4) Не обещай «уйду завтра» и не ругай текущую компанию.',
      'Короткий шаблон: «Мне близки задачи … / у меня опыт … / хочу усилить … / поэтому вижу себя полезным(ой) на этой роли».'
    ].join('\n');
  } else if (/сложн|задач|инцидент|ошибк|провал/.test(lower)) {
    reply = 'Структура сильного ответа про сложную задачу: 1) проблема и риск, 2) что сделал(а) лично ты, 3) результат, 4) чему научился(ась).';
  } else if (/самопрезента|расскаж.*себе|о себе|представьтесь/.test(lower)) {
    reply = 'Самопрезентация: кто я → опыт → личный вклад → инструменты → результат → почему подхожу → вопрос собеседнику.';
  } else if (/зарплат|вилк|деньг|оклад/.test(lower)) {
    reply = 'Про деньги: сначала уточни вилку у заказчика; если спрашивают тебя — назови диапазон по рынку и скажи, что готовы обсудить по зоне ответственности. Не начинай разговор с денег, если не спросили.';
  } else if (/заказчик|клиент|конфликт/.test(lower)) {
    reply = 'Про заказчика/конфликт: факт ситуации → ваши шаги → договорённость → итог для дела. Без негатива про людей.';
  } else if (/нерв|волн|страх/.test(lower)) {
    reply = 'Перед записью: 30 секунд плана на бумаге, говорите медленнее обычного, пауза вместо «эээ».';
  } else if (/почему.*уход|почему.*ушли|смен.*работ/.test(lower)) {
    reply = 'Про смену работы: без обвинений. Формула: чему научился(ась) → чего хочешь дальше → почему эта роль подходит. Один спокойный пример достаточный.';
  } else {
    reply = 'Уточни, пожалуйста, про что именно совет: самопрезентация, сложная задача, офер/трудоустройство, деньги, конфликт с заказчиком или другой вопрос? Тогда дам точный шаблон ответа.';
  }

  if (context && context.length > 40) {
    reply += '\n\nЕсли опираешься на свой текст расшифровки — проверь, слышен ли личный вклад («я сделал/сделала»), а не только «мы».';
  }
  return reply;
}

async function ensureFolder(folderPath) {
  const enc = encodeURIComponent(folderPath);
  const check = await diskFetch(`https://cloud-api.yandex.net/v1/disk/resources?path=${enc}`);
  if (check.ok) return { created: false };
  if (check.status !== 404) {
    const err = new Error(check.data && check.data.message ? check.data.message : 'Не удалось проверить папку на Диске');
    err.status = check.status;
    err.details = check.data;
    throw err;
  }
  const create = await diskFetch(`https://cloud-api.yandex.net/v1/disk/resources?path=${enc}`, { method: 'PUT' });
  if (!create.ok && create.status !== 409) {
    const err = new Error(create.data && create.data.message ? create.data.message : 'Не удалось создать папку на Диске');
    err.status = create.status;
    err.details = create.data;
    throw err;
  }
  return { created: true };
}

async function publishDiskPath(diskPath) {
  const enc = encodeURIComponent(diskPath);
  await diskFetch(`https://cloud-api.yandex.net/v1/disk/resources/publish?path=${enc}`, { method: 'PUT' });
  const meta = await diskFetch(`https://cloud-api.yandex.net/v1/disk/resources?path=${enc}`);
  return (meta.data && meta.data.public_url) || null;
}

async function uploadToDisk(localPath, diskPath, mime) {
  const enc = encodeURIComponent(diskPath);
  const hrefRes = await diskFetch(
    `https://cloud-api.yandex.net/v1/disk/resources/upload?path=${enc}&overwrite=true`
  );
  if (!hrefRes.ok || !hrefRes.data || !hrefRes.data.href) {
    const err = new Error(hrefRes.data && hrefRes.data.message ? hrefRes.data.message : 'Не удалось получить ссылку для загрузки');
    err.status = hrefRes.status;
    err.details = hrefRes.data;
    throw err;
  }
  // Стримим файл, не грузим весь в память (важно для видео 30–100+ МБ)
  const stat = fs.statSync(localPath);
  const stream = fs.createReadStream(localPath);
  const put = await fetch(hrefRes.data.href, {
    method: 'PUT',
    headers: {
      'Content-Type': mime || 'application/octet-stream',
      'Content-Length': String(stat.size)
    },
    body: stream,
    duplex: 'half'
  });
  if (!put.ok) {
    const err = new Error('Не удалось загрузить файл на Яндекс.Диск');
    err.status = put.status;
    throw err;
  }
  let publicUrl = null;
  try { publicUrl = await publishDiskPath(diskPath); } catch (_) { publicUrl = null; }
  return { diskPath, status: put.status, publicUrl };
}

function patchMetaRow(id, patch) {
  const meta = loadMeta();
  const i = meta.findIndex((r) => r.id === id);
  if (i < 0) return;
  meta[i] = { ...meta[i], ...patch };
  saveMeta(meta);
}

async function syncRowToDisk(row) {
  if (!TOKEN || !row || !row.localPath || !fs.existsSync(row.localPath)) return;
  const diskPath = row.diskPath || `${FOLDER}/${row.code || 'demo'}_${row.kind || 'media'}_${Date.now()}_${(row.originalName || 'file').slice(0, 80)}`;
  try {
    await ensureFolder(FOLDER);
    const result = await uploadToDisk(row.localPath, diskPath, row.mime);
    patchMetaRow(row.id, {
      diskPath: result.diskPath,
      publicUrl: result.publicUrl || null,
      diskStatus: 'ok',
      diskSyncedAt: new Date().toISOString()
    });
  } catch (e) {
    patchMetaRow(row.id, {
      diskStatus: 'error',
      diskError: e.message || 'Не удалось отправить на Диск'
    });
  }
}

async function deleteFromDisk(diskPath) {
  const enc = encodeURIComponent(diskPath);
  return diskFetch(`https://cloud-api.yandex.net/v1/disk/resources?path=${enc}&permanently=true`, { method: 'DELETE' });
}

async function downloadFromDisk(diskPath, destPath) {
  const enc = encodeURIComponent(diskPath);
  const hrefRes = await diskFetch(`https://cloud-api.yandex.net/v1/disk/resources/download?path=${enc}`);
  if (!hrefRes.ok || !hrefRes.data || !hrefRes.data.href) {
    const err = new Error(hrefRes.data && hrefRes.data.message ? hrefRes.data.message : 'Не удалось скачать файл с Диска для расшифровки');
    err.status = hrefRes.status || 502;
    throw err;
  }
  const res = await fetch(hrefRes.data.href);
  if (!res.ok) {
    const err = new Error('Скачивание файла с Диска не удалось');
    err.status = res.status;
    throw err;
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, buf);
  return destPath;
}

function runPythonJson(args, { timeoutMs, timeoutMessage, failMessage }) {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON_BIN, args, {
      cwd: __dirname,
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(timeoutMessage));
    }, timeoutMs);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(e.message || 'Не удалось запустить Python'));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const lines = out.trim().split(/\r?\n/).filter(Boolean);
      const last = lines[lines.length - 1] || '';
      let data = null;
      try { data = JSON.parse(last); } catch (_) { data = null; }
      if (data && data.ok) return resolve(data);
      if (data && data.error) return reject(new Error(data.error));
      const tail = (err || out || '').trim().split(/\r?\n/).slice(-3).join(' ');
      reject(new Error(tail || `${failMessage} (код ${code})`));
    });
  });
}

async function runWhisper(localPath) {
  const data = await runPythonJson([WHISPER_SCRIPT, localPath, WHISPER_MODEL], {
    timeoutMs: 10 * 60 * 1000,
    timeoutMessage: 'Расшифровка слишком долгая (больше 10 минут). Попробуй более короткий файл.',
    failMessage: 'Расшифровка завершилась с ошибкой'
  });
  if (!data.transcript) throw new Error('Речь не распознана');
  return data;
}

function extractFrames(localPath, outDir, count) {
  return runPythonJson([FRAMES_SCRIPT, localPath, outDir, String(count)], {
    timeoutMs: 3 * 60 * 1000,
    timeoutMessage: 'Нарезка кадров слишком долгая (больше 3 минут).',
    failMessage: 'Нарезка кадров завершилась с ошибкой'
  });
}

function parseJsonReply(text) {
  const s = String(text || '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}

const VIDEO_REVIEW_PROMPT = [
  'Ты тренер по собеседованиям. Тебе дают кадры из видео самопрезентации кандидата (по порядку, с отметкой времени).',
  'Оцени только то, что видно на кадрах: взгляд в камеру, поза и посадка, мимика и улыбка, жесты и руки, фон, свет и кадр.',
  'Не оценивай внешность, одежду, возраст, пол и другие личные черты. Не гадай про эмоции, которых не видно.',
  'Если на кадрах нет человека или лицо не видно, честно напиши это.',
  'Ответь строго JSON без пояснений вокруг, по-русски, на «ты», коротко и понятно нетехническому человеку:',
  '{"score": число 0-10, "summary": "1-2 предложения общего впечатления",',
  ' "items": [{"aspect": "Взгляд|Поза|Мимика|Жесты|Фон и свет", "ok": true/false, "note": "что видно, 1 предложение"}],',
  ' "tips": ["2-3 конкретных совета, что изменить в следующей записи"]}'
].join('\n');

async function ensureLocalMedia(row) {
  if (row.localPath && fs.existsSync(row.localPath)) return row.localPath;
  if (!row.diskPath) throw new Error('Нет пути к файлу для расшифровки');
  if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
  const ext = path.extname(row.originalName || row.diskPath || '') || '.bin';
  const dest = path.join(CACHE_DIR, `${row.id}${ext}`);
  await downloadFromDisk(row.diskPath, dest);
  row.localPath = dest;
  const meta = loadMeta();
  const i = meta.findIndex((r) => r.id === row.id);
  if (i >= 0) {
    meta[i].localPath = dest;
    saveMeta(meta);
  }
  return dest;
}

function loadMeta() {
  try { return JSON.parse(fs.readFileSync(META_FILE, 'utf8')); } catch { return []; }
}
function saveMeta(list) {
  fs.writeFileSync(META_FILE, JSON.stringify(list.slice(0, 500), null, 2), 'utf8');
}

function plusDays(dateStr, days) {
  const d = dateStr ? new Date(dateStr) : new Date();
  if (Number.isNaN(d.getTime())) d.setTime(Date.now());
  d.setDate(d.getDate() + days);
  return d.toISOString();
}

async function listDiskFiles(folder) {
  const items = [];
  let offset = 0;
  for (;;) {
    const list = await diskFetch(
      `https://cloud-api.yandex.net/v1/disk/resources?path=${encodeURIComponent(folder)}&limit=200&offset=${offset}`
    );
    if (!list.ok) break;
    const batch = (((list.data || {})._embedded || {}).items || []);
    items.push(...batch);
    if (batch.length < 200) break;
    offset += batch.length;
  }
  return items;
}

async function purgeExpired() {
  if (!TOKEN) return { deletedMeta: 0, deletedOrphans: 0, left: loadMeta().length };
  const now = Date.now();
  const list = loadMeta();
  const keep = [];
  let deletedMeta = 0;
  for (const row of list) {
    const due = row.deleteAt ? Date.parse(row.deleteAt) : 0;
    const uploaded = row.uploadedAt ? Date.parse(row.uploadedAt) : 0;
    // Удаляем по сроку deleteAt ИЛИ если файл старше 14 дней с загрузки (страховка)
    const expiredByDue = due && due <= now;
    const expiredByAge = uploaded && (now - uploaded) > 14 * 24 * 60 * 60 * 1000;
    if (expiredByDue || expiredByAge) {
      let ok = true;
      try {
        const del = await deleteFromDisk(row.diskPath);
        // 404 = уже нет на Диске — считаем успехом
        if (!del.ok && del.status !== 404) ok = false;
      } catch (_) {
        ok = false;
      }
      if (row.localPath) {
        try { fs.unlinkSync(row.localPath); } catch (_) { /* ignore */ }
      }
      if (ok) deletedMeta += 1;
      else keep.push(row); // оставим в meta, чтобы повторить удаление
    } else {
      keep.push(row);
    }
  }
  saveMeta(keep);

  // Подметаем «сирот» на Диске: файлы старше 7 дней, которых уже нет в meta
  let deletedOrphans = 0;
  try {
    const normPath = (p) => String(p || '').replace(/^disk:/, '');
    const keepPaths = new Set(keep.map((r) => normPath(r.diskPath)).filter(Boolean));
    const items = await listDiskFiles(FOLDER);
    const weekMs = 7 * 24 * 60 * 60 * 1000;
    for (const it of items) {
      if (!it || it.type !== 'file' || !it.path) continue;
      const modified = it.modified ? Date.parse(it.modified) : 0;
      if (!modified || (now - modified) < weekMs) continue;
      const p = normPath(it.path);
      if (keepPaths.has(p)) continue;
      try {
        const del = await deleteFromDisk(p);
        if (del.ok || del.status === 404) deletedOrphans += 1;
      } catch (_) { /* next */ }
    }
  } catch (_) { /* Disk list optional */ }

  return { deletedMeta, deletedOrphans, left: loadMeta().length };
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'nextgen-sobesy-server',
    diskTokenConfigured: Boolean(TOKEN),
    aiConfigured: aiEnabled(),
    aiModel: AI_MODEL,
    aiProvider: USE_CURSOR ? 'cursor' : 'portal',
    folder: FOLDER,
    port: PORT,
    whisperModel: WHISPER_MODEL,
    transcription: 'local-whisper',
    ui: `http://127.0.0.1:${PORT}/primer_rm_sotrudnik.html`
  });
});

app.get('/api/disk/ping', async (_req, res) => {
  if (!TOKEN) {
    return res.status(400).json({
      ok: false,
      error: 'Нет токена. Создайте файл server/.env и вставьте YANDEX_DISK_TOKEN.'
    });
  }
  try {
    await ensureFolder(FOLDER);
    const info = await diskFetch('https://cloud-api.yandex.net/v1/disk');
    if (!info.ok) {
      return res.status(info.status || 502).json({
        ok: false,
        error: 'Диск не ответил. Проверьте токен и права «Яндекс.Диск REST API».',
        details: info.data
      });
    }
    const list = await diskFetch(
      `https://cloud-api.yandex.net/v1/disk/resources?path=${encodeURIComponent(FOLDER)}&limit=20`
    );
    const items = (((list.data || {})._embedded || {}).items || []).map(it => ({
      name: it.name,
      type: it.type,
      size: it.size || null
    }));
    res.json({
      ok: true,
      folder: FOLDER,
      disk: { used: info.data && info.data.used, total: info.data && info.data.total },
      items
    });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message, details: e.details || null });
  }
});

function decodeFilename(name) {
  const raw = String(name || 'file.bin');
  // Multer часто отдаёт кириллицу как Latin-1 вместо UTF-8.
  if (/[ÐÑÃÂ]/.test(raw) || /[^\x00-\x7F]/.test(raw)) {
    try {
      const fixed = Buffer.from(raw, 'latin1').toString('utf8');
      if (fixed && !fixed.includes('\uFFFD')) return fixed;
    } catch (_) { /* keep raw */ }
  }
  return raw;
}

app.post('/api/media/upload', upload.single('file'), async (req, res) => {
  if (!TOKEN) {
    return res.status(400).json({ ok: false, error: 'Нет токена в server/.env' });
  }
  if (!req.file) {
    return res.status(400).json({ ok: false, error: 'Файл не получен. Пришлите поле file.' });
  }

  const kindRaw = String(req.body.kind || 'media').toLowerCase();
  const kind = ['vacancy', 'resume', 'media'].includes(kindRaw) ? kindRaw : 'media';
  const originalName = decodeFilename(req.file.originalname);
  const safeName = originalName
    .replace(/[^\w.\-()\sа-яА-ЯёЁ]+/g, '_')
    .slice(0, 120);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const code = String(req.body.code || 'demo').replace(/[^\w\-]+/g, '_').slice(0, 40);
  const diskPath = `${FOLDER}/${code}_${kind}_${stamp}_${safeName}`;
  const interviewDate = (req.body.interviewDate || '').trim();
  const deleteAt = plusDays(interviewDate, 7);
  const id = 'm_' + Date.now().toString(36);

  try {
    if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });

    // Видео/аудио: сначала быстро на диск компьютера (для расшифровки), на Яндекс.Диск — в фоне.
    // Иначе файл ~50 МБ за 30 сек может грузиться на Диск дольше 3 минут и «обрываться» в браузере.
    if (kind === 'media') {
      const ext = path.extname(safeName) || path.extname(req.file.originalname || '') || '.bin';
      const localPath = path.join(CACHE_DIR, id + ext);
      fs.copyFileSync(req.file.path, localPath);
      const row = {
        id,
        kind,
        code,
        diskPath,
        publicUrl: null,
        localPath,
        originalName,
        size: req.file.size,
        mime: req.file.mimetype,
        uploadedAt: new Date().toISOString(),
        interviewDate: interviewDate || null,
        deleteAt,
        transcript: null,
        diskStatus: 'pending'
      };
      const meta = loadMeta();
      meta.unshift(row);
      saveMeta(meta);
      // фон: не блокируем ответ сотруднику
      setImmediate(() => {
        syncRowToDisk(row).finally(() => { purgeExpired().catch(() => {}); });
      });
      return res.json({
        ok: true,
        mediaId: row.id,
        kind,
        diskPath: row.diskPath,
        publicUrl: null,
        originalName,
        size: req.file.size,
        deleteAt,
        canTranscribe: true,
        diskStatus: 'pending',
        note: 'Запись сохранена на компьютере для расшифровки. На Яндекс.Диск уйдёт в фоне.'
      });
    }

    // Вакансия/резюме обычно маленькие — сразу на Диск
    await ensureFolder(FOLDER);
    const result = await uploadToDisk(req.file.path, diskPath, req.file.mimetype);
    const row = {
      id,
      kind,
      code,
      diskPath: result.diskPath,
      publicUrl: result.publicUrl || null,
      localPath: null,
      originalName,
      size: req.file.size,
      mime: req.file.mimetype,
      uploadedAt: new Date().toISOString(),
      interviewDate: interviewDate || null,
      deleteAt,
      transcript: null,
      diskStatus: 'ok'
    };
    const meta = loadMeta();
    meta.unshift(row);
    saveMeta(meta);
    purgeExpired().catch(() => {});
    res.json({
      ok: true,
      mediaId: row.id,
      kind,
      diskPath: result.diskPath,
      publicUrl: result.publicUrl || null,
      originalName,
      size: req.file.size,
      deleteAt,
      canTranscribe: false,
      diskStatus: 'ok',
      note: 'Файл сохранён в локальную папку обучения. Удалим через 7 дней после даты интервью.'
    });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message, details: e.details || null });
  } finally {
    fs.promises.unlink(req.file.path).catch(() => {});
  }
});

app.post('/api/media/transcribe', express.json({ limit: '2mb' }), async (req, res) => {
  const mediaId = (req.body && req.body.mediaId) || '';
  const manualText = ((req.body && req.body.text) || '').trim();
  const meta = loadMeta();
  const row = meta.find(r => r.id === mediaId);

  if (manualText) {
    if (row) {
      row.transcript = manualText;
      row.transcriptSource = 'manual';
      saveMeta(meta);
    }
    return res.json({
      ok: true,
      source: 'manual',
      transcript: manualText,
      message: 'Взяли текст расшифровки, который вы вставили.'
    });
  }

  if (!row) {
    return res.status(404).json({ ok: false, error: 'Сначала загрузите файл на Диск.' });
  }

  if (row.transcript && String(row.transcript).trim().length > 10) {
    return res.json({
      ok: true,
      source: row.transcriptSource || 'cache',
      transcript: row.transcript,
      speech: row.speech || null,
      mediaId: row.id,
      message: 'Взяли уже готовую расшифровку.'
    });
  }

  try {
    const localPath = await ensureLocalMedia(row);
    const result = await runWhisper(localPath);
    row.transcript = result.transcript;
    row.speech = result.speech || null;
    row.transcriptSource = 'whisper';
    row.transcriptAt = new Date().toISOString();
    saveMeta(meta);
    res.json({
      ok: true,
      source: 'whisper',
      model: result.model || WHISPER_MODEL,
      transcript: result.transcript,
      speech: row.speech,
      mediaId: row.id,
      message: 'Расшифровка готова. Текст подставлен для проверки по правилам платформы.'
    });
  } catch (e) {
    res.status(500).json({
      ok: false,
      error: e.message || 'Не удалось расшифровать запись',
      mediaId: row.id,
      hint: 'Можно вставить текст вручную в поле «Текстовая расшифровка» и снова нажать «Проверить».'
    });
  }
});

app.post('/api/media/video-review', express.json(), async (req, res) => {
  const mediaId = String((req.body && req.body.mediaId) || '');
  const meta = loadMeta();
  const row = meta.find(r => r.id === mediaId);
  if (!row) {
    return res.status(404).json({ ok: false, error: 'Сначала загрузи видео.' });
  }
  if (row.videoReview) {
    return res.json({ ok: true, review: row.videoReview, cached: true });
  }
  if (!aiEnabled()) {
    return res.status(503).json({ ok: false, error: 'ИИ не настроен, поэтому поведение в кадре пока не оценивается.' });
  }

  const tmpDir = path.join(CACHE_DIR, `frames_${row.id}_${Date.now().toString(36)}`);
  try {
    const localPath = await ensureLocalMedia(row);
    const frames = await extractFrames(localPath, tmpDir, VIDEO_FRAMES);
    const content = [{ type: 'text', text: `Видео длится ${frames.durationSec} сек. Кадры по порядку:` }];
    for (const f of frames.frames) {
      const b64 = fs.readFileSync(f.path).toString('base64');
      content.push({ type: 'text', text: `Кадр на ${f.t} сек:` });
      content.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } });
    }
    let reply;
    try {
      reply = await aiChat([
        { role: 'system', content: VIDEO_REVIEW_PROMPT },
        { role: 'user', content }
      ], { temperature: 0.2, maxTokens: 900 });
    } catch (e) {
      const network = !e.status || e.status >= 500;
      return res.status(503).json({
        ok: false,
        error: network
          ? `ИИ сейчас недоступен${USE_CURSOR ? '' : ' (часто это выключенный VPN)'}. Разбор речи готов, а разбор поведения в кадре повторится при следующей проверке.`
          : `ИИ не смог разобрать кадры: ${e.message}`
      });
    }
    const parsed = parseJsonReply(reply);
    if (!parsed) {
      return res.status(502).json({ ok: false, error: 'ИИ ответил в неожиданном виде. Попробуй ещё раз.' });
    }
    const review = {
      score: Math.max(0, Math.min(10, Math.round(Number(parsed.score) || 0))),
      summary: String(parsed.summary || ''),
      items: (Array.isArray(parsed.items) ? parsed.items : []).slice(0, 6).map(it => ({
        aspect: String(it.aspect || ''),
        ok: Boolean(it.ok),
        note: String(it.note || '')
      })),
      tips: (Array.isArray(parsed.tips) ? parsed.tips : []).slice(0, 4).map(String),
      frames: frames.frames.length,
      model: AI_MODEL,
      at: new Date().toISOString()
    };
    row.videoReview = review;
    saveMeta(meta);
    res.json({ ok: true, review });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message || 'Не удалось разобрать видео' });
  } finally {
    fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

app.post('/api/assistant/chat', express.json(), async (req, res) => {
  const message = String((req.body && req.body.message) || '').trim();
  const context = String((req.body && req.body.context) || '').trim();
  const vacancy = String((req.body && req.body.vacancy) || '').trim();
  const projectInfo = String((req.body && req.body.projectInfo) || '').trim();
  const customerInfo = String((req.body && req.body.customerInfo) || '').trim();
  if (message.length < 2) {
    return res.status(400).json({ ok: false, error: 'Напишите вопрос ассистенту.' });
  }
  const fallbackReply = buildRuleBasedReply(message, context);

  if (!aiEnabled()) {
    return res.json({
      ok: true,
      reply: fallbackReply,
      mode: 'rules',
      note: 'AI пока не настроен, поэтому отвечает встроенный помощник по правилам платформы.'
    });
  }

  const systemPrompt = [
    'Ты помощник платформы подготовки к собеседованию NextGen EDU.',
    'Твоя задача: отвечать кратко, по-русски, очень понятно, как тренер для нетехнического сотрудника.',
    'Не заменяй правила платформы, а усиливай их.',
    'Опирайся на структуру ответа: ситуация → действия → результат.',
    'В самопрезентации держи логику: кто я → опыт → личный вклад → инструменты → результат → почему подхожу.',
    'Если вопрос про трудоустройство/офер, не советуй ругать текущего работодателя и не советуй обещать немедленный уход.',
    'Если видишь контекст вакансии или проекта, используй его и приводи 1 короткий пример фразы под этот контекст.',
    'Пиши без воды. Лучше 3-6 коротких пунктов или 1 короткий шаблон.',
    'Если данных мало, сначала честно скажи, чего не хватает, но всё равно дай полезный черновик ответа.'
  ].join('\n');

  const userPrompt = [
    `Вопрос сотрудника: ${message}`,
    vacancy ? `Текст вакансии / требования: ${vacancy}` : '',
    projectInfo ? `Контекст проекта: ${projectInfo}` : '',
    customerInfo ? `Особенности заказчика: ${customerInfo}` : '',
    context ? `Текущая расшифровка или черновик ответа сотрудника: ${context}` : '',
    `Базовые правила платформы, которые нельзя игнорировать:
- личный вклад должен звучать явно ("я сделал/сделала", а не только "мы")
- нужен результат для заказчика
- в ответе нужна структура, а не поток мыслей
- если можно, приведи 1 короткий пример удачной фразы`
  ].filter(Boolean).join('\n\n');

  try {
    const reply = await aiChat([
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt }
    ], { temperature: 0.25, maxTokens: 700 });

    res.json({
      ok: true,
      reply,
      mode: 'ai+rules',
      note: `Ответ подготовлен через ${AI_MODEL} с опорой на правила платформы.`
    });
  } catch (e) {
    res.json({
      ok: true,
      reply: fallbackReply,
      mode: 'rules-fallback',
      note: `AI временно не ответил, поэтому сработал встроенный помощник.`
    });
  }
});

app.post('/api/maintenance/purge', async (_req, res) => {
  try {
    const stats = await purgeExpired();
    res.json({ ok: true, ...stats });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.get('/api/maintenance/purge', async (_req, res) => {
  try {
    const stats = await purgeExpired();
    res.json({ ok: true, ...stats });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.use((err, _req, res, _next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ ok: false, error: 'Файл слишком большой (лимит 500 МБ).' });
  }
  res.status(500).json({ ok: false, error: err.message || 'Ошибка сервера' });
});

const LOGIN_PAGE = `<!DOCTYPE html>
<html lang="ru"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>NextGen · Вход</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:"Segoe UI",Arial,sans-serif;color:#1e293b;
    background:radial-gradient(circle at 10% 0,rgba(255,255,255,.18),transparent 28%),linear-gradient(135deg,#1e3a5f,#2563eb)}
  .card{width:min(420px,calc(100% - 32px));background:#fff;border-radius:22px;padding:28px;box-shadow:0 18px 48px rgba(15,23,42,.25)}
  .brand{display:flex;align-items:center;gap:10px;font-weight:900;margin-bottom:18px}
  .ng{width:36px;height:36px;border-radius:12px;display:grid;place-items:center;background:#dbeafe;color:#1d4ed8;font-size:13px}
  h1{margin:0 0 6px;font-size:22px;letter-spacing:-.02em}
  p{margin:0 0 16px;color:#64748b;line-height:1.45}
  label{display:block;margin:0 0 6px;font-size:12px;font-weight:900;color:#64748b;text-transform:uppercase;letter-spacing:.06em}
  input{width:100%;padding:12px;border:1px solid #e2e8f0;border-radius:12px;font:inherit;font-weight:700;outline:none}
  input:focus{border-color:#2563eb}
  button{margin-top:14px;width:100%;border:0;border-radius:12px;padding:12px;background:#2563eb;color:#fff;font:inherit;font-weight:900;cursor:pointer}
  button:disabled{opacity:.6}
  .err{margin-top:10px;color:#991b1b;font-weight:700;min-height:1.2em}
</style></head>
<body><form class="card" id="f">
  <div class="brand"><span class="ng">NG</span><span>NextGen EDU</span></div>
  <h1>Вход на платформу</h1>
  <p>Введи пароль доступа. Он есть в письме от куратора.</p>
  <label for="code">Пароль</label>
  <input id="code" type="password" autocomplete="current-password" autofocus required>
  <button id="b" type="submit">Войти</button>
  <div class="err" id="e"></div>
</form>
<script>
  document.getElementById('f').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const b = document.getElementById('b'), e = document.getElementById('e');
    b.disabled = true; e.textContent = '';
    try {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: document.getElementById('code').value }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) { e.textContent = d.error || 'Не получилось войти'; return; }
      const next = new URLSearchParams(location.search).get('next') || '/primer_rm_sotrudnik.html';
      const safe = next.startsWith('/') && !next.startsWith('//') ? next : '/';
      location.replace(safe + location.hash);
    } catch (_) { e.textContent = 'Нет связи с сервером'; }
    finally { b.disabled = false; }
  });
</script></body></html>`;

if (!fs.existsSync(path.join(__dirname, 'uploads'))) {
  fs.mkdirSync(path.join(__dirname, 'uploads'), { recursive: true });
}
if (!fs.existsSync(CACHE_DIR)) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
}

app.listen(PORT, HOST, () => {
  console.log(`NextGen server: http://127.0.0.1:${PORT}`);
  console.log(ACCESS_CODE ? 'Пароль доступа: включён' : 'Пароль доступа: выключен (ACCESS_CODE не задан)');
  console.log(`Открой платформу: http://127.0.0.1:${PORT}/primer_rm_sotrudnik.html`);
  console.log(`Папка на Диске: ${FOLDER}`);
  console.log(`Расшифровка речи: Whisper (${WHISPER_MODEL}) через ${PYTHON_BIN}`);
  console.log(aiEnabled() ? `AI чат: ${AI_MODEL} через ${USE_CURSOR ? 'Cursor SDK' : AI_BASE_URL}` : 'AI чат: не настроен');
  console.log(TOKEN ? 'Токен Диска: найден в .env' : 'Токен Диска: НЕ найден — создайте server/.env');
  purgeExpired().catch(() => {});
  setInterval(() => { purgeExpired().catch(() => {}); }, 15 * 60 * 1000);
});
