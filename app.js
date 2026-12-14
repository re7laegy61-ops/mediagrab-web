// ===========================================================================
// MediaGrab Web — كل حاجة بتحصل جوّه المتصفح. مفيش سيرفر ومفيش Python.
// ---------------------------------------------------------------------------
// 1) ENGINES  ←  المكان الوحيد اللي بيتغيّر لو عايز تبدّل الخدمة أو تضيف نسخة.
// 2) helpers
// 3) تحليل الرابط (analyze)
// 4) التحميل (download)
// ===========================================================================

/* ==========================================================================
   1) ENGINES — قايمة نسخ cobalt المفتوحة، والخدمة اللي بترجّع ملفات مباشرة.
   --------------------------------------------------------------------------
   cobalt (v11 API): POST <instance>/  مع {url, videoQuality, downloadMode}
   - أي نسخة شغالة بتقبل CORS من أي دومين، وبترجّع status = tunnel / redirect.
   - النسخ اللي فيها turnstile أو API key مش هتشتغل من صفحة ساكنة، ومكتوبة هنا
     بس علشان تبقى معروفة — أول خطأ منها بيظهر في الرسالة.

   اللي اتجرّب فعليًا بتاريخ 2026-12-14:
     https://cobaltapi.cjs.nz        → TikTok ✓ (نزّلنا ملف mp4 حقيقي 2.9MB)
                                       YouTube ✗ (error.api.youtube.login)
     https://rue-cobalt.xenon.zone   → حاجز Cloudflare على المتصفح، مش بيوصل

   عايز تضيف نسختك؟ ضيف لينكها هنا وخلاص:
     'https://cobalt.example.com',
   ========================================================================== */
const COBALT_INSTANCES = [
  'https://cobaltapi.cjs.nz',
  'https://rue-cobalt.xenon.zone',
];

// خدمة بترجّع روابط ملفات جاهزة (YouTube · TikTok · غيرها).
// POST /api/extract {url} → {title, thumbnail, duration, formats:[{label,type,ext,url}]}
const GENDOWNLOAD = 'https://gendownload.com';

const COBALT_TIMEOUT_MS = 25000;
const EXTRACT_TIMEOUT_MS = 45000;
const BLOB_LIMIT = 180 * 1024 * 1024;   // أكبر من كده نسلّم التحميل للمتصفح

// روابط الملفات المباشرة مش محتاجة أي خدمة خارجية
const DIRECT_RE = /\.(mp4|m4v|webm|mov|mkv|mp3|m4a|aac|ogg|oga|opus|wav|flac|gif|jpe?g|png|webp|avif|pdf)(\?|#|$)/i;
const YOUTUBE_RE = /(^|\.)youtu\.?be(\.|$)|youtube\.com|youtube-nocookie\.com/i;

/* ==========================================================================
   2) helpers
   ========================================================================== */
const $ = (id) => document.getElementById(id);

const el = {
  url: $('url'), paste: $('paste'), analyze: $('analyze'), hint: $('hint'),
  result: $('result'), thumb: $('thumb'), duration: $('duration'),
  title: $('title'), meta: $('meta'), engine: $('engine'), formats: $('formats'),
  download: $('download'), progress: $('progress'), bar: $('bar'), pstat: $('pstat'),
  fallback: $('fallback'), fallbackLink: $('fallback-link'),
};

let current = null;    // نتيجة التحليل
let selected = null;   // الصيغة المختارة

class EngineError extends Error {
  constructor(lines) { super('engine'); this.lines = lines || []; }
}

function showHint(msg, kind = 'error', detail = null) {
  el.hint.hidden = false;
  el.hint.className = 'hint' + (kind === 'error' ? '' : ' ' + kind);
  el.hint.textContent = msg;
  if (detail) {
    const box = document.createElement('details');
    box.className = 'raw';
    const sum = document.createElement('summary');
    sum.textContent = 'تفاصيل تقنية';
    const pre = document.createElement('pre');
    pre.textContent = String(detail).slice(0, 900);
    box.append(sum, pre);
    el.hint.appendChild(box);
  }
}

function clearHint() { el.hint.hidden = true; el.hint.textContent = ''; el.hint.className = 'hint'; }

function fmtDuration(sec) {
  if (!sec) return '';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
           : `${m}:${String(r).padStart(2, '0')}`;
}

function fmtSize(bytes) {
  if (!bytes || bytes < 1) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0, n = bytes;
  while (n >= 1024 && i < 3) { n /= 1024; i++; }
  return `${n.toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
}

function extOf(name) {
  const m = String(name || '').match(/\.([a-z0-9]{2,5})(\?|#|$)/i);
  return m ? m[1].toLowerCase() : '';
}

function safeName(base, ext) {
  let n = String(base || 'mediagrab').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!n) n = 'mediagrab';
  n = n.slice(0, 80);
  const e = ext || 'mp4';
  return n.toLowerCase().endsWith('.' + e) ? n : `${n}.${e}`;
}

async function fetchWithTimeout(url, opts, ms) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, Object.assign({}, opts, { signal: ctrl.signal }));
  } finally {
    clearTimeout(t);
  }
}

async function safeJSON(res) {
  try { return await res.json(); } catch (_) { return null; }
}

// رسالة مفهومة لأخطاء الشبكة — وأهمها CORS
function networkErr(err, host) {
  if (err && err.name === 'AbortError') return `${host}: مفيش رد في الوقت المسموح`;
  return `${host}: المتصفح مش قادر يوصله (شبكة أو CORS)`;
}

const COBALT_ERRORS = {
  'error.api.youtube.login': 'يوتيوب طلب تسجيل دخول من النسخة دي',
  'error.api.youtube.token': 'يوتيوب رفض الطلب',
  'error.api.auth.jwt.missing': 'النسخة دي عايزة مفتاح دخول (turnstile)',
  'error.api.auth.jwt.invalid': 'النسخة دي عايزة مفتاح دخول (turnstile)',
  'error.api.auth.apikey.missing': 'النسخة دي عايزة API key',
  'error.api.rate_exceeded': 'النسخة دي وصلت حد الطلبات',
  'error.api.fetch.empty': 'الموقع رجّع صفحة فاضية — غالبًا محتاج تسجيل دخول',
  'error.api.fetch.fail': 'الموقع رفض الطلب',
  'error.api.fetch.rate': 'الموقع رفض بسبب كثرة الطلبات',
  'error.api.content.video.unavailable': 'الفيديو مش متاح',
  'error.api.link.unsupported': 'الموقع ده مش مدعوم',
  'error.api.link.invalid': 'الرابط مش مفهوم',
  'error.api.unsupported': 'الخدمة مش بتدعم الطلب ده',
};

function cobaltErrText(code) { return COBALT_ERRORS[code] || code || 'خطأ غير معروف'; }

/* ==========================================================================
   3) تحليل الرابط
   ========================================================================== */
el.analyze.addEventListener('click', analyze);
el.url.addEventListener('keydown', (e) => { if (e.key === 'Enter') analyze(); });

el.paste.addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text) { el.url.value = text.trim(); el.url.focus(); }
  } catch (_) {
    el.url.focus();
    showHint('المتصفح مش سامح باللصق التلقائي. اضغط مطوّل في الخانة واختار "لصق".', 'info');
  }
});

async function analyze() {
  const url = el.url.value.trim();
  clearHint();
  el.fallback.hidden = true;
  if (!url) { showHint('الصق رابط أولاً.'); el.url.focus(); return; }
  let parsed;
  try { parsed = new URL(url); } catch (_) { showHint('الرابط مش صحيح — لازم يبدأ بـ https://'); return; }
  if (!/^https?:$/.test(parsed.protocol)) { showHint('الرابط لازم يبدأ بـ http أو https.'); return; }

  el.analyze.disabled = true;
  el.analyze.classList.add('loading');
  el.analyze.textContent = 'بيحلل...';
  el.result.hidden = true;

  try {
    const info = await resolve(parsed.href);
    current = info;
    render(info);
  } catch (err) {
    if (err instanceof EngineError) {
      showHint('مفيش خدمة قدرت تجيب الرابط ده دلوقتي. جرّب رابط تاني، أو رابط ملف مباشر.', 'error', err.lines.join('\n'));
    } else {
      showHint(err && err.message ? err.message : 'حصل خطأ غير متوقع.', 'error', err && err.stack);
    }
  } finally {
    el.analyze.disabled = false;
    el.analyze.classList.remove('loading');
    el.analyze.textContent = 'تحليل';
  }
}

async function resolve(href) {
  if (DIRECT_RE.test(href)) return directInfo(href);

  const engines = YOUTUBE_RE.test(href)
    ? [gendownloadInfo, cobaltInfo]      // يوتيوب: cobalt معروف إنه بيرفض من النسخ العامة
    : [cobaltInfo, gendownloadInfo];

  const lines = [];
  for (const engine of engines) {
    try {
      const info = await engine(href);
      if (info && info.formats && info.formats.length) return info;
      lines.push(`${engine.name}: رجّع بدون صيغ`);
    } catch (err) {
      if (err instanceof EngineError) lines.push(...err.lines);
      else lines.push(`${engine.name}: ${err && err.message ? err.message : err}`);
    }
  }
  throw new EngineError(lines);
}

function directInfo(href) {
  const path = new URL(href).pathname;
  const name = decodeURIComponent(path.split('/').filter(Boolean).pop() || 'file');
  const ext = extOf(name);
  const isAudio = /^(mp3|m4a|aac|ogg|oga|opus|wav|flac)$/i.test(ext);
  return {
    engine: 'رابط مباشر',
    title: name,
    thumbnail: /^(jpe?g|png|webp|avif|gif)$/i.test(ext) ? href : '',
    duration: 0,
    metaBits: ['ملف مباشر', ext ? ext.toUpperCase() : ''],
    formats: [{
      id: 'direct', label: 'الملف الأصلي', sub: ext ? ext.toUpperCase() : 'ملف',
      kind: isAudio ? 'audio' : 'video', url: href, ext: ext || '', size: 0,
    }],
  };
}

/* ---------- cobalt ---------- */
async function cobaltInfo(href) {
  const lines = [];
  for (const raw of COBALT_INSTANCES) {
    const base = raw.replace(/\/+$/, '');
    const host = base.replace(/^https?:\/\//, '');
    try {
      const res = await fetchWithTimeout(base + '/', {
        method: 'POST',
        headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: href,
          videoQuality: '720',
          downloadMode: 'auto',
          filenameStyle: 'basic',
        }),
      }, COBALT_TIMEOUT_MS);

      const data = await safeJSON(res);
      if (!data) { lines.push(`${host}: رد مش مفهوم (HTTP ${res.status})`); continue; }
      if (!res.ok || data.status === 'error') {
        const code = data && data.error && data.error.code;
        lines.push(`${host}: ${cobaltErrText(code)}`);
        continue;
      }

      const formats = cobaltFormats(data);
      if (!formats.length) { lines.push(`${host}: مفيش صيغة متاحة`); continue; }

      const filename = data.filename || '';
      return {
        engine: host,
        title: filename ? filename.replace(/\.[a-z0-9]{2,5}$/i, '') : href,
        thumbnail: '',
        duration: 0,
        metaBits: ['عن طريق نسخة cobalt عامة'],
        formats,
      };
    } catch (err) {
      lines.push(networkErr(err, host));
    }
  }
  throw new EngineError(lines.length ? lines : ['cobalt: مفيش نسخة متاحة']);
}

function cobaltFormats(data) {
  const out = [];
  const push = (label, sub, kind, url, filename) => {
    if (!url) return;
    out.push({
      id: 'c' + out.length, label, sub, kind,
      url, ext: extOf(filename || url) || (kind === 'audio' ? 'mp3' : 'mp4'),
      size: Number(data.audioSize || 0) || 0, filename: filename || '',
    });
  };

  if (data.status === 'picker' && Array.isArray(data.picker)) {
    data.picker.forEach((p, i) => {
      const isAudio = p.type === 'audio';
      push(isAudio ? 'صوت بس' : `فيديو ${i + 1}`,
           isAudio ? 'mp3 / m4a' : (p.thumb ? 'فيديو' : 'فيديو'),
           isAudio ? 'audio' : 'video', p.url, data.filename || '');
    });
    return out;
  }
  if (data.url) {
    push('الفيديو', (data.filename || '').split('.').pop() || 'mp4', 'video', data.url, data.filename);
  }
  return out;
}

/* ---------- gendownload ---------- */
async function gendownloadInfo(href) {
  const host = GENDOWNLOAD.replace(/^https?:\/\//, '');
  let res;
  try {
    res = await fetchWithTimeout(GENDOWNLOAD + '/api/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ url: href }),
    }, EXTRACT_TIMEOUT_MS);
  } catch (err) {
    throw new EngineError([networkErr(err, host)]);
  }

  const data = await safeJSON(res);
  if (!data) throw new EngineError([`${host}: رد مش مفهوم (HTTP ${res.status})`]);
  if (!res.ok) throw new EngineError([`${host}: ${data.error || 'HTTP ' + res.status}`]);
  if (!Array.isArray(data.formats) || !data.formats.length) {
    throw new EngineError([`${host}: مفيش صيغة متاحة`]);
  }

  const formats = data.formats.map((f, i) => {
    const isAudio = f.type === 'audio';
    const ext = (f.ext || '').toLowerCase();
    return {
      id: 'g' + i,
      label: f.label || (isAudio ? 'صوت' : 'فيديو'),
      sub: [ext ? ext.toUpperCase() : '', isAudio ? 'صوت' : 'فيديو'].filter(Boolean).join(' · '),
      kind: isAudio ? 'audio' : 'video',
      url: f.url,
      ext: ext || (isAudio ? 'mp3' : 'mp4'),
      size: 0,          // الخدمة بتدّي حجم تقديري مش دقيق، فمش بنعرضه
      filename: '',
    };
  });

  return {
    engine: host,
    title: data.title || href,
    thumbnail: data.thumbnail || '',
    duration: data.duration || 0,
    metaBits: [data.author, data.source].filter(Boolean),
    formats,
  };
}

/* ==========================================================================
   4) العرض والتحميل
   ========================================================================== */
function render(info) {
  el.title.textContent = info.title || 'بدون عنوان';
  el.duration.textContent = fmtDuration(info.duration);

  const bits = [];
  (info.metaBits || []).forEach((b) => { if (b) bits.push(b); });
  if (info.duration) bits.push(fmtDuration(info.duration));
  el.meta.textContent = bits.join(' · ');
  el.engine.textContent = info.engine ? `الخدمة: ${info.engine}` : '';

  const wrap = el.thumb.parentElement;
  if (info.thumbnail) {
    el.thumb.src = info.thumbnail;
    el.thumb.style.display = '';
    wrap.classList.remove('noimg');
  } else {
    el.thumb.removeAttribute('src');
    el.thumb.style.display = 'none';
    wrap.classList.add('noimg');
  }

  el.formats.innerHTML = '';
  selected = null;
  el.download.disabled = true;
  el.download.textContent = 'تحميل';
  el.progress.hidden = true;
  el.fallback.hidden = true;
  el.bar.style.width = '0%';

  (info.formats || []).forEach((f, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'fmt';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', 'false');
    b.dataset.id = f.id;
    if (f.kind === 'audio') b.classList.add('wide');
    const strong = document.createElement('strong');
    strong.textContent = f.label;
    b.appendChild(strong);
    if (f.sub) {
      const small = document.createElement('small');
      small.textContent = f.sub;
      small.dir = /[\u0600-\u06FF]/.test(f.sub) ? 'rtl' : 'ltr';
      b.appendChild(small);
    }
    b.addEventListener('click', () => select(b));
    el.formats.appendChild(b);
    if (i === 0) select(b);
  });

  el.result.hidden = false;
  el.result.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function select(btn) {
  [...el.formats.children].forEach((b) => b.setAttribute('aria-checked', 'false'));
  btn.setAttribute('aria-checked', 'true');
  selected = (current.formats || []).find((f) => f.id === btn.dataset.id) || null;
  el.download.disabled = false;
  el.download.textContent = 'تحميل';
  el.progress.hidden = true;
  el.fallback.hidden = true;
}

el.download.addEventListener('click', () => { download(); });

async function download() {
  if (!current || !selected) return;
  clearHint();
  el.fallback.hidden = true;
  const fmt = selected;
  const filename = safeName(fmt.filename || current.title, fmt.ext || 'mp4');

  el.download.disabled = true;
  el.download.classList.add('loading');
  el.download.textContent = 'بيجهّز الملف...';
  el.progress.hidden = false;
  el.bar.style.width = '3%';
  el.pstat.textContent = 'بنجرّب نجيب الملف من المتصفح مباشرة...';

  // كبير أوي على الذاكرة؟ سلّم التحميل للمتصفح من الأول
  if (fmt.size && fmt.size > BLOB_LIMIT) {
    handOff(fmt, filename, 'الملف كبير، فسلمناه لمتصفح الموبايل ينزّله بنفسه.');
    return;
  }

  try {
    const blob = await fetchBlob(fmt.url, (pct, got, total) => {
      if (pct == null) {
        el.bar.style.width = '35%';
        el.pstat.textContent = 'بيجيب الملف...';
        return;
      }
      el.bar.style.width = `${Math.max(3, Math.min(97, pct))}%`;
      el.pstat.textContent = total
        ? `بيجيب الملف... ${Math.round(pct)}% · ${fmtSize(got)} من ${fmtSize(total)}`
        : `بيجيب الملف... ${fmtSize(got)}`;
    });

    const name = blobFilename(blob, filename);
    saveBlob(blob, name);
    done(`جاهز · ${fmtSize(blob.size)} — التحميل بدأ في جهازك`);
  } catch (err) {
    // CORS أو رفض من السيرفر: منسيبش المستخدم في نص الطريق، بنشرح ونعرض زرار
    handOff(fmt, filename, corsMessage(err, fmt.url));
  }
}

function corsMessage(err, url) {
  const host = (() => { try { return new URL(url).host; } catch (_) { return url; } })();
  const why = err && err.name === 'AbortError' ? 'الطلب خد وقت أطول من المسموح'
            : err && /HTTP 4|HTTP 5/.test(err.message) ? `السيرفر رد بـ ${err.message.replace('HTTP ', '')}`
            : 'السيرفر مش بيسمح للمتصفح يجيب الملف مباشرة (CORS)';
  return `مش قادرين نجيب الملف جوّه الصفحة: ${why} (${host}). التحميل بيتحوّل لمتصفحك — دوس الزرار تحت.`;
}

function handOff(fmt, filename, message) {
  el.download.classList.remove('loading');
  el.download.textContent = 'تحميل';
  el.download.disabled = false;
  el.progress.hidden = true;
  el.bar.style.width = '0%';
  el.fallbackLink.href = fmt.url;
  el.fallbackLink.textContent = 'افتح رابط التحميل';
  el.fallbackLink.setAttribute('download', filename);
  el.fallback.hidden = false;
  showHint(message, 'info');
}

async function fetchBlob(url, onProgress) {
  const res = await fetch(url, { mode: 'cors', credentials: 'omit', cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status);

  const total = Number(res.headers.get('content-length')
    || res.headers.get('estimated-content-length') || 0);

  if (!res.body || !res.body.getReader) {
    onProgress(null, 0, total);
    return await res.blob();
  }

  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress(total ? (got / total) * 100 : null, got, total);
  }
  const blob = new Blob(chunks, { type: res.headers.get('content-type') || '' });
  blob._name = parseFilename(res.headers.get('content-disposition'));
  return blob;
}

function parseFilename(cd) {
  if (!cd) return '';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  if (star) { try { return decodeURIComponent(star[1]); } catch (_) {} }
  const plain = /filename="?([^";]+)"?/i.exec(cd);
  return plain ? plain[1] : '';
}

function blobFilename(blob, fallback) {
  const fromHeader = blob && blob._name ? safeName(blob._name.replace(/\.[a-z0-9]{2,5}$/i, ''), extOf(blob._name) || 'mp4') : '';
  return fromHeader || fallback;
}

function saveBlob(blob, name) {
  const a = document.createElement('a');
  const href = URL.createObjectURL(blob);
  a.href = href;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60000);
}

function done(msg) {
  el.bar.style.width = '100%';
  el.pstat.textContent = msg;
  el.download.classList.remove('loading');
  el.download.textContent = 'تحميل تاني';
  el.download.disabled = false;
  showHint('الملف نزل في جهازك. لو مش لاقيه، بص في مجلد التنزيلات في المتصفح.', 'ok');
}

/* ---------- مشاركة الرابط ---------- */
const pre = new URLSearchParams(location.search).get('u');
if (pre) { el.url.value = pre; }
