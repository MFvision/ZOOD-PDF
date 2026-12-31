// Typing on the phone, and what a bad Wi-Fi does to it and to files, in the phone remote's real page (a phone-sized
// Chromium), against the PC's own server. Started by the desktop test
// `letters_typed_on_the_phone_reach_the_pc` (apps/desktop/src-tauri/src/remote/mod.rs)
// with the QR code's address and the file that test writes every key into.
// Every case runs, so one run says everything that is wrong; exits 0 when all hold.
/* global window, InputEvent -- used inside the page */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { chromium, expect } from '@playwright/test';

const [, , url, typedFile] = process.argv;
if (!url || !typedFile) {
  console.error('usage: node remote-typing.mjs <the QR code address> <the file of typed keys>');
  process.exit(2);
}

/**
 * What stands between the phone and the PC: the Wi-Fi. `up` passes
 * everything, `down` drops every connection and takes no new one, `quiet`
 * keeps them and passes nothing (a phone that walked out of range), `deaf`
 * passes the phone's words but not the PC's answers.
 */
const wifi = { mode: 'up', sockets: new Set() };
const target = new URL(url);
const relay = net.createServer((phone) => {
  if (wifi.mode === 'down') return phone.destroy();
  const pc = net.connect(Number(target.port), target.hostname);
  for (const socket of [phone, pc]) {
    wifi.sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => {
      wifi.sockets.delete(socket);
      phone.destroy();
      pc.destroy();
    });
  }
  phone.on('data', (data) => (wifi.mode === 'quiet' ? undefined : pc.write(data)));
  pc.on('data', (data) => (wifi.mode === 'quiet' || wifi.mode === 'deaf' ? undefined : phone.write(data)));
});
await new Promise((resolve) => relay.listen(0, '127.0.0.1', resolve));
const through = `http://127.0.0.1:${relay.address().port}`;
const setWifi = (mode) => {
  wifi.mode = mode;
  if (mode === 'down') for (const socket of [...wifi.sockets]) socket.destroy();
};
/** After `quiet` or `deaf`: what was lost on the way stays lost, so those connections end. */
const wifiBack = () => {
  for (const socket of [...wifi.sockets]) socket.destroy();
  wifi.mode = 'up';
};

/** What stands in the PC's text box after `lines` of keys: one Backspace takes one emoji, or one letter. */
function textBox(lines) {
  let text = '';
  for (const line of lines) {
    const act = JSON.parse(line);
    if (act.text) text += act.text;
    for (let i = 0; i < (act.erase ?? (act.key === 'Backspace' ? 1 : 0)); i += 1) {
      const last = [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text)].at(-1)?.segment ?? '';
      const emoji = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(last);
      text = text.slice(0, text.length - (emoji ? last.length : [...last].at(-1)?.length ?? 0));
    }
    if (act.key && act.key !== 'Backspace') text += `<${act.key}>`;
    // `other` is the pointer, and what is let go when a phone leaves: no letters.
  }
  return text;
}
const typedLines = () => (existsSync(typedFile) ? readFileSync(typedFile, 'utf8').split('\n').filter(Boolean) : []);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const failures = [];
const errors = [];
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'en-US', userAgent: 'Mozilla/5.0 (Linux; Android 15; Later) Chrome/140.0 Mobile Safari/537.36' });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(`${through}/${target.hash}`);
  // The Wi-Fi blinks while the person is asked "Allow this phone?": back to
  // the same question. It said the code was used, and there was no way in.
  const asking = page.getByText(/press Allow to connect this phone/);
  await expect(asking).toBeVisible();
  setWifi('down');
  await expect(asking).toBeHidden();
  setWifi('up');
  await expect(asking).toBeVisible({ timeout: 10_000 });
  writeFileSync(`${typedFile}.allow`, '');
  await page.getByRole('button', { name: 'Control', exact: true }).tap();
  await page.getByRole('tab', { name: 'Keyboard' }).tap();
  const field = page.getByPlaceholder('Type here…');
  await expect(field).toBeFocused();
  const status = page.locator('.phone-status');
  const connected = () => expect(status).toHaveText(/^Connected/, { timeout: 20_000 });
  await connected();

  let from = 0;
  const onPc = (text, timeout = 4000) => expect.poll(() => textBox(typedLines().slice(from)), { timeout }).toBe(text);
  /** One case: an empty field and an empty text box, and every other case still runs if it fails. */
  const only = process.env.ONLY;
  const check = async (name, run) => {
    if (only && !name.includes(only)) return;
    try {
      if (wifi.mode !== 'up') wifiBack();
      await connected();
      await field.focus();
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
      from = typedLines().length;
      await run();
      console.log(`typing: ok   ${name}`);
    } catch (error) {
      failures.push(name);
      console.log(`typing: FAIL ${name}\n        ${String(error.message).split('\n').filter((l) => /Expected|Received|Timeout|waiting/.test(l)).slice(0, 4).join('\n        ').slice(0, 600)}`);
    }
  };
  const back = async (times) => {
    for (let i = 0; i < times; i += 1) await page.keyboard.press('Backspace');
  };

  await check('letters, in both languages', async () => {
    await page.keyboard.type('Hello ');
    await page.keyboard.type('مرحبا');
    await onPc('Hello مرحبا');
  });
  await check('Enter and the arrow keys come after the letters before them', async () => {
    await page.keyboard.type('ab');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: '←' }).tap();
    await field.focus();
    await page.keyboard.type('cd');
    await onPc('ab<Enter><Left>cd');
  });
  for (const [name, emoji] of [['an emoji', '😀'], ['a family', '👨‍👩‍👧'], ['a flag', '🇸🇦'], ['a skin tone', '👍🏽'], ['a heart', '❤️']]) {
    await check(`deleting ${name} leaves the letter before it`, async () => {
      await page.keyboard.insertText('ab');
      await page.keyboard.insertText(emoji);
      await onPc(`ab${emoji}`);
      await field.evaluate((input, value) => {
        input.value = value;
        input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
      }, 'ab');
      await onPc('ab');
    });
  }
  await check('one emoji turned into another that shares half of it', async () => {
    await page.keyboard.insertText('ab😀');
    await onPc('ab😀');
    await field.fill('ab😁');
    await onPc('ab😁');
  });
  await check('an Arabic letter with its vowel mark', async () => {
    await page.keyboard.insertText('كتَ');
    await onPc('كتَ');
    await field.fill('ك');
    await onPc('ك');
  });
  await check('clearing 120 letters clears them all', async () => {
    await page.keyboard.insertText('x'.repeat(120));
    await onPc('x'.repeat(120));
    await field.fill('');
    await onPc('');
  });
  await check('clearing 400 letters clears them all', async () => {
    await page.keyboard.insertText('x'.repeat(400));
    await onPc('x'.repeat(400));
    await field.fill('');
    await onPc('');
  });
  await check('1,800 pasted letters arrive whole', async () => {
    const long = Array.from({ length: 300 }, (_, i) => `${String(i).padStart(4, '0')}😀 `).join('');
    await page.keyboard.insertText(long);
    await onPc(long);
  });
  await check('150,000 pasted letters arrive whole', async () => {
    const long = Array.from({ length: 25_000 }, (_, i) => `${String(i).padStart(5, '0')} `).join('');
    await page.keyboard.insertText(long);
    await onPc(long, 20_000);
  });
  await check('⌫ on the page takes the letter out of the field too', async () => {
    await page.keyboard.type('abc');
    await page.getByRole('button', { name: '⌫' }).tap();
    await field.focus();
    await onPc('ab');
    await expect(field).toHaveValue('ab');
    await back(1);
    await onPc('a');
  });
  await check('letters typed while the link is down come when it is back, and the phone says so', async () => {
    await page.keyboard.type('one ');
    await onPc('one ');
    setWifi('down');
    await expect(status).toHaveText('Reconnecting…');
    await page.keyboard.type('two');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('hree');
    await expect(page.getByText(/not on the computer yet/)).toBeVisible();
    setWifi('up');
    await onPc('one three', 20_000);
    await expect(page.getByText(/not on the computer yet/)).toBeHidden();
  });
  await check('letters typed into a link that died without a word come when it is back, once', async () => {
    await page.keyboard.type('one ');
    await onPc('one ');
    setWifi('quiet');
    await page.keyboard.type('two');
    await expect(page.getByText(/not on the computer yet/)).toBeVisible({ timeout: 8000 });
    wifiBack();
    await onPc('one two', 20_000);
  });
  await check('a click lost with the link: what is typed after it never lands in the first box, and the phone says so', async () => {
    const lost = page.locator('.phone-type-lost');
    const clicks = () => typedLines().slice(from).filter((line) => line.includes('Click')).length;
    setWifi('down');
    await expect(status).toHaveText('Reconnecting…');
    await page.keyboard.type('name');
    await page.getByRole('tab', { name: 'Trackpad' }).tap();
    await page.getByRole('button', { name: 'Click', exact: true }).tap();
    await expect(lost).toContainText('The last click may not have reached the computer');
    await page.getByRole('tab', { name: 'Keyboard' }).tap();
    await field.focus();
    await page.keyboard.type('surname');
    await expect(lost).toContainText('This was not typed: “surname”');
    setWifi('up');
    await onPc('name', 20_000);
    await page.waitForTimeout(1500);
    await onPc('name');
    expect(clicks()).toBe(0);
    await expect(lost).toContainText('surname');
    await page.getByRole('tab', { name: 'Trackpad' }).tap();
    await page.getByRole('button', { name: 'Click', exact: true }).tap();
    await page.getByRole('tab', { name: 'Keyboard' }).tap();
    await field.focus();
    await page.keyboard.type('surname');
    await onPc('namesurname');
    expect(clicks()).toBe(1);
    await expect(lost).toBeHidden();
  });
  await check('letters the PC typed, whose answer was lost, are not typed twice', async () => {
    setWifi('deaf');
    await page.keyboard.type('once');
    await onPc('once');
    await page.waitForTimeout(2500);
    wifiBack();
    await connected();
    await page.keyboard.type(' more');
    await onPc('once more', 20_000);
    await page.waitForTimeout(3000);
    await onPc('once more');
  });
  // Files, over the same Wi-Fi.
  const tab = (name) => page.getByRole('button', { name, exact: true });
  const flick = async (name, size) => {
    await page.locator('.phone-hero input[type=file]').setInputFiles({ name, mimeType: 'application/zip', buffer: Buffer.alloc(size, 1) });
    const card = page.locator('.phone-launch-card').first();
    await expect(card).toBeVisible();
    await page.waitForTimeout(400);
    const box = await card.boundingBox();
    await page.mouse.move(box.x + 40, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + 40, box.y - 260, { steps: 5 });
    await page.mouse.up();
  };
  const toTyping = async () => {
    await tab('Control').tap();
    await page.getByRole('tab', { name: 'Keyboard' }).tap();
  };
  await check('a file sent while another tab is shown is still in the list, and landed', async () => {
    await tab('Send').tap();
    await flick('Plan.zip', 3_000_000);
    await tab('Present').tap();
    await page.waitForTimeout(1500);
    await tab('Send').tap();
    await expect(page.locator('.phone-flick', { hasText: 'Plan.zip' })).toContainText('desktop', { timeout: 10_000 });
    await toTyping();
  });
  await check('a file half sent when the Wi-Fi goes says so at once', async () => {
    await tab('Send').tap();
    setWifi('deaf');
    await flick('Half.zip', 3_000_000);
    const card = page.locator('.phone-flick', { hasText: 'Half.zip' });
    await expect(card).not.toContainText('Not sent');
    wifiBack();
    await expect(card).toContainText('Not sent', { timeout: 4000 });
    await toTyping();
  });
  await check('"Save this PDF" does not say Sending for good when the Wi-Fi goes', async () => {
    await tab('Send').tap();
    await page.getByRole('button', { name: /Save this PDF on my phone/ }).tap();
    await expect(page.locator('.phone-note-line')).toHaveText('Sending…');
    wifiBack();
    await expect(page.locator('.phone-note-line')).toHaveText('The file did not come. Try again.', { timeout: 4000 });
    await toTyping();
  });
  await check('ZOOD PDF updated on the PC while the page stayed open: letters arrive, then the page that fits loads', async () => {
    await page.evaluate(() => (window.oldPage = true));
    setWifi('down');
    await expect(status).toHaveText('Reconnecting…');
    await page.keyboard.type('before');
    writeFileSync(`${typedFile}.updated`, '');
    setWifi('up');
    await onPc('before', 20_000);
    await expect.poll(() => page.evaluate(() => window.oldPage).catch(() => true), { timeout: 20_000 }).toBeUndefined();
    // Remembered: no code, straight back to typing.
    await page.getByRole('button', { name: 'Control', exact: true }).tap();
    await page.getByRole('tab', { name: 'Keyboard' }).tap();
    await connected();
    await page.keyboard.type(' after');
    await onPc('before after');
  });
  if (errors.length) failures.push(`errors on the page: ${errors.join(' | ')}`);
} catch (error) {
  console.error(error);
  failures.push('the run itself');
} finally {
  await browser.close();
  relay.close();
  for (const socket of wifi.sockets) socket.destroy();
}
console.log(failures.length ? `typing: ${failures.length} failed` : 'typing: all held');
process.exitCode = failures.length ? 1 : 0;
