import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

/**
 * The export as the iPhone app runs it: one file with no imports, for the
 * system's JavaScript engine. The file is committed, so that Xcode needs no
 * Node: `pnpm --filter @warraq/ui build:phone-converter` after a change to
 * `src/export` (converter.test.ts says so when it is forgotten).
 */
const path = (from: string) => fileURLToPath(new URL(from, import.meta.url));

export const PHONE_CONVERTER = path('../../../apps/ios/PDFEditor/Resources/converter.js');

const BANNER = `/*!
 * Made from packages/ui/src/export/phone/converter.ts. Do not edit: change the
 * source, then run \`pnpm --filter @warraq/ui build:phone-converter\`.
 *
 * Holds fflate. MIT License. Copyright (c) 2023 Arjun Barrett.
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
`;

export async function phoneConverter(): Promise<string> {
  const made = await build({
    configFile: false,
    logLevel: 'silent',
    root: path('..'),
    plugins: [
      {
        name: 'phone-png',
        enforce: 'pre',
        resolveId: (id, from) => (id === './png' && from?.replaceAll('\\', '/').endsWith('/src/export/runExport.ts') ? path('../src/export/phone/png.ts') : null),
      },
    ],
    build: {
      write: false,
      // The oldest iPhone system the app runs on.
      target: 'safari18',
      minify: true,
      lib: { entry: path('../src/export/phone/converter.ts'), formats: ['iife'], name: 'ZoodConverter' },
    },
  });
  const [output] = Array.isArray(made) ? made : [made];
  const chunk = output && 'output' in output ? output.output[0] : undefined;
  if (chunk?.type !== 'chunk') throw new Error('the phone converter was not built');
  return BANNER + chunk.code;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(PHONE_CONVERTER, await phoneConverter());
