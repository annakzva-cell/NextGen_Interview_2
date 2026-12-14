'use strict';

const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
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
const WHISPER_MODEL = (process.env.WHISPER_MODEL || 'small').trim() || 'small';
const PYTHON_BIN = (process.env.PYTHON_BIN || 'python').trim() || 'python';
const AI_BASE_URL = (process.env.AI_BASE_URL || '').trim().replace(/\/+$/, '');
const AI_API_KEY = (process.env.AI_API_KEY || '').trim();
const AI_MODEL = (process.env.AI_MODEL || 'claude-sonnet-5').trim() || 'claude-sonnet-5';

const upload = multer({
  dest: path.join(__dirname, 'uploads'),
  limits: { fileSize: MAX_BYTES }
});

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.static(ROOT));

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

async function aiChat(messages, options = {}) {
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

function runWhisper(localPath) {
  return new Promise((resolve, reject) => {
    const args = [WHISPER_SCRIPT, localPath, WHISPER_MODEL];
    const child = spawn(PYTHON_BIN, args, {
      cwd: __dirname,
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Расшифровка слишком долгая (больше 10 минут). Попробуй более короткий файл.'));
    }, 10 * 60 * 1000);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(e.message || 'Не удалось запустить Python для расшифровки'));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const lines = out.trim().split(/\r?\n/).filter(Boolean);
      const last = lines[lines.length - 1] || '';
      let data = null;
      try { data = JSON.parse(last); } catch (_) { data = null; }
      if (data && data.ok && data.transcript) return resolve(data);
      if (data && data.error) return reject(new Error(data.error));
      const tail = (err || out || '').trim().split(/\r?\n/).slice(-3).join(' ');
      reject(new Error(tail || `Расшифровка завершилась с ошибкой (код ${code})`));
    });
  });
}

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
      mediaId: row.id,
      message: 'Взяли уже готовую расшифровку.'
    });
  }

  try {
    const localPath = await ensureLocalMedia(row);
    const result = await runWhisper(localPath);
    row.transcript = result.transcript;
    row.transcriptSource = 'whisper';
    row.transcriptAt = new Date().toISOString();
    saveMeta(meta);
    res.json({
      ok: true,
      source: 'whisper',
      model: result.model || WHISPER_MODEL,
      transcript: result.transcript,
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

if (!fs.existsSync(path.join(__dirname, 'uploads'))) {
  fs.mkdirSync(path.join(__dirname, 'uploads'), { recursive: true });
}
if (!fs.existsSync(CACHE_DIR)) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
}

app.listen(PORT, () => {
  console.log(`NextGen server: http://127.0.0.1:${PORT}`);
  console.log(`Открой платформу: http://127.0.0.1:${PORT}/primer_rm_sotrudnik.html`);
  console.log(`Папка на Диске: ${FOLDER}`);
  console.log(`Расшифровка речи: Whisper (${WHISPER_MODEL}) через ${PYTHON_BIN}`);
  console.log(aiEnabled() ? `AI чат: ${AI_MODEL} через ${AI_BASE_URL}` : 'AI чат: не настроен');
  console.log(TOKEN ? 'Токен Диска: найден в .env' : 'Токен Диска: НЕ найден — создайте server/.env');
  purgeExpired().catch(() => {});
  setInterval(() => { purgeExpired().catch(() => {}); }, 15 * 60 * 1000);
});
