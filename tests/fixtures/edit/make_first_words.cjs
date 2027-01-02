// first-words.pdf: items and labels that go on with words of the other language, printed by Chrome.
// node tests/fixtures/edit/make_first_words.cjs, from the root of the repository.
const {chromium}=require('playwright');const fs=require('fs');(async()=>{const b=await chromium.launch();const p=await b.newPage();
const f=fs.readFileSync('tests/fonts/Amiri-Regular.ttf').toString('base64');
const ar=[
 '<p>1. Outlook لا يعمل على أجهزة الموظفين</p>','<p>2. يرجى إرسال الطلب إلى المدير</p>','<p>3. Microsoft Teams هو البرنامج المعتمد للاجتماعات</p>','<p>• Visa لا تقبل في هذا الفرع</p>',
 '<p class=h><b>4.</b>Microsoft Office Home متاح لكل موظف في الشركة ويطلب من قسم التقنية قبل أسبوع من الحاجة إليه ثم يثبت على الجهاز في اليوم نفسه بعد الموافقة</p>',
 '<p><i>البرنامج:</i> Microsoft Office معتمد</p>','<p><i>الشركة:</i> شركة نور</p>','<p><u>البرنامج:</u> Microsoft Office معتمد</p>'];
const en=[
 '<p>1. شركة نور signs the contract before Sunday</p>','<p>2. Send the request to the manager this week</p>','<p>• سارة follows the contracts with suppliers</p>',
 '<p class=h><b>3.</b>شركة نور للمقاولات signs every contract in the office of the manager before the end of the week and then sends a copy of each to the branch in Riyadh</p>',
 '<p><i>Company:</i> شركة نور is paid</p>','<p><i>Program:</i> Microsoft Office</p>','<p><u>Company:</u> شركة نور is paid</p>'];
const pg=(d,l)=>`<section dir=${d}>${l.join('')}</section>`;
await p.setContent(`<style>@font-face{font-family:A;src:url(data:font/ttf;base64,${f})}body{margin:0;font:16px A}section{break-after:page;width:480px}p{margin:22px 0}b{font-weight:400;display:inline-block;width:30px;margin-inline-start:-30px}u{text-decoration:none;display:inline-block;width:80px}i{font-style:normal;display:inline-block;width:110px}.h{padding-inline-start:30px}</style>${pg('rtl',ar)}${pg('ltr',en)}`);
await p.evaluate(()=>document.fonts.ready);await p.pdf({path:'tests/fixtures/edit/first-words.pdf',format:'A4',margin:{top:'40px',bottom:'40px',left:'50px',right:'50px'},printBackground:true});await b.close()})()
