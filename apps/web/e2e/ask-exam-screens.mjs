// The windows Ask ZOOD's work exam shows the real model (`packages/ui/src/ask/exam.work.cases.ts`):
// each is drawn here as a maximised window on a Full HD screen, at the sizes real apps use, and kept
// as a PNG in `packages/ui/src/ask/exam.screens`. The exam's engine makes each as small as the
// host's own picture of the screen before the model sees it, so the letters are as small for the
// model as they are in the app.
//
// Run only when a window changes:  node e2e/ask-exam-screens.mjs  (CHROMIUM=… names another browser).
// A changed picture is a new question: record the exam again with the real models after it.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launch } from './askHost.mjs';

const out = fileURLToPath(new URL('../../../packages/ui/src/ask/exam.screens/', import.meta.url));
const fonts = fileURLToPath(new URL('../../../tests/fonts/static/', import.meta.url));
await mkdir(out, { recursive: true });

const base = `
  @font-face { font-family: Ui; src: url('file://${fonts}Inter-Regular-static.ttf'); }
  @font-face { font-family: UiArabic; src: url('file://${fonts}NotoSansArabic-Regular-static.ttf'); }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; }
  body { font: 15px/1.5 Ui, UiArabic, sans-serif; color: #1f1f1f; background: #f3f3f3; display: flex; flex-direction: column; }
  .bar { height: 40px; background: #2b579a; color: #fff; display: flex; align-items: center; padding: 0 16px; gap: 12px; font-size: 14px; }
  .bar .dots { margin-inline-start: auto; letter-spacing: 14px; }
  .tools { height: 44px; background: #fff; border-bottom: 1px solid #d6d6d6; display: flex; align-items: center; gap: 22px; padding: 0 18px; color: #444; font-size: 14px; }
  .main { flex: 1; display: flex; min-height: 0; }
  .side { width: 300px; background: #fafafa; border-inline-end: 1px solid #dcdcdc; padding: 14px 0; font-size: 14px; }
  .side div { padding: 9px 18px; }
  .side .on { background: #dfe9f7; font-weight: 600; }
  .page { flex: 1; background: #fff; padding: 34px 48px; overflow: hidden; }
  h1 { font-size: 24px; margin: 0 0 6px; font-weight: 600; }
  h2 { font-size: 18px; margin: 22px 0 8px; font-weight: 600; }
  .meta { color: #5f5f5f; font-size: 14px; margin-bottom: 20px; }
  p { margin: 0 0 12px; max-width: 900px; }
  table { border-collapse: collapse; margin-top: 10px; }
  td, th { border: 1px solid #cfcfcf; padding: 8px 18px; text-align: start; font-size: 15px; }
  th { background: #f0f0f0; font-weight: 600; }
  button { font: inherit; padding: 8px 20px; border: 1px solid #8a8a8a; border-radius: 4px; background: #fff; }
  button.main-action { background: #2b579a; color: #fff; border-color: #2b579a; }
  label { display: block; margin: 16px 0 6px; font-weight: 600; }
  input { font: inherit; width: 420px; padding: 8px 10px; border: 1px solid #9a9a9a; border-radius: 4px; }
`;
const page = (title, body, { dir = 'ltr', colour = '#2b579a', tools = '' } = {}) => `<!doctype html><html dir="${dir}"><meta charset="utf-8"><style>${base}</style>
  <body><div class="bar" style="background:${colour}"><span>${title}</span><span class="dots">— ☐ ✕</span></div>
  ${tools ? `<div class="tools">${tools}</div>` : ''}<div class="main">${body}</div></body></html>`;

const screens = {
  // A message box over a spreadsheet: what does it say?
  'error-disk-full': page(
    'Budget 2026.xlsx - Excel',
    `<div class="page" style="background:#e9e9e9;display:flex;align-items:center;justify-content:center">
      <div style="width:560px;background:#fff;border:1px solid #9b9b9b;box-shadow:0 12px 40px rgb(0 0 0 / 28%)">
        <div style="padding:10px 16px;background:#f0f0f0;border-bottom:1px solid #d0d0d0;font-weight:600">Save failed</div>
        <div style="padding:22px 20px 8px">The file "Budget 2026.xlsx" could not be saved because the disk is full.</div>
        <div style="padding:0 20px 18px;color:#555">Free some space on drive C: and try again.</div>
        <div style="padding:12px 16px;display:flex;gap:10px;justify-content:flex-end;background:#f7f7f7;border-top:1px solid #e0e0e0">
          <button class="main-action">Retry</button><button>Cancel</button></div></div></div>`,
    { colour: '#217346', tools: '<span>File</span><span>Home</span><span>Insert</span><span>Formulas</span><span>Data</span><span>Review</span>' },
  ),
  // An invoice open in a PDF reader: the total, the day it is due.
  invoice: page(
    'INV-2041.pdf - PDF reader',
    `<div class="page"><h1>Invoice INV-2041</h1><div class="meta">Al Noor Trading Co. · Riyadh · VAT no. 310 456 789 100 003</div>
      <p>Bill to: Gulf Horizon Contracting, Dammam</p><p>Invoice date: 2 November 2026 &nbsp;·&nbsp; Due date: 30 November 2026</p>
      <table><tr><th>Item</th><th>Qty</th><th>Unit price</th><th>Amount</th></tr>
        <tr><td>Office chairs, ergonomic</td><td>10</td><td>350.00</td><td>3,500.00</td></tr>
        <tr><td>Delivery and assembly</td><td>1</td><td>630.43</td><td>630.43</td></tr>
        <tr><td colspan="3">Subtotal</td><td>4,130.43</td></tr>
        <tr><td colspan="3">VAT 15%</td><td>619.57</td></tr>
        <tr><th colspan="3">Total due</th><th>4,750.00 SAR</th></tr></table>
      <p style="margin-top:22px">Payment by bank transfer to Al Noor Trading Co., IBAN ending 4417.</p></div>`,
    { colour: '#7a1f1f', tools: '<span>Open</span><span>Print</span><span>Zoom</span><span>Search</span>' },
  ),
  // An email asking for something by a day: the double tap drafts the reply from the picture.
  'mail-contract': page(
    'Inbox - sara.alharbi@gulfhorizon.example - Outlook',
    `<div class="side"><div class="on">Inbox</div><div>Drafts</div><div>Sent Items</div><div>Archive</div></div>
     <div class="page"><h1>Signed contract for the Dammam project</h1>
      <div class="meta">From: Sara Al-Harbi &lt;sara.alharbi@gulfhorizon.example&gt; · To: you · Today 9:12</div>
      <p>Hello,</p><p>Thank you for the meeting yesterday. Could you please send me the signed contract by Wednesday? Our finance team needs it before they can release the first payment.</p>
      <p>Also, let me know if the delivery date of 14 December still works for you.</p><p>Best regards,<br>Sara</p></div>`,
    { colour: '#0f6cbd', tools: '<span>New mail</span><span>Reply</span><span>Reply all</span><span>Forward</span><span>Delete</span>' },
  ),
  // A settings page with several buttons: which one saves?
  'settings-buttons': page(
    'Account settings - Company portal',
    `<div class="side"><div>Profile</div><div class="on">Notifications</div><div>Security</div><div>Billing</div></div>
     <div class="page"><h1>Notifications</h1><div class="meta">Choose what you are told about, and how.</div>
      <label>Email for alerts</label><input value="finance@alnoor.example">
      <label>Daily summary time</label><input value="07:30">
      <h2>Changes are not saved yet</h2>
      <div style="display:flex;gap:12px;margin-top:10px"><button>Discard</button><button>Send test email</button><button class="main-action">Save changes</button><button>Sign out</button></div></div>`,
    { colour: '#444791' },
  ),
  // A small table: who is in which department.
  'staff-table': page(
    'Staff list.xlsx - Excel',
    `<div class="page"><h1>Staff list, November</h1>
      <table><tr><th>Name</th><th>Department</th><th>Office</th><th>Extension</th></tr>
        <tr><td>Khalid Al-Otaibi</td><td>Sales</td><td>Riyadh</td><td>214</td></tr>
        <tr><td>Sara Al-Harbi</td><td>Finance</td><td>Dammam</td><td>305</td></tr>
        <tr><td>Omar Al-Zahrani</td><td>IT</td><td>Jeddah</td><td>118</td></tr>
        <tr><td>Noura Al-Qahtani</td><td>Human Resources</td><td>Riyadh</td><td>227</td></tr></table></div>`,
    { colour: '#217346', tools: '<span>File</span><span>Home</span><span>Insert</span><span>Data</span>' },
  ),
  // A notice in Arabic: the day and the hour of a meeting.
  'ar-notice': page(
    'إشعار اجتماع.docx - Word',
    `<div class="page"><h1>إشعار اجتماع</h1><div class="meta">إدارة المشاريع · شركة النور للتجارة</div>
      <p>السادة مديري الأقسام المحترمين،</p>
      <p>نفيدكم بأن اجتماع متابعة مشروع الدمام سيُعقد يوم الأربعاء الساعة 10 صباحًا في قاعة الرياض بالدور الثالث.</p>
      <p>نرجو إحضار تقرير الإنجاز الشهري، وتأكيد الحضور قبل نهاية يوم الثلاثاء.</p>
      <p>مع التحية،<br>خالد العتيبي<br>مدير المشاريع</p></div>`,
    { dir: 'rtl', tools: '<span>ملف</span><span>الرئيسية</span><span>إدراج</span><span>تخطيط</span><span>مراجعة</span>' },
  ),
  // A form in Arabic: its fields and its button.
  'ar-form': page(
    'طلب إجازة - بوابة الموظفين',
    `<div class="page"><h1>طلب إجازة</h1><div class="meta">املأ الحقول التالية ثم اضغط إرسال الطلب.</div>
      <label>الاسم الكامل</label><input>
      <label>رقم الجوال</label><input>
      <label>تاريخ بداية الإجازة</label><input>
      <label>عدد الأيام</label><input>
      <div style="display:flex;gap:12px;margin-top:24px"><button class="main-action">إرسال الطلب</button><button>إلغاء</button></div></div>`,
    { dir: 'rtl', colour: '#0b6a5b' },
  ),
};

const browser = await launch();
const window = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
for (const [name, html] of Object.entries(screens)) {
  await window.setContent(html);
  await window.evaluate(() => globalThis.document.fonts.ready);
  await window.screenshot({ path: `${out}${name}.png` });
  console.log(`drawn: ${name}.png`);
}
await browser.close();
