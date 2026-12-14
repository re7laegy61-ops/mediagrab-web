# محمّل الميديا · MediaGrab Web

نسخة **بدون سيرفر** من MediaGrab: صفحة ساكنة واحدة بتشتغل كلها جوّه متصفح الموبايل.
مفيش Python، مفيش Docker، مفيش استضافة مدفوعة، ومفيش كارت ائتمان. ارفع الملفات على GitHub Pages وخلاص.

A **server-less** MediaGrab: one static page that does everything in the phone browser.
No Python, no Docker, no paid host, no credit card. Push to GitHub Pages and done.

- **الرابط · Live:** https://re7laegy61-ops.github.io/mediagrab-web/
- **الكود · Source:** https://github.com/re7laegy61-ops/mediagrab-web

---

## إزاي بتشتغل · How it works

الصفحة بتستخدم المتصفح نفسه في كل خطوة:

1. **روابط الملفات المباشرة** (`.mp4 .mp3 .webm .jpg ...`) — الصفحة بتنزّل الملف بـ `fetch` + Blob، ومفيش أي خدمة خارجية في الطريق.
2. **مواقع الفيديو** — الصفحة بتنادي خدمتين مفتوحتين مباشرة من المتصفح:
   - **نسخ [cobalt](https://github.com/imputnet/cobalt) العامة** — `POST <instance>/` بجسم `{url, videoQuality, downloadMode}`.
   - **[gendownload](https://gendownload.com/api-docs)** — `POST /api/extract` وبترجّع قايمة صيغ بروابط جاهزة.

كل القايمة في مكان واحد في أول `app.js`:

```js
const COBALT_INSTANCES = [
  'https://cobaltapi.cjs.nz',
  'https://rue-cobalt.xenon.zone',
];
const GENDOWNLOAD = 'https://gendownload.com';
```

عايز تبدّل النسخة؟ عدّل `COBALT_INSTANCES` وخلاص. النسخ اللي فيها Turnstile أو API key
مش هتشتغل من صفحة ساكنة لأنها محتاجة مفتاح بيتولّد من دومينها هي.

---

## اللي بيشتغل واللي لأ (اتجرّب فعليًا 2026-12-14)

| الحالة | النتيجة |
|---|---|
| رابط ملف مباشر (MP4/MP3/WebM) | ✅ بينزل من غير أي خدمة خارجية |
| TikTok | ✅ عن طريق `cobaltapi.cjs.nz` — نزّلنا ملف mp4 حقيقي (2.9MB · h264+aac) |
| YouTube صوت (MP3) | ✅ عن طريق gendownload |
| YouTube فيديو قصير | ✅ عن طريق gendownload (فيديو 19 ثانية نزل فعليًا) |
| YouTube فيديو طويل/عالي الجودة | ❌ الطلب بيعلّق — الخدمة بتعيد ترميز الملف وبتاخد وقت أطول من مهلة المتصفح |
| Instagram · X · SoundCloud · Reddit | ❌ الخدمات العامة بترفض (محتاجة تسجيل دخول) |

**CORS:** لو الخدمة مش بتسمح للمتصفح يجيب الملف، الصفحة بتقول كده بصراحة وبتدّي
زرار "افتح رابط التحميل" علشان المتصفح نفسه ينزّل الملف. مفيش فشل صامت.

**الخصوصية:** أي رابط بتلصقه بيتبعت للخدمة اللي بتفكّه (cobalt أو gendownload).
الصفحة نفسها مش بتخزّن حاجة ومفيش تتبع.

**الاستخدام:** نزّل بس المحتوى اللي تملكه أو المسموح بتحميله.

---

## بنية المشروع · Layout

```
index.html   الصفحة (RTL عربي)
style.css    تصميم Night Studio (فحمي + لايم #D9FF3D)
app.js       المحرّكات + التحميل + الحالات كلها
fonts/       IBM Plex Sans Arabic + Space Grotesk محمّلين محليًا
```

## تشغيل محلي · Local run

```bash
python3 -m http.server 8000    # أو أي سيرفر ملفات ساكنة
# افتح http://localhost:8000
```
