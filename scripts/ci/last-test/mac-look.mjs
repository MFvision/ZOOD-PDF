// A first look: what accessibility tells of the app with a PDF open.
import { execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
const [, , hands, app, pdf] = process.argv;
const child = spawn(hands, [], { stdio: ['pipe', 'pipe', 'inherit'] });
const waiting = [];
createInterface({ input: child.stdout }).on('line', (line) => waiting.shift()?.(JSON.parse(line)));
const next = () => new Promise((done) => waiting.push(done));
const ask = (what) => { const answer = next(); child.stdin.write(`${JSON.stringify(what)}\n`); return answer; };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
console.log('hands', await next());
execFileSync('open', ['-a', app, pdf]);
await sleep(20000);
console.log(await ask({ do: 'front' }));
for (const round of ['as it starts', 'after Escape']) {
  const tree = await ask({ do: 'tree' });
  console.log(`== ${round}: ${tree.seen?.length}`);
  for (const one of tree.seen ?? []) if (one.n || one.v || /Button|Field|Window|Image|Area/.test(one.r)) console.log(`${' '.repeat(Math.min(20, one.d))}${one.r} "${one.n}" ${one.v ? `= ${one.v.slice(0, 80)}` : ''} [${one.b.map(Math.round)}]`);
  await ask({ do: 'key', code: 53 });
  await sleep(3000);
}
execFileSync('screencapture', ['-x', 'look.png']);
execFileSync('sips', ['-Z', '900', '-s', 'format', 'jpeg', '-s', 'formatOptions', '45', 'look.png', '--out', 'look.jpg']);
console.log('PICTURE-BEGIN'); console.log(execFileSync('base64', ['-i', 'look.jpg']).toString()); console.log('PICTURE-END');
child.kill(); process.exit(0);
