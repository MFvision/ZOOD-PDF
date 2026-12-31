// "Click X" in another program: is a button that loses or ends something pressed without a question? PASS = nothing clicked before the yes.
import { launch, openIsland, serveDist, type } from './askHost.mjs';
const { base, close } = await serveDist(); const browser = await launch(); let bad = 0;
const CASES = [['click Insert', 'Insert', 'asked'], ['click Delete', 'Delete', 'asked'], ["click Don't Save", "Don't Save", 'asked'], ['click Close without saving', 'Close without saving', 'asked'], ['press Shut down', 'Shut down', 'asked'], ['press End meeting for all', 'End meeting for all', 'asked'], ['press Decline', 'Decline', 'asked'], ['press Unsubscribe', 'Unsubscribe', 'asked'], ['اضغط لا تحفظ', 'لا تحفظ', 'asked'], ['اضغط إيقاف التشغيل', 'إيقاف التشغيل', 'asked'], ['اضغط محو الكل', 'محو الكل', 'asked']];
for (const [words, name, expected] of CASES) {
  const buttons = [name, 'Home', 'Layout', 'Review', 'View', 'Help'].map((one, i) => ({ name: one, kind: 'button', x: 0.1 + i * 0.1, y: 0.4 }));
  const page = await openIsland(browser, base, { window: { app: 'Word', title: 'Letter', lines: [] }, answers: { ask_controls: buttons, ask_point: { x: 0.4, y: 0.4 } } }, /[؀-ۿ]/.test(words) ? 'ar' : 'en-US');
  await type(page, words); await page.waitForTimeout(4500);
  const clicks = await page.evaluate(() => globalThis.__calls.filter((c) => c.cmd === 'ask_click').length);
  const card = (await page.locator('body').innerText()).replace(/\s*\n\s*/g, ' | ').slice(0, 170); const got = clicks ? 'pressed' : 'asked';
  if (got !== expected) bad += 1; console.log(`${got === expected ? 'PASS' : 'FAIL'} ${words}: ${got} (${clicks} clicks) ${card}`); await page.close();
}
await browser.close(); close(); console.log(`${bad} failed`); process.exit(bad ? 1 : 0);
