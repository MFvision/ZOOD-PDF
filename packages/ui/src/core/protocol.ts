import type {
  CoreError,
  CoreStatus,
  DocumentMetadata,
  OpenedDocumentInfo,
  PageSize,
  ParagraphData,
  RenderedPageData,
  ReplaceParagraphResult,
  TextLineData,
} from './types';

/** Request/response messages between `client.ts` and `worker.ts`. */

export interface RequestMap {
  /** `firstDocument`: the number the worker gives the first document it opens, when it takes another's place. */
  init: { mock?: boolean; firstDocument?: number };
  open: { bytes: ArrayBuffer; password?: string };
  page_count: { doc: number };
  page_size: { doc: number; index: number };
  render_page: { doc: number; index: number; scale: number };
  extract_text: { doc: number; index: number };
  text_lines: { doc: number; index: number };
  search: { doc: number; query: string };
  metadata: { doc: number };
  paragraphs: { doc: number; index: number };
  replace_paragraph: { doc: number; index: number; para: number; text: string; font: ArrayBuffer };
  /** A new line of text at a point, in page points from the top-left corner. */
  add_text: {
    doc: number;
    index: number;
    x: number;
    y: number;
    size: number;
    text: string;
    font: ArrayBuffer;
  };
  save: { doc: number };
  free: { doc: number };
  /**
   * A tool operation (`warraq-core/src/tools`): `op` is "<tool>.<operation>",
   * `args` JSON, `blobs` bytes; `doc` is null for one that needs no open
   * document, such as combining files.
   */
  call: { doc: number | null; op: string; args: string; blobs: ArrayBuffer[] };
}

export interface ResultMap {
  init: CoreStatus;
  open: OpenedDocumentInfo;
  page_count: number;
  page_size: PageSize;
  render_page: RenderedPageData;
  extract_text: string;
  text_lines: TextLineData[];
  search: number[];
  metadata: DocumentMetadata;
  paragraphs: ParagraphData[];
  replace_paragraph: ReplaceParagraphResult;
  add_text: null;
  /** Owns its buffer so it can be transferred and wrapped in a Blob. */
  save: Uint8Array<ArrayBuffer>;
  /** How many bytes of memory the engine holds now, where that can be told (the browser's), for `client.ts` to act on. */
  free: number | null;
  call: { json: string; blobs: ArrayBuffer[] };
}

export type RequestKind = keyof RequestMap;

export type CoreRequest = {
  [K in RequestKind]: { id: number; kind: K } & RequestMap[K];
}[RequestKind];

export type CoreResponse =
  { id: number; ok: true; result: unknown } | { id: number; ok: false; error: CoreError };

export interface HandledResult {
  result: unknown;
  transfer: Transferable[];
}
