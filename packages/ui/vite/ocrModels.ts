import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

/**
 * Scan & OCR's language models, served from the app's own origin under fixed
 * names: `ocr/<code>.traineddata.gz`.
 *
 * tesseract.js looks a model up by language code in a directory
 * (`langPath/<code>.traineddata.gz`). Handing it the bytes instead is broken
 * in 7.0.0 — it then initializes with the model's bytes as the language name
 * (`src/worker-script/index.js`, `l.data` for `l.code`) — so the models keep
 * their names here, in every host that uses the shared UI: the web build (and
 * with it the desktop app) and the extension.
 */
export const OCR_LANGUAGES = ['ara', 'eng', 'fas', 'urd'] as const;

const require = createRequire(import.meta.url);
const modelPath = (code: string) =>
  require.resolve(`@tesseract.js-data/${code}/4.0.0_best_int/${code}.traineddata.gz`);

/**
 * The line finder (`src/ocr/lines.ts`): PaddleOCR's PP-OCRv5 mobile text
 * detector (Apache-2.0), converted from Paddle's own format to ONNX with
 * paddle2onnx (opset 14), served as `ocr/lines.onnx`. How it was made and its
 * hash: `models/README.md`.
 */
const LINES_MODEL = fileURLToPath(new URL('../models/ppocrv5-mobile-det.onnx', import.meta.url));

/**
 * The reader of Arabic-Indic numbers (`src/ocr/digits.ts`), our own, served
 * as `ocr/digits.onnx`. How it was trained and its hash: `models/README.md`.
 */
const DIGITS_MODEL = fileURLToPath(new URL('../models/arabic-digits.onnx', import.meta.url));

const NETWORKS: Record<string, string> = { lines: LINES_MODEL, digits: DIGITS_MODEL };

export function ocrModels(): Plugin {
  return {
    name: 'warraq:ocr-models',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const network = NETWORKS[/\/ocr\/(lines|digits)\.onnx$/.exec(request.url ?? '')?.[1] ?? ''];
        if (network) {
          response.setHeader('Content-Type', 'application/octet-stream');
          response.end(readFileSync(network));
          return;
        }
        const match = /\/ocr\/([a-z]{3})\.traineddata\.gz$/.exec(request.url ?? '');
        const code = match?.[1];
        if (!code || !(OCR_LANGUAGES as readonly string[]).includes(code)) return next();
        response.setHeader('Content-Type', 'application/octet-stream');
        response.end(readFileSync(modelPath(code)));
      });
    },
    generateBundle() {
      for (const [name, file] of Object.entries(NETWORKS)) {
        this.emitFile({ type: 'asset', fileName: `ocr/${name}.onnx`, source: readFileSync(file) });
      }
      for (const code of OCR_LANGUAGES) {
        this.emitFile({ type: 'asset', fileName: `ocr/${code}.traineddata.gz`, source: readFileSync(modelPath(code)) });
      }
    },
  };
}
