import { onlyLogged } from './failures';
import { handleTauriRequest, isTauriHost } from './host-tauri';
import type { CoreRequest, CoreResponse, RequestKind, RequestMap, ResultMap } from './protocol';
import type { CoreStatus, DocumentMetadata, OpenedDocumentInfo, PageSize } from './types';

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/** What a tool operation answers: its JSON, parsed, and any bytes beside it. */
export interface ToolReply<T> {
  result: T;
  blobs: ArrayBuffer[];
}

export class CoreClientError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'CoreClientError';
    this.code = code;
  }
}

function createDefaultWorker(): Worker {
  return new Worker(new URL('./worker.ts', import.meta.url), {
    type: 'module',
    name: 'warraq-core',
  });
}

/**
 * With no document open, an engine holding more than this gives way to a new
 * one. WebAssembly's memory grows with the largest file and is never handed
 * back while its worker lives: after a 79 MB scan was closed the browser (and
 * the Android app) still held 600 MB for it, for as long as the app was open
 * (2026-12-31). A new engine holds about 2 MB.
 */
const RENEW_ABOVE_BYTES = 96 * 1024 * 1024;

/**
 * A buffer to hand to the core that the caller keeps: a copy where the core
 * takes what it is given (`takesBuffers`), the buffer itself where it only
 * reads it. A save on the desktop made two more copies of the whole file here
 * for nothing.
 */
export function lent(client: Pick<CoreClient, 'takesBuffers'>, bytes: ArrayBuffer): ArrayBuffer {
  return client.takesBuffers ? bytes.slice(0) : bytes;
}

/** Normalizes anything the native host throws into a `CoreClientError`. */
function toClientError(err: unknown): CoreClientError {
  if (err instanceof CoreClientError) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new CoreClientError(/^(E_[A-Z_]+)/.exec(message)?.[1] ?? 'E_UNKNOWN', message);
}

/**
 * Typed async client for the core. Method names mirror `API.md`; every call
 * returns a Promise and large buffers are transferred, not copied.
 *
 * Two hosts, one protocol: in a browser the requests go to the WASM Web Worker;
 * inside Tauri they go to the natively linked core through `host-tauri.ts`, so
 * the desktop renders with PDFium and everything else behaves identically.
 */
export class CoreClient {
  private worker: Worker | null;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private statusPromise: Promise<CoreStatus> | null = null;

  private readonly forceMock: boolean;
  /** Makes the worker that takes another's place; without one (a worker handed in) it is kept. */
  private readonly makeWorker: (() => Worker) | null;
  private readonly openDocuments = new Set<number>();
  private lastDocument = 0;
  /** The engine keeps something of its own between calls (the Library's index, open by handle): it stays. */
  private keepsState = false;

  constructor(options: { worker?: Worker; forceMock?: boolean; makeWorker?: () => Worker } = {}) {
    this.forceMock = options.forceMock ?? false;
    this.makeWorker = options.makeWorker ?? (options.worker ? null : createDefaultWorker);
    // Desktop: no worker at all — an injected worker or `?core=mock` still wins.
    const native = !options.worker && !this.forceMock && isTauriHost();
    this.worker = native ? null : (options.worker ?? this.makeWorker!());
    if (this.worker) this.listen(this.worker);
  }

  private listen(worker: Worker): void {
    worker.onmessage = (event: MessageEvent<CoreResponse>) => this.settle(event.data);
    worker.onerror = (event) => {
      const message = event.message || 'core worker failed';
      for (const { reject } of this.pending.values())
        reject(new CoreClientError('E_WORKER', message));
      this.pending.clear();
    };
  }

  /**
   * Whether buffers given to the core are taken from the caller (transferred
   * to the worker), so a caller keeping the bytes must pass a copy. The
   * desktop's native core only reads them: a copy there is one more of the
   * whole file for nothing (a 268 MB OneDrive PDF took the page to 2.6 GB).
   */
  get takesBuffers(): boolean {
    return this.worker !== null;
  }

  /** Resolves once the worker has chosen the WASM module or the mock. */
  init(): Promise<CoreStatus> {
    this.statusPromise ??= this.request('init', { mock: this.forceMock });
    return this.statusPromise;
  }

  version(): Promise<string> {
    return this.init().then((status) => status.version);
  }

  /** `Document.open(bytes, password?)`; the bytes buffer is transferred to the worker. */
  async open(bytes: Uint8Array | ArrayBuffer, password?: string): Promise<RemoteDocument> {
    const buffer =
      bytes instanceof ArrayBuffer
        ? bytes
        : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const info = await this.request('open', { bytes: buffer as ArrayBuffer, password }, [
      buffer as ArrayBuffer,
    ]);
    return new RemoteDocument(this, info);
  }

  /**
   * A tool operation that needs no open document, such as combining files.
   * `blobs` are transferred to the core; pass copies of what the caller keeps.
   */
  async callStatic<T>(op: string, args: unknown = {}, blobs: ArrayBuffer[] = []): Promise<ToolReply<T>> {
    const reply = await this.request('call', { doc: null, op, args: JSON.stringify(args), blobs }, blobs);
    return { result: JSON.parse(reply.json) as T, blobs: reply.blobs };
  }

  request<K extends RequestKind>(
    kind: K,
    payload: RequestMap[K],
    transfer: Transferable[] = [],
  ): Promise<ResultMap[K]> {
    const worker = this.worker;
    if (!worker) {
      return handleTauriRequest(kind, payload).catch((err: unknown) => {
        throw toClientError(err);
      });
    }
    const id = this.nextId;
    this.nextId += 1;
    if (kind === 'call' && (payload as RequestMap['call']).op.startsWith('library.')) this.keepsState = true;
    const message = { id, kind, ...payload } as CoreRequest;
    return new Promise<ResultMap[K]>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => {
          resolve(value as ResultMap[K]);
          if (kind === 'open') {
            this.lastDocument = (value as ResultMap['open']).doc;
            this.openDocuments.add(this.lastDocument);
          } else if (kind === 'free') {
            this.openDocuments.delete((payload as RequestMap['free']).doc);
            this.renew(value as ResultMap['free']);
          }
        },
        reject,
      });
      worker.postMessage(message, transfer);
    });
  }

  /** Puts a new engine in the place of one that holds `held` bytes for nothing: see `RENEW_ABOVE_BYTES`. */
  private renew(held: number | null): void {
    if (!this.worker || !this.makeWorker || this.keepsState) return;
    if (held === null || held < RENEW_ABOVE_BYTES || this.openDocuments.size > 0 || this.pending.size > 0) return;
    this.worker.terminate();
    this.worker = this.makeWorker();
    this.listen(this.worker);
    // Its documents are numbered on from the last one's: a number a caller
    // still has of a document let go never names another.
    void this.request('init', { mock: this.forceMock, firstDocument: this.lastDocument + 1 }).catch(onlyLogged('starting a new engine'));
  }

  terminate(): void {
    this.worker?.terminate();
    for (const { reject } of this.pending.values()) {
      reject(new CoreClientError('E_WORKER', 'core worker terminated'));
    }
    this.pending.clear();
  }

  private settle(response: CoreResponse): void {
    const entry = this.pending.get(response.id);
    if (!entry) return;
    this.pending.delete(response.id);
    if (response.ok) entry.resolve(response.result);
    else entry.reject(new CoreClientError(response.error.code, response.error.message));
  }
}

/** Promise-returning twin of the core `Document` class. */
export class RemoteDocument {
  readonly id: number;
  readonly pageCount: number;
  readonly pageSizes: readonly PageSize[];
  readonly info: DocumentMetadata;
  private freed = false;

  constructor(
    private readonly client: CoreClient,
    opened: OpenedDocumentInfo,
  ) {
    this.id = opened.doc;
    this.pageCount = opened.pageCount;
    this.pageSizes = opened.pageSizes;
    this.info = opened.metadata;
  }

  page_count(): Promise<number> {
    return this.client.request('page_count', { doc: this.id });
  }

  page_size(index: number): Promise<PageSize> {
    return this.client.request('page_size', { doc: this.id, index });
  }

  render_page(index: number, scale: number): Promise<ResultMap['render_page']> {
    return this.client.request('render_page', { doc: this.id, index, scale });
  }

  extract_text(index: number): Promise<string> {
    return this.client.request('extract_text', { doc: this.id, index });
  }

  text_lines(index: number): Promise<ResultMap['text_lines']> {
    return this.client.request('text_lines', { doc: this.id, index });
  }

  search(query: string): Promise<number[]> {
    return this.client.request('search', { doc: this.id, query });
  }

  metadata(): Promise<DocumentMetadata> {
    return this.client.request('metadata', { doc: this.id });
  }

  /** Editable paragraphs of a page, in the device space of `text_lines`. */
  paragraphs(index: number): Promise<ResultMap['paragraphs']> {
    return this.client.request('paragraphs', { doc: this.id, index });
  }

  /**
   * Reflows paragraph `para` of page `index` to `text`, shaped with `font`.
   * The font bytes are copied, never transferred, so the caller can keep and
   * reuse the one bundled face across every edit.
   */
  replace_paragraph(
    index: number,
    para: number,
    text: string,
    font: Uint8Array,
  ): Promise<ResultMap['replace_paragraph']> {
    const buffer = font.buffer.slice(font.byteOffset, font.byteOffset + font.byteLength);
    return this.client.request(
      'replace_paragraph',
      { doc: this.id, index, para, text, font: buffer as ArrayBuffer },
      [buffer as ArrayBuffer],
    );
  }

  /**
   * Draw a new line of text at a point on the page, in points from its
   * top-left corner. `x` is where the line starts, so Arabic grows leftwards
   * from it.
   */
  add_text(
    index: number,
    x: number,
    y: number,
    size: number,
    text: string,
    font: Uint8Array,
  ): Promise<ResultMap['add_text']> {
    const buffer = font.buffer.slice(font.byteOffset, font.byteOffset + font.byteLength);
    return this.client.request(
      'add_text',
      { doc: this.id, index, x, y, size, text, font: buffer as ArrayBuffer },
      [buffer as ArrayBuffer],
    );
  }

  /** Edited bytes: an incremental update over the original wherever possible. */
  save(): Promise<ResultMap['save']> {
    return this.client.request('save', { doc: this.id });
  }

  /**
   * A tool operation on this document (`warraq-core/src/tools`): `op` is
   * "<tool>.<operation>", `args` becomes JSON. `blobs` are transferred to the
   * core, so the caller no longer owns them; pass copies of what it keeps.
   */
  async call<T>(op: string, args: unknown = {}, blobs: ArrayBuffer[] = []): Promise<ToolReply<T>> {
    const reply = await this.client.request('call', { doc: this.id, op, args: JSON.stringify(args), blobs }, blobs);
    return { result: JSON.parse(reply.json) as T, blobs: reply.blobs };
  }

  free(): Promise<void> {
    if (this.freed) return Promise.resolve();
    this.freed = true;
    return this.client.request('free', { doc: this.id }).then(() => undefined);
  }
}

let shared: CoreClient | null = null;

/** `?core=mock` in the page URL forces the mock core (useful while the WASM build is unstable). */
function mockRequestedByUrl(): boolean {
  try {
    return new URLSearchParams(globalThis.location?.search ?? '').get('core') === 'mock';
  } catch {
    return false;
  }
}

/**
 * `?core=wasm` keeps the browser's own core even where a desktop host is
 * found: the browser tests of the desktop's small windows (Quick View) put a
 * stand-in for the host in the page, and it has no core to answer with.
 */
function wasmRequestedByUrl(): boolean {
  try {
    return new URLSearchParams(globalThis.location?.search ?? '').get('core') === 'wasm';
  } catch {
    return false;
  }
}

/** One worker per page; created lazily so StrictMode double-mounts do not leak workers. */
export function getSharedCoreClient(): CoreClient {
  shared ??= new CoreClient({ forceMock: mockRequestedByUrl(), ...(wasmRequestedByUrl() ? { worker: createDefaultWorker() } : {}) });
  return shared;
}
