// Types of make-files.mjs, for the TypeScript specs that import it.
export const RARE_WORD: string;
export const COMMON_WORD: string;
export const FORM_FIELDS: {
  name: { kind: 'text'; at: [number, number] };
  employeeId: { kind: 'text'; at: [number, number] };
  department: { kind: 'choice'; at: [number, number]; options: string[] };
  paid: { kind: 'checkbox'; at: [number, number] };
  handover: { kind: 'checkbox'; at: [number, number] };
};
export const BENCH_FILES: { name: string; pages: number; kind: 'text' | 'scan' }[];
export function core(): Promise<unknown>;
export function pageHeading(n: number): string;
export function pageParagraph(n: number): string;
export function arabicReport(pages: number, options?: { paragraphs?: number; title?: string }): Promise<Uint8Array>;
export function englishMemo(pages: number, word?: string): Promise<Uint8Array>;
export function scannedFile(pages: number): Promise<Uint8Array>;
export function leaveForm(): Promise<Uint8Array>;
export function read(bytes: Uint8Array, password?: string): Promise<{ pages: number; text: string[] }>;
export function writeBenchFiles(dir: string): Promise<{ name: string; pages: number; kind: string; path: string; bytes: number }[]>;
