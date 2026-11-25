// Checks the support relay (website/api/support) end to end, with PHP's own
// server, SQLite in place of MySQL, and a fake GitHub that records what it
// is sent. Needs `php` with pdo_sqlite and curl:
//   node website/tools/support-relay-check.mjs
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const relayDir = join(here, '..', 'api', 'support');
const work = mkdtempSync(join(tmpdir(), 'zood-relay-'));

// The fake GitHub: issues in memory, labels set by the test.
const issues = new Map();
const files = [];
let next = 1;
const github = createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => (raw += chunk));
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : null;
    const url = new URL(req.url, 'http://x');
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    assert.equal(req.headers.authorization, 'Bearer test-token');
    let m;
    if (req.method === 'POST' && url.pathname === '/repos/o/r/issues') {
      const issue = { number: next++, title: body.title, body: body.body, labels: body.labels.map((name) => ({ name })), state: 'open', comments: 0, list: [] };
      issues.set(issue.number, issue);
      return send(201, issue);
    }
    if (req.method === 'PUT' && url.pathname.startsWith('/repos/o/r/contents/')) {
      files.push(url.pathname);
      return send(201, {});
    }
    if ((m = url.pathname.match(/^\/repos\/o\/r\/issues\/(\d+)$/))) {
      const issue = issues.get(Number(m[1]));
      if (req.method === 'PATCH') issue.body = body.body;
      return send(200, issue);
    }
    if ((m = url.pathname.match(/^\/repos\/o\/r\/issues\/(\d+)\/comments$/))) return send(200, issues.get(Number(m[1])).list);
    if (req.method === 'GET' && url.pathname === '/repos/o/r/issues') {
      return send(200, [...issues.values()].filter((issue) => issue.labels.some((label) => label.name === url.searchParams.get('labels'))));
    }
    send(404, {});
  });
});
await new Promise((resolve) => github.listen(0, '127.0.0.1', resolve));
const githubUrl = `http://127.0.0.1:${github.address().port}`;

const config = join(work, 'config.php');
writeFileSync(
  config,
  `<?php return ['db_dsn' => 'sqlite:${join(work, 'db.sqlite')}', 'github_repo' => 'o/r', 'github_token' => 'test-token', 'github_api' => '${githubUrl}', 'salt' => 'a long test salt, not the real one', 'allowed_origins' => ['*'], 'ideas_need_approval' => false];`,
);
// The same relay with the sample salt: it must refuse to start (pre-launch audit PDF-15).
const weak = join(work, 'weak.php');
writeFileSync(weak, `<?php return ['db_dsn' => 'sqlite:${join(work, 'weak.sqlite')}', 'salt' => 'change me to a long random text'];`);
const port = 18000 + Math.floor(Math.random() * 1000);
const php = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', relayDir], { env: { ...process.env, ZOOD_RELAY_CONFIG: config }, stdio: 'ignore' });
const base = `http://127.0.0.1:${port}/index.php`;
for (let i = 0; i < 50; i++) {
  try {
    await fetch(`${base}?a=ping`);
    break;
  } catch {
    await new Promise((r) => setTimeout(r, 100));
  }
}

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const call = async (action, body, query = '', origin = '') => {
  const response = await fetch(`${base}?a=${action}${query}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Zood-App': '0.5.0', ...(origin ? { Origin: origin } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, data: await response.json(), allow: response.headers.get('access-control-allow-origin') };
};

try {
  let r = await call('ping');
  assert.equal(r.data.ok, true);
  assert.equal(r.data.github, true);

  // Without the app's header: refused.
  r = { status: (await fetch(`${base}?a=ideas&install=${A}`)).status };
  assert.equal(r.status, 403);

  // Another site's page is refused even with the header, and '*' in the settings does not let it in; the
  // desktop app (Mac and Windows) and the website are let in (pre-launch audit PDF-03).
  r = await call('ideas', null, `&install=${A}`, 'https://elsewhere.example');
  assert.equal(r.status, 403);
  assert.equal(r.allow, null);
  r = await call('idea', { install: A, title: 'from another site', body: '' }, '', 'https://elsewhere.example');
  assert.equal(r.status, 403);
  for (const origin of ['tauri://localhost', 'http://tauri.localhost', 'https://pdf.zoodrealty.com']) {
    r = await call('ideas', null, `&install=${A}`, origin);
    assert.equal(r.status, 200, origin);
    assert.equal(r.allow, origin);
  }
  const pre = await fetch(`${base}?a=ticket`, { method: 'OPTIONS', headers: { Origin: 'https://elsewhere.example', 'Access-Control-Request-Method': 'POST' } });
  assert.equal(pre.headers.get('access-control-allow-origin'), null, 'a preflight from another site gets no permission');

  // A ticket with a picture and a log lands on GitHub as a private issue.
  const picture = 'data:image/jpeg;base64,' + Buffer.from('fake jpeg').toString('base64');
  r = await call('ticket', { install: A, kind: 'bug', text: 'الحفظ لا يعمل @someone\nبعد التعديل', contact: 'a@b.c', app: 'ZOOD PDF 0.5.0 (desktop)', platform: 'Windows', lang: 'ar', screen: '1920×1080', log: 'line one', picture });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const ticket = r.data;
  assert.match(ticket.id, /^[0-9a-f]{16}$/);
  assert.match(ticket.token, /^[0-9a-f]{32}$/);
  const issue = issues.get(ticket.number);
  assert.equal(issue.title, '[Ticket] الحفظ لا يعمل @someone');
  assert.ok(issue.body.includes('@​someone'), 'mentions are broken');
  assert.ok(issue.body.includes('line one'));
  assert.ok(issue.labels.some((l) => l.name === 'kind: bug'));
  assert.equal(files.length, 1);

  // Status: only with the right token and the same install. POST (0.4.43 on) and GET (older apps).
  r = await call('status', { install: A, tickets: [`${ticket.id}:${ticket.token}`] });
  assert.equal(r.data.tickets[0].status, 'open');
  r = await call('status', { install: B, tickets: [`${ticket.id}:${ticket.token}`] });
  assert.equal(r.data.tickets.length, 0, 'another install cannot read it by POST either');
  r = await call('status', null, `&install=${A}&tickets=${ticket.id}:${ticket.token}`);
  assert.equal(r.data.tickets[0].status, 'open');
  r = await call('status', null, `&install=${B}&tickets=${ticket.id}:${ticket.token}`);
  assert.equal(r.data.tickets.length, 0, 'another install cannot read it');
  r = await call('status', null, `&install=${A}&tickets=${ticket.id}:${'0'.repeat(32)}`);
  assert.equal(r.data.tickets.length, 0, 'a wrong token cannot read it');

  // Ideas: post, vote from another install, toggle off, one vote each.
  r = await call('idea', { install: A, title: 'دمج مع واتساب', body: 'إرسال الملف مباشرة', lang: 'ar' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const idea = r.data.idea;
  assert.equal(idea.votes, 1);
  r = await call('idea', { install: A, title: 'spam www.example.com', body: '' });
  assert.equal(r.status, 400);
  r = await call('vote', { install: B, idea: idea.id, on: true });
  assert.equal(r.data.votes, 2);
  r = await call('vote', { install: B, idea: idea.id, on: true });
  assert.equal(r.data.votes, 2, 'a second vote from one install is not counted');
  r = await call('ideas', null, `&install=${B}`);
  assert.equal(r.data.ideas[0].voted, true);
  assert.equal(r.data.ideas[0].mine, false);
  r = await call('vote', { install: B, idea: idea.id, on: false });
  assert.equal(r.data.votes, 1);

  // Labels on GitHub come back: ticket in progress, then fixed with a reply; idea planned.
  const ideaIssue = [...issues.values()].find((one) => one.title.startsWith('[Idea]'));
  ideaIssue.labels.push({ name: 'planned' });
  r = await call('vote', { install: B, idea: idea.id, on: true });
  const sync = spawn('php', [join(relayDir, 'sync.php')], { env: { ...process.env, ZOOD_RELAY_CONFIG: config } });
  let out = '';
  sync.stdout.on('data', (d) => (out += d));
  await new Promise((resolve) => sync.on('close', resolve));
  assert.equal(JSON.parse(out).votes, 1, out);
  assert.ok(ideaIssue.body.includes('**Votes: 2**'));
  r = await call('ideas', null, `&install=${A}`);
  assert.equal(r.data.ideas[0].status, 'planned');

  issue.state = 'closed';
  issue.labels.push({ name: 'fixed in 0.5.1' });
  issue.comments = 1;
  issue.list = [{ body: 'Reply: أصلحناه، حدّث التطبيق.', author_association: 'OWNER' }];
  // The status is cached for ten minutes; a fresh ticket shows the path instead.
  r = await call('ticket', { install: A, kind: 'file', text: 'second report here' });
  const second = r.data;
  const secondIssue = issues.get(second.number);
  secondIssue.state = 'closed';
  secondIssue.labels.push({ name: 'fixed in 0.5.1' });
  secondIssue.comments = 1;
  secondIssue.list = [{ body: 'reply: fixed, please update\n\n---\n_Generated by a tool_', author_association: 'OWNER' }, { body: 'Reply: not me', author_association: 'NONE' }];
  r = await call('status', null, `&install=${A}&tickets=${second.id}:${second.token}`);
  assert.deepEqual(r.data.tickets[0], { id: second.id, status: 'resolved', fixedIn: '0.5.1', reply: 'fixed, please update' });

  // Too many tickets from one install in an hour: 429.
  for (let i = 0; i < 3; i++) await call('ticket', { install: A, kind: 'other', text: `report number ${i}` });
  r = await call('ticket', { install: A, kind: 'other', text: 'one too many' });
  assert.equal(r.status, 429);

  // Pictures: five an hour from one address, whatever the install (pre-launch audit PDF-04). One was sent above.
  const installs = Array.from({ length: 5 }, (_, i) => `33333333-3333-4333-8333-33333333333${i}`);
  for (const one of installs.slice(0, 4)) {
    r = await call('ticket', { install: one, kind: 'bug', text: 'a report with a picture', picture });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  r = await call('ticket', { install: installs[4], kind: 'bug', text: 'a report with a picture', picture });
  assert.equal(r.status, 429, 'the sixth picture in an hour from one address');
  r = await call('ticket', { install: installs[4], kind: 'bug', text: 'the same report without the picture' });
  assert.equal(r.status, 200, 'a report without a picture still goes');

  // One office, one address: more than five colleagues can vote for the same idea (pre-launch audit PDF-13).
  for (let i = 0; i < 12; i++) {
    r = await call('vote', { install: `44444444-4444-4444-8444-4444444444${String(i).padStart(2, '0')}`, idea: idea.id, on: true });
    assert.equal(r.status, 200, `colleague ${i + 1}`);
  }

  // The sample salt: the relay refuses to start.
  const weakPort = port + 1;
  const weakPhp = spawn('php', ['-S', `127.0.0.1:${weakPort}`, '-t', relayDir], { env: { ...process.env, ZOOD_RELAY_CONFIG: weak }, stdio: 'ignore' });
  try {
    let answer = null;
    for (let i = 0; i < 50 && !answer; i++) {
      try {
        answer = await fetch(`http://127.0.0.1:${weakPort}/index.php?a=ping`);
      } catch {
        await new Promise((r2) => setTimeout(r2, 100));
      }
    }
    assert.equal(answer.status, 503);
    assert.equal((await answer.json()).error, 'not set up');
  } finally {
    weakPhp.kill();
  }

  console.log('support relay: all checks passed');
} finally {
  php.kill();
  github.close();
}
