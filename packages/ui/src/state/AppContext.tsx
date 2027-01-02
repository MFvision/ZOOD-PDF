import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ChangeEvent, Dispatch, ReactNode } from 'react';
import { getSharedCoreClient, lent } from '../core/client';
import { installDesktopFileBridge } from '../core/desktopFiles';
import { CREATE_ACCEPT, CREATE_EXTENSIONS } from '../create/createPdf';
import {
  currentWindowLabel,
  forgetRecentPath,
  isTauriHost,
  loadSession,
  readChosenFile,
  saveSession,
  keepNativePath,
  nativePathOf,
  openDocumentWindow,
  onOpenFileRequest,
  openRecentFile,
  pickFiles,
  pickPdfFile,
  printAvailable,
  printMode,
  printPdf,
  printWebview,
  rememberRecentPath,
  saveDocumentFile,
  savePdfFile,
  openFailureOf,
  readOpenRequest,
  takeOpenRequests,
  uiLog,
} from '../core/host-tauri';
import type { OpenFailure, OpenRequest, PickedFile } from '../core/host-tauri';
import { keepTypedWallet } from '../ai/profile/walletState';
import { clearFailure, onlyLogged, orReport, reportFailure } from '../core/failures';
import type { CoreClient, RemoteDocument } from '../core/client';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { formHistory } from '../forms/embedForms';
import type { PageInView } from '../embed/embedControl';
import { EMBED_COMMANDS, FILL_FORM_COMMAND, NO_TOGGLES, addRedactionMarks, applyRedactionsWith, capability, commandActive, disabledCategories, ownHistoryCommands, pageInView, printAllowed, recheckCommands, runCommand, scrollToPage, setKeyboard, watch, watchActiveDocument, watchPendingRedactions, watchToggles } from '../embed/embedControl';
import type { RedactionMark, ViewCommand, ViewToggles } from '../embed/embedControl';
import { installViewText } from '../embed/embedText';
import { placeOnPage } from '../embed/placeOnPage';
import type { PagePlace } from '../embed/placeOnPage';
import { keepPlace } from '../embed/samePlace';
import { tookToo } from '../redact/tookToo';
import type { RedactAnswer } from '../redact/tookToo';
import { keptOnDevice } from '../ai/chat/kept';
import { emptyRequiredFields } from '../forms/requiredFields';
import { uuidV4 } from '@embedpdf/models';
import { loadEditFont, loadFieldFaces } from '../edit/editFont';
import { hostFontProviders } from '../edit/fontHosts';
import { faceFor, faceOf, fontForNewText, fontUsedFor, resolveFont } from '../edit/fontMatch';
import type { FontUsed } from '../edit/fontMatch';
import { resetEditPdf } from '../edit/editPdf';
import { applyEdit, canRedo as canRedoStack, canUndo as canUndoStack, EMPTY_EDIT_STACK, endRedo, redo as redoStack, snapshotsIn, undo as undoStack, withoutLast } from '../edit/editStack';
import { createFileCopies } from '../edit/fileCopies';
import { createTabHistories } from '../edit/tabHistories';
import type { ChosenAround, EditEntry } from '../edit/editStack';
import type { NewText, TextPlaced, TextReplaced, WithWords } from '../edit/textBlocks';
import { textFailure } from '../edit/textBlocks';
import type { TKey } from '../i18n/messages';
import { appReducer, createInitialState, hasUnsavedEdits, warraqOwnsDocument } from './appReducer';
import type { AppAction, AppState, NewTextPlace } from './appReducer';
import { readJson, readPreferences, writePreferences } from './preferences';
import type { FormChecks } from '../forms/formChecks';
import { changesUnderWay } from './underWay';
import { unsavedHere } from '../updates/unsaved';
import { watchViewWrites } from '../embed/embedWrites';
import type { ViewWrites } from '../embed/embedWrites';
import { glided } from '../embed/readingKeys';
import { keepSmallPages } from '../embed/smallPages';
import type { SmallPagesKeeper } from '../embed/smallPages';
import { asksForPassword } from './openCopy';
import type { OpenCopy } from './openCopy';
import { NotCurrentError, createDocTruth, isNotCurrent, readForOne, wasReplaced, writtenIsCurrent } from './docTruth';
import type { ReadAt } from './docTruth';
import { createSaveTurns } from './saveTurns';
import type { SaveTurn } from './saveTurns';
import { getSettings, subscribeSettings } from './settings';
import { adoptRecovery, forgetKept, keepVersion, noteSaved } from '../history/versions';
import type { KeptFile } from '../history/versions';
import { drawPages, mountSheet } from '../print/printPages';
import { forgetZooms } from '../embed/embedSettings';
import { keepFirstPage } from '../home/recentPicture';
import { letGoOf } from '../library/sources';
import { addRecent, clearRecent as clearStoredRecent, forgetRecentThumbnail, readRecent, removeRecent as removeStoredRecent } from './recent';
import { isPdf, namedLikePdf, typeForName } from './pdfFile';
import { besideFile, combinedFileName, downloadPdf, extractedFileName, pdfFileName, saveBytes, splitArchiveName } from './saveFile';
import { zipSync } from 'fflate';
import { findTool } from '../tools/tools';
import { keepPolicy, mentionsSignature } from '../signatures/marker';
import type { OcrLanguage } from '../ocr/engine';
import { PLAIN_READING, movedTo, readScans, writeRead } from '../ocr/run';
import type { OcrProgress, OcrScope, ReadOptions } from '../ocr/run';
import { runSelfCheck } from '../ocr/selfCheck';
import { HOLD_MS, forgetWantedHere, headedPage, headedPlace, holdPages, pageGoneTo, pagesHeld, requestPage, wantedHere, wantedPage, wantedPlace } from '../home/pendingPage';
import { MAX_TABS, MAX_TABS_OUTSIDE, addToGroup, driveOf, groupTabs as groupTabList, insertAfter, isGroupColour, moveTab as moveTabIn, neighbourOf, pruneGroups, sameBytes, tabOf, ungroupAll, ungroupTab } from './tabs';
import type { DocTab, TabGroup } from './tabs';

/** What Scan & OCR did. */
export interface OcrOutcome {
  /** Pages given a text layer. */
  pages: number;
  words: number;
  /** Pages that already had Warraq's text layer. */
  skipped: number;
  /** Tesseract's mean confidence over the words it read, 0–100. */
  confidence: number;
  /** Pages whose scan was replaced by the cleaned-up one, and pages that kept theirs. */
  images?: number;
  imagesKept?: number;
  /** Pages it read, words found or not. */
  tried?: number;
  /** Pages, zero-based, on which nothing could be read. */
  unread?: number[];
  /** Pages, zero-based, with print seen but too unclear to read. */
  unclear?: number[];
  /** Pages, zero-based, changed while they were being read: what was read of them is not in the file. */
  changed?: number[];
  /** Stopped before the last page. */
  stopped?: boolean;
}

/** How much Compress may trade: `imageDpi` downsamples images (lossy); absent keeps them. */
export interface CompressChoice {
  imageDpi?: number;
  jpegQuality?: number;
}

/** What Compress did, and the smaller copy; or why it would not. */
export type CompressResult =
  | { refused: 'protected' | 'signed' }
  | {
      bytes: ArrayBuffer;
      before: number;
      after: number;
      images: number;
      duplicates: number;
      unused: number;
      unchanged: boolean;
    };

/** One file for Combine files; `password` for a protected one. */
export interface CombineInput {
  name: string;
  bytes: ArrayBuffer;
  password?: string;
  /** How many pages it was found to have when it was listed: all of them must arrive. */
  pages?: number;
  /** It asks for a password: the combined file, which opens without one, is said to. */
  asks?: boolean;
}

/** The page changes of Organize pages (`warraq-core/src/tools/pages.rs`). */
export type OrganizeOp = 'rotate' | 'reorder' | 'delete' | 'insert_blank' | 'insert_file' | 'crop' | 'trim_margins';

/** A panel that takes the files dropped on the window, and what the drop overlay says it does. */
/** What a drop on an open document is for: joining it, or replacing it. */
export type DropIntent = 'combine' | 'open';

export interface DropTarget {
  label: TKey;
  take: (files: File[]) => void;
  /** Files opened from elsewhere while the claim holds, made at once rather than listed. */
  make?: (files: File[]) => void;
}

/** What became of inserting another file's pages. */
export type InsertOutcome = 'inserted' | 'locked' | 'wrongPassword' | 'failed';

/** How Print prints: the host prints the file (PDFKit), EmbedPDF does, or the pages are laid out here. */
export type PrintWay = 'pdfkit' | 'embed' | 'pages';

/** Pages drawn so far for printing by pages, of how many. */
export interface PrintProgress {
  done: number;
  total: number;
}

/** What a page change answers: the document's new shape. */
interface PageShape {
  pageCount: number;
  pageSizes: [number, number][];
}

/** How a file is opened. */
export interface OpenOptions {
  /** `false` keeps it out of the home screen's recent files (a cloud file is listed with its drive). */
  recent?: boolean;
  /** The parked tab this file is (`tabs.ts`): going back to it, not opening a new one. */
  tab?: number;
  /**
   * A file made here and not saved anywhere yet (Create, Combine, Compress'
   * "Open it here"): its tab shows unsaved changes, and closing it asks first.
   */
  unsaved?: boolean;
  /**
   * Work brought back after a crash (`history/HistoryEffects.tsx`): these
   * bytes are the document, even when its file is already open in a tab —
   * that tab shows them, in place of what the file on disk holds. `copy` is
   * the key of its safety copy, which becomes the tab's own
   * (`adoptRecovery`). `beside` is the name it opens under in a tab of its
   * own, when that tab has newer work not saved yet. `takenOut`: something
   * was redacted in it (`history/versions.ts`).
   */
  recovered?: { copy: string; beside: string; takenOut?: boolean; saved?: string };
  /**
   * Opened from outside the window (double-clicked in Explorer, "Open with",
   * a second launch): the person asked for this file by name, so twelve open
   * tabs do not turn it away with a passing note — with twelve brought back
   * from the last run, the double-clicked file never opened at all. Only
   * past `MAX_TABS_OUTSIDE` is it refused, in words that name it and stay.
   */
  outside?: boolean;
  /**
   * The editor's tool a file from outside opens at (`fillSign`, `ai`,
   * `print`). It goes with the file when the file gets a window of its own
   * ("Open documents in: New windows"), and that window opens it there.
   */
  tool?: string | null;
  /**
   * The page to open at: a search hit, a citation. It goes with the file, also
   * through the question for its password, and only once the file is open:
   * asked for beside it, a damaged file's page was gone to in the next one.
   */
  page?: number;
  /**
   * The words on screen about another file stay while this one opens: of
   * several opened together, one could not be read, and the next one's
   * opening wiped what said so before anyone could read it.
   */
  keepError?: boolean;
}

/** What the person chose when a tab with unsaved changes was about to close. */
export type CloseAnswer = 'save' | 'discard' | 'cancel';

/**
 * Where Save writes instead of this device, while something claims it: a
 * file opened from a cloud drive goes back to that drive (`cloud/`).
 */
export interface SaveTarget {
  /** Writes `bytes`. `saved` marks the file saved and shows `toast`; otherwise it stays edited. */
  save: (bytes: Uint8Array<ArrayBuffer>, name: string) => Promise<{ saved: true; toast: TKey } | { saved: false }>;
}

export interface AppServices {
  client: CoreClient;
  /** Live handle of the open document (not serializable, so it lives outside the reducer). */
  document: RemoteDocument | null;
  /**
   * The document's current bytes, for the EmbedPDF view (ADR-0007). A new
   * buffer by identity means the file changed and the view reopens it.
   */
  documentBytes: ArrayBuffer | null;
  /**
   * The file's own bytes as the view was given them: `documentBytes`, or —
   * while the view shows other layers by choice — the file with its own
   * layer visibility, not the view's copy. What its signatures are checked on.
   */
  fileBytes: ArrayBuffer | null;
  /** The password the open file was unlocked with, for the EmbedPDF view. Memory only. */
  documentPassword: string | undefined;
  recent: string[];
  /** Opens a PDF; a protected one asks for its password (`passwordPrompt`) first. */
  /** Opens `file`; resolves `true` once it is on screen (or was already), `false` when it was not opened. */
  openFile: (file: File, password?: string, options?: OpenOptions) => Promise<boolean>;
  /** The File the open document came from, by identity (null with none open): who opened it can tell it is theirs. */
  openedFile: File | null;
  /** Tries the protected file again with this password. */
  unlockFile: (password: string) => void;
  cancelUnlock: () => void;
  /**
   * Files dropped on the window. A tool that claimed drops takes them; else,
   * with `combine`, they join the open file in Combine, and otherwise the PDF
   * opens — several PDFs with nothing open go to Combine together.
   */
  dropFiles: (files: ArrayLike<File>, intent?: DropIntent) => void;
  /** Files a drop sent to Combine, taken (once) by the panel as it opens. */
  takeCombineDrop: () => File[];
  /**
   * Create PDF: files of other kinds — Word, Excel, PowerPoint, web pages,
   * Markdown, text, pictures — to make into a PDF. The Create panel opens
   * and makes it at once; one already open adds them to its list.
   */
  startCreate: (files: readonly File[]) => void;
  /** Files `startCreate` sent to Create, taken (once) by its panel as it opens. */
  takeCreateFiles: () => File[];
  /** The page to open what they make at, if one was asked for (a search hit in a Word file); once too. */
  takeCreatePage: () => number | undefined;
  /** A panel claims the window's drops while it is open (`null` gives them back); Combine adds them to its list. */
  claimDrops: (target: DropTarget | null) => void;
  /** What the drop overlay says a drop will do. */
  dropLabel: TKey;
  /** A tool has claimed the window's drops. */
  dropClaimed: boolean;
  /** Opens the first PDF in a drop or picker selection. */
  openFiles: (files: ArrayLike<File>, options?: OpenOptions) => Promise<void>;
  /**
   * How many of this window's documents have unsaved changes, once what is
   * still on its way has landed: for the host's question before it quits or
   * closes the window (`updates/unsaved.ts`).
   */
  unsavedNow: () => Promise<number>;
  /** Closes the live tab: the next one shows, or the home screen when it was the last. Unsaved changes are asked about first. */
  closeDocument: () => void;
  /**
   * The live document has changes not saved yet: Warraq's edits, EmbedPDF's
   * (a drawing, a filled field, a comment), or it was made here and never saved.
   */
  liveEdited: boolean;
  /** A tab with unsaved changes about to close: the question on screen, or null. */
  closeQuestion: { key: number; name: string } | null;
  /** The answer to `closeQuestion`. */
  answerClose: (answer: CloseAnswer) => void;
  /** The documents open, in order (`tabs.ts`); the live one has no parked file. */
  tabs: readonly DocTab<SaveTarget>[];
  activeTab: number | null;
  /** Shows a parked tab where it was left (a tab brought back from the last run is read first). */
  /** `page`: where to, when it is not where the tab was left (a citation). */
  activateTab: (key: number, page?: number) => void;
  closeTab: (key: number) => void;
  /** A tab's file as it is now: the live one's edits included, a parked one's as left, a restored one's read from disk. */
  tabBytes: (key: number) => Promise<ArrayBuffer | null>;
  /** The tab groups (`tabs.ts`), in no particular order: the tabs' order places them. */
  groups: readonly TabGroup[];
  /** Puts these tabs in a new group, and gives its id. */
  groupTabs: (keys: readonly number[]) => number | null;
  addTabToGroup: (key: number, group: number) => void;
  removeTabFromGroup: (key: number) => void;
  /** Every tab of the group out of it; the group goes, the tabs stay. */
  ungroup: (group: number) => void;
  updateGroup: (group: number, patch: Partial<Pick<TabGroup, 'name' | 'colour' | 'collapsed'>>) => void;
  /** Closes every tab of the group, asking about unsaved work as one tab's close does. */
  closeGroup: (group: number) => Promise<void>;
  /** Tab `key` to `index` (counted without it), in `group` or none. */
  moveTab: (key: number, index: number, group: number | null) => void;
  /**
   * Copies pages (0-based) of the live document to the end of a parked
   * tab's, or, with `null`, into a new tab of their own.
   */
  copyPagesToTab: (key: number | null, pages: readonly number[]) => Promise<void>;
  /** Shows the file picker: the native panel on desktop, `<input type="file">` in a browser. */
  requestOpenFile: () => void;
  /** Opens a recent file again: directly on the desktop, through the picker in a browser. */
  openRecent: (name: string) => void;
  /**
   * Create PDF's picker: Word, Excel, PowerPoint, web pages, text and
   * pictures, several at once, which then go to `startCreate`. The same
   * hidden input as Open, so the page never has two.
   */
  requestCreateFiles: () => void;
  /** Called by the EmbedPDF view once its plugin registry is ready. */
  attachEmbed: (registry: PluginRegistry) => void;
  /** Called by the form runtime with the open form's checks, and with null when they end: Save waits for them. */
  attachFormChecks: (checks: FormChecks | null) => void;
  /** EmbedPDF's plugin registry once it is ready: the toolbar reads its zoom. */
  embedRegistry: PluginRegistry | null;
  /** Called by the EmbedPDF view each time it has opened a file, with the bytes it opened. */
  embedOpened: () => void;
  embedSettled: (moved: boolean) => void;
  /** EmbedPDF has loaded the bytes it was given: its copy is the one to read from here. */
  embedLoaded: (bytes: ArrayBuffer, id: string) => void;
  /** Called by the EmbedPDF view when it could not open a file: `firstOpen` when the file had just come on screen. */
  viewFailed: (firstOpen: boolean) => void;
  /** Runs one of the EmbedPDF viewer's registered commands (ADR-0007). */
  runEmbedCommand: (command: string) => void;
  /**
   * Whether EmbedPDF is the view on screen; Warraq's own takes over while
   * editing text. Menus, shortcuts and the toolbar act on whichever this
   * says — before, they always drove Warraq's view, and did nothing visible
   * while EmbedPDF showed the page.
   */
  embedShowing: boolean;
  /** Zoom, fit, find, the page sidebar, print, undo and redo, on the view on screen. */
  viewCommand: (command: ViewCommand) => void;
  /** Whether a toggle — fit width, fit page, the sidebar, find — is on in the view on screen. */
  viewCommandOn: (command: ViewCommand) => boolean;
  canUndo: boolean;
  canRedo: boolean;
  /**
   * EmbedPDF prints through the browser's print dialog. The desktop app has no
   * route to the system one yet, so it offers no Print rather than a dead one.
   */
  canPrint: boolean;
  /** Printing by pages: how far drawing the pages for print has come; null when nothing is being prepared. */
  printing: PrintProgress | null;
  /** Stops preparing a print by pages. */
  cancelPrint: () => void;
  /** Brings a page (one-based) to the top of the view on screen; smoothly unless told `instant`. */
  goToPage: (page: number, behavior?: ScrollBehavior, place?: PagePlace | null) => void;
  /** The page the view on screen really shows, and every page partly on screen; null while no view can say (EmbedPDF not ready). */
  pageInView: () => PageInView | null;
  /** Organize pages: one change to the pages of the open document; `blobs` go with it to the core. `false` if it failed. */
  organizePages: (
    op: OrganizeOp,
    args: object,
    selectAfter: (pageCount: number) => number[],
    blobs?: ArrayBuffer[],
  ) => Promise<boolean>;
  /** Organize pages: the chosen pages as a new file, saved beside the open one. */
  extractPages: (pages: number[]) => Promise<void>;
  /**
   * Organize pages: every page of another PDF, inserted at `at` (0 is first),
   * as one change that can be undone. A protected file needs its password.
   */
  insertPagesFromFile: (file: { name: string; bytes: ArrayBuffer }, at: number, password?: string) => Promise<InsertOutcome>;
  /** Organize pages: the document as several files, `parts` of its pages each, saved as one zip; `false` if cancelled. */
  splitDocument: (parts: number[][], word: string) => Promise<boolean>;
  /** The open file as it stands now, with whatever either engine has changed. */
  currentFileBytes: () => Promise<ArrayBuffer | null>;
  /**
   * The same, for a tool that changes the file whole (Page marks): kept as an
   * update of the file's own bytes where it can be, so what the tool appends
   * comes after them and taking it off again gives them back.
   */
  fileBytesForChange: () => Promise<ArrayBuffer | null>;
  /** Areas marked for redaction in the EmbedPDF view and not yet applied: their text is still in the file. */
  pendingRedactions: number;
  /**
   * Search-and-redact: pending redaction marks in the EmbedPDF view, one per
   * match, over its glyph boxes; its Apply removes what is under them.
   * Returns how many were marked.
   */
  markForRedaction: (marks: readonly RedactionMark[]) => number;
  /**
   * The file as it stands — what either engine has changed, kept as an update
   * of the file's own bytes where it can be — with its own layer visibility,
   * not the one the view shows. What the document panes read and change.
   */
  readFile: () => Promise<ArrayBuffer | null>;
  /**
   * The open file, replaced by `bytes` in both views: a change made outside
   * them (Page marks, attachments, hidden information); it counts as an edit,
   * and is one step of the undo history.
   * `madeFrom` is the file the new one was made from, exactly as `readFile`
   * or `fileBytesForChange` handed it over: if the document was changed
   * since then, the new file is refused (it throws) rather than put in
   * place of what the person did meanwhile. `forgetHistory` is for a change
   * whose point is that what it took out is gone (hidden information):
   * nothing from before it can be brought back with Undo.
   */
  replaceFile: (bytes: ArrayBuffer, madeFrom?: ArrayBuffer, options?: { forgetHistory?: boolean }) => Promise<void>;
  /** The layers the view shows by choice, by id; null while it shows the file's own visibility. */
  layersShown: readonly string[] | null;
  /** Shows exactly these layers, in a copy the view draws; the file is not changed. */
  showLayers: (visible: readonly string[]) => Promise<void>;
  /** Makes the layers shown now the file's own visibility, to be saved with it. */
  keepLayerVisibility: () => void;
  /** Back to the layer visibility the file has itself. */
  resetLayers: () => Promise<void>;
  /** Combine files: one new file of every page of `files`, in order, opened in place of the current one. */
  combineFiles: (files: readonly CombineInput[], word?: string) => Promise<void>;
  /** Compress: a smaller copy of the file as it stands now; the open one is not changed. */
  compressFile: (options: CompressChoice) => Promise<CompressResult>;
  /** Saves bytes as a new PDF beside the open one (the native panel on desktop). */
  saveCopy: (bytes: ArrayBuffer, name: string) => Promise<boolean>;
  /**
   * Scan & OCR: reads the scanned pages with Tesseract — cleaned up first, as
   * `options` say — and writes what it read into the file as an invisible
   * text layer, which then reopens in both views.
   */
  recognizeText: (
    languages: readonly OcrLanguage[],
    scope: OcrScope,
    onProgress: (progress: OcrProgress) => void,
    signal?: AbortSignal,
    options?: ReadOptions,
  ) => Promise<OcrOutcome>;
  /** Saves an HTML page — Compare's report — the same way; `false` if the panel was cancelled. */
  saveReport: (html: string, name: string) => Promise<boolean>;
  /** Says of a file just made from one that asks for a password that it opens without it (`openCopy.ts`). */
  tellOpen: (copy: OpenCopy) => void;
  /**
   * A core operation on the file as it stands (`op` is static: the file goes
   * in, with the bundled Amiri after it when `font`), its answer opened in
   * place in both engines — Prepare form's fields and calculations. The file
   * goes in as an update of the bytes it was opened with, so what they held
   * stays as it was. Resolves to the operation's answer.
   */
  transformFile: <T>(op: string, args: object, options?: { font?: boolean }) => Promise<{ result: T; changed: boolean }>;
  clearRecent: () => void;
  /** Takes one file off the home screen's recent list; the file itself is not touched. */
  removeRecent: (name: string) => void;
  /**
   * Organize pages: page `index` (0-based) replaced by every page of another
   * PDF, as one change that can be undone. A protected file needs its password.
   */
  replacePageFromFile: (file: { name: string; bytes: ArrayBuffer }, index: number, password?: string) => Promise<InsertOutcome>;
  /**
   * Replaces a paragraph and records it on the undo stack. What is asked
   * together with the words (`also`) is part of the same step: a move, a new
   * width for its lines. False when it could not be made: the person has been
   * told, the page is as it was, and what they typed is still in the editor.
   */
  commitParagraph: (entry: EditEntry, also?: WithWords) => Promise<boolean>;
  /** Puts a new line of text on a page (0-based). False when it could not be, as above. */
  addText: (page: number, words: NewText) => Promise<boolean>;
  /**
   * Records a picture, link or text-block change on the undo stack: `before`
   * is the file as it was (`save()` just before the change), put back on Undo.
   * `chosen` is the block of text it was made to, where it was to one.
   */
  rememberFileChange: (page: number, before: Uint8Array, chosen?: ChosenAround) => void;
  /**
   * Whether `doc` is still the open document. A change takes the core a
   * moment: it asks before it keeps what it made, and drops it when the tab
   * was closed or left meanwhile.
   */
  stillOpen: (doc: RemoteDocument) => boolean;
  /**
   * Makes `change` once those asked for before it have ended, and counts it
   * among the changes under way from the moment it is asked for until it has
   * ended, however it ended: Save, a tab being left and the hand-over between
   * the engines wait for those. It is handed the document as the engine holds
   * it when its turn comes (Undo puts another copy in its place); `null`, and
   * nothing is made, when the file it was asked on is not the open one any more.
   */
  changeInTurn: <T>(change: (doc: RemoteDocument) => Promise<T>) => Promise<T | null>;
  /** A page's edit counter as it is this moment; the state drawn on screen can be a moment behind it. */
  pageRevision: (page: number) => number;
  /** Takes back the last change to the document, whichever tool made it. */
  undoEdit: () => Promise<void>;
  /** Makes the change that was undone again. */
  redoEdit: () => Promise<void>;
  /** `save()` plus a download of `<original-name>.pdf` — or, while a `SaveTarget` claims Save, to it. */
  saveDocument: () => Promise<boolean>;
  /** Save to this device (a download, or the native save panel), whatever claims Save. */
  saveToDevice: () => Promise<boolean>;
  /** The bytes Save writes: the file as it stands, kept as an update of its own bytes where it can be. */
  bytesForSave: () => Promise<Uint8Array<ArrayBuffer> | null>;
  /** The same, with the generation of the document it is the file of: what `markSaved` is told once it is written. */
  readForSave: () => Promise<ReadAt<Uint8Array<ArrayBuffer>> | null>;
  /** The state of the document on screen now, as `readForSave` numbers it: the same number is the same file. */
  documentGeneration: () => number;
  /** Something was taken out of tab `tab`'s document for good (Redact) since it was last saved. */
  takenOutUnsaved: (tab: number) => boolean;
  /** The file of a tab as it was opened or last saved; null when that is not known. */
  fileAsSaved: (tab: number) => Promise<ArrayBuffer | null>;
  /** The file of `generation` was written: "Edited" goes only if nothing changed since. True when it went. */
  markSaved: (generation: number) => boolean;
  /** Where Save writes while `target` claims it; `null` gives Save back to the device. */
  claimSave: (target: SaveTarget | null) => void;
  /** What claims Save for the live document (a drive file's own claim, kept by its tab), or `null`. */
  saveClaim: SaveTarget | null;
}

const StateContext = createContext<AppState | null>(null);
const DispatchContext = createContext<Dispatch<AppAction> | null>(null);
const ServicesContext = createContext<AppServices | null>(null);

/** A file the desktop host read for us, in the shape the open path expects. */
/** Why a file opened from outside could not be read, in the words shown (they name the file). */
const OUTSIDE_FAILURES: Record<OpenFailure, TKey> = {
  gone: 'error.outsideGone',
  away: 'error.outsideAway',
  tooBig: 'error.outsideBig',
  unread: 'error.outsideUnread',
};

function toFile(picked: PickedFile): File {
  return keepNativePath(new File([picked.bytes], picked.name, { type: typeForName(picked.name) }), picked.path);
}

/** A dropped or picked file whose name or type says PDF; see `pdfFile.ts`. */
export const isPdfFile = namedLikePdf;

/** A file whose name says Create PDF can read it (Word, a picture…); its content decides later. */
function namedForCreate(file: File): boolean {
  const extension = file.name.toLowerCase().split('.').pop() ?? '';
  return file.name.includes('.') && CREATE_EXTENSIONS.includes(extension);
}

function errorKeyFor(err: unknown): TKey {
  const code = (err as { code?: string } | null)?.code;
  return code === 'E_PASSWORD' ? 'error.password' : 'error.open';
}

/** How a file that takes the open one's place stands to the undo history: with neither, nothing before it can be undone. */
interface ReplaceOptions {
  /** The file it was made from: this is a new step, and Undo puts that back. */
  before?: ArrayBuffer | null;
  /** It is a step of the history itself, which leaves `stack`; `current`, the file until now, takes the copy's place. */
  step?: { stack: AppState['edit']['stack']; snapshot: number; current: ArrayBuffer };
  /** The same pages of the same size: the view stays where it is on them. */
  samePages?: boolean;
}

const TOAST_MS = 3000;
/**
 * The largest file whose saves are kept as an update of it: the core holds
 * both copies at once to compare them (`file.rebase`), and past this a
 * browser tab runs short of memory.
 */
const REBASE_LIMIT = 150 * 1024 * 1024;

/**
 * The actions that change the open document, or put another in its place:
 * each is a new generation of it (`docTruth.ts`). EmbedPDF's own changes are
 * counted where they are heard (`watch`, below).
 */
type DocumentChange = Extract<
  AppAction,
  { type: 'DOCUMENT_OPENED' | 'DOCUMENT_CLOSED' | 'DOCUMENT_RESHAPED' | 'EDIT_APPLIED' | 'EDIT_FILE_CHANGED' | 'EDIT_STEPPED' }
>;
/** Those, the save that takes "Edited" off, and what can be undone: what the state is told about the document itself. */
type DocumentNews = DocumentChange | Extract<AppAction, { type: 'DOCUMENT_SAVED' | 'HISTORY_SET' }>;

/**
 * How long a reader waits for a hand-over between the engines before it
 * refuses. Long, because waiting gives the right file and the old limit
 * (20 s, then the old copy was read anyway) was passed on a busy machine.
 */
const HANDOVER_LIMIT_MS = 45_000;

/** EmbedPDF's ink commitDelay (800 ms) plus a margin; see `readView`. */
const INK_SETTLE_MS = 1000;
/**
 * How long closing a tab waits for a change still on its way before it asks
 * anyway. Short: a change is written in well under a second, and one held up
 * for longer (an edit fetching its font over a dead network) must not leave
 * the close button doing nothing.
 */
const CLOSE_SETTLE_MS = 5000;
/**
 * The same before Quit, which the host waits three seconds for in all
 * (`ANSWER_LIMIT`, `quit.rs`): what has not landed by then counts as unsaved.
 */
const QUIT_SETTLE_MS = 2000;
/** How long after the person's last key or click a change of theirs may still be on its way uncounted. */
const QUIT_QUIET_MS = 3000;
/** The longest Save waits for EmbedPDF to finish writing marks it is already writing. */
const COMMIT_SETTLE_MS = 10_000;

/** How many recent files the home screen shows (Settings › Home screen), as the app's state follows it. */
const readRecentLimit = () => getSettings().recentLimit;

export function AppProvider({ children }: { children: ReactNode }) {
  // `dispatch` here does not take the actions that say what the document is
  // (a change to it, another in its place, a save): those go through
  // `changeDocument` and `markSaved`, and the compiler refuses one sent past
  // them.
  const [state, dispatch] = useReducer(appReducer, undefined, () => createInitialState(readPreferences())) as [
    AppState,
    Dispatch<Exclude<AppAction, DocumentNews>>,
  ];
  // Which copy of the document is the true one, and how new (`docTruth.ts`).
  const [truth] = useState(createDocTruth);
  // Async work reads the latest state through this ref, never a stale closure.
  const stateRef = useRef(state);
  /** What the state has been told about the document so far, and how much of it the state drawn last has in it. */
  const documentTold = useRef(0);
  const [documentDrawn, setDocumentDrawn] = useState(0);
  /**
   * What the document is now goes into `stateRef` the moment it is told, not
   * when the screen is next drawn: whatever runs straight after a change
   * asks `stateRef` what the document is. A page deleted and another tab
   * chosen in the same breath: the tab was put away with the page gone and
   * no "Edited" on it, because the state still said nothing had changed
   * (2026-12-21).
   */
  const tellDocument = useCallback(
    (action: DocumentNews) => {
      stateRef.current = appReducer(stateRef.current, action);
      documentTold.current += 1;
      // Drawn together with the action itself, so the count says what a drawn state has in it.
      setDocumentDrawn(documentTold.current);
      (dispatch as Dispatch<AppAction>)(action);
    },
    [dispatch],
  );
  /**
   * A change to the document, or another in its place: counted the moment it
   * is made. `handed`: nothing changed, the engine took over the file as it
   * was read at that generation.
   */
  const changeDocument = useCallback(
    (action: DocumentChange, handed?: number) => {
      if (handed === undefined) truth.changed();
      else truth.handedOn(handed);
      tellDocument(action);
    },
    [truth, tellDocument],
  );
  const [document, setDocument] = useState<RemoteDocument | null>(null);
  const [documentBytes, drawDocumentBytes] = useState<ArrayBuffer | null>(null);
  const documentBytesRef = useRef<ArrayBuffer | null>(null);
  useEffect(() => {
    documentBytesRef.current = documentBytes;
  }, [documentBytes]);
  const [documentPassword, setDocumentPassword] = useState<string | undefined>(undefined);
  const passwordRef = useRef<string | undefined>(undefined);
  /** Print, for the drop zone's Print tile: set once `printFile` exists below. */
  const printFileRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    passwordRef.current = documentPassword;
  }, [documentPassword]);
  // The protected file waiting for its password, and how it was being opened.
  const lockedFile = useRef<File | null>(null);
  const lockedOptions = useRef<OpenOptions | undefined>(undefined);
  const [openedFile, setOpenedFile] = useState<File | null>(null);
  const [keptRecent, setRecent] = useState<string[]>(() => readRecent());
  // Settings › Home screen › How many to keep, at once: with 50 kept and 10
  // chosen, the list went on showing all 50 until the next file was opened,
  // as if the setting had done nothing (the settings proof, 2026-12-21). The
  // names past the number stay kept until then, so choosing more again shows
  // them again.
  const recentLimit = useSyncExternalStore(subscribeSettings, readRecentLimit, readRecentLimit);
  const recent = useMemo(() => (keptRecent.length > recentLimit ? keptRecent.slice(0, recentLimit) : keptRecent), [keptRecent, recentLimit]);
  // Something was marked for redaction in the open file: the home screen keeps
  // no picture of its first page until it is opened again (home/recentPicture.ts).
  const pictureBlocked = useRef(false);
  const documentRef = useRef<RemoteDocument | null>(null);
  const [changes] = useState(changesUnderWay);
  const underWay = changes.track;
  /** Changes made in Edit (text, pictures, links, undo): one at a time, in the order they were asked for. */
  const changeInTurn = useCallback(
    <T,>(change: (doc: RemoteDocument) => Promise<T>): Promise<T | null> => {
      const askedOn = stateRef.current.document?.id;
      return changes.inTurn(async () => {
        const doc = documentRef.current;
        return doc && stateRef.current.document?.id === askedOn ? change(doc) : null;
      });
    },
    [changes],
  );
  /**
   * Page changes asked for from the reading view (`changePagesInView`), from
   * the moment they are asked for. Such a change reads the file before it
   * changes it, so it cannot be counted among `changes`, which that read
   * waits for: readers wait for these as well, all but the change's own.
   */
  const [viewChanges] = useState(changesUnderWay);
  /**
   * Pages on their way to another tab (`copyPagesToTab`). Whatever shows or
   * closes a tab, or opens a file, waits for them: the tab clicked before they
   * had arrived was shown without them, and the copy was given up (L53). Not
   * among `changes`: those are the open document's, and go with it.
   */
  const [pageCopies] = useState(changesUnderWay);
  /** The file as it was last saved (or opened): what goes to its versions at the next save. */
  const savedBytesRef = useRef<ArrayBuffer | null>(null);
  // The EmbedPDF view's registry (ADR-0007): the document as it holds it —
  // annotations, redactions, filled fields — is read back through its engine.
  const embedRef = useRef<PluginRegistry | null>(null);
  // The view's own writes still on their way (`embed/embedWrites.ts`).
  const viewWrites = useRef<ViewWrites | null>(null);
  const smallPages = useRef<SmallPagesKeeper | null>(null);
  const [embed, setEmbed] = useState<PluginRegistry | null>(null);
  const [embedHistory, setEmbedHistory] = useState({ canUndo: false, canRedo: false });
  // EmbedPDF's changes to the file on screen since it opened or was saved:
  // each change to its history counts (a drawing, a field filled, an undo),
  // the count starts again for each file it opens, and Save marks where it
  // stood. A drawing used to be lost without a word when its tab was closed
  // (First Five, Rami, 2026-10-31).
  const embedEditsRef = useRef({ made: 0, saved: 0 });
  const [embedDirty, setEmbedDirty] = useState(false);
  const noteEmbedEdits = useCallback((next: { made: number; saved: number }) => {
    embedEditsRef.current = next;
    setEmbedDirty(next.made !== next.saved);
  }, []);
  /**
   * When a pointer last let go of the page in the view. The view's pen keeps
   * a stroke for a moment after it is lifted and writes it then
   * (`INK_SETTLE_MS`): until it has, nothing says the document was changed.
   */
  const viewTouchedAt = useRef(0);
  useEffect(() => {
    const note = (event: PointerEvent) => {
      const inView = event.composedPath().some((each) => each instanceof Element && each.localName === 'embedpdf-container');
      if (inView) viewTouchedAt.current = Date.now();
    };
    window.addEventListener('pointerup', note, true);
    return () => window.removeEventListener('pointerup', note, true);
  }, []);
  /** Resolves once a stroke the view's pen may still be keeping has been written: at once, unless the pen was lifted a moment ago. */
  const penSettled = useCallback(async () => {
    const kept = INK_SETTLE_MS - (Date.now() - viewTouchedAt.current);
    const registry = embedRef.current;
    if (kept <= 0 || !registry) return;
    let pen = false;
    try {
      const id = capability<{ getActiveDocumentId(): string | null }>(registry, 'document-manager')?.getActiveDocumentId();
      const tool = id
        ? capability<{ forDocument(documentId: string): { getActiveTool(): unknown } }>(registry, 'annotation')?.forDocument(id).getActiveTool()
        : null;
      const toolId = typeof tool === 'string' ? tool : (tool as { id?: string } | null)?.id;
      pen = typeof toolId === 'string' && /ink/i.test(toolId);
    } catch {
      // No document in the view: no pen either.
    }
    if (pen) await new Promise((resolve) => setTimeout(resolve, kept));
  }, []);
  const [pendingRedactions, setPendingRedactions] = useState(0);
  // Layers shown by choice (the Layers pane): the view draws a copy whose
  // default configuration shows them, and the file keeps its own until the
  // person keeps these with it. `layerOwnRef` is the file with its own.
  const layerOwnRef = useRef<ArrayBuffer | null>(null);
  // The same, for what renders from it (`fileBytes`).
  const [layerOwn, setLayerOwn] = useState<ArrayBuffer | null>(null);
  // A redaction was marked since `layerOwnRef` was taken: its bytes still
  // hold what the redaction removes, so nothing may be kept as an update of
  // them. Unlike `redactedRef` below, which follows the bytes the view was
  // given, a switch of engines or a replaced view does not clear it: only
  // taking new own bytes does.
  const layerOwnRedactedRef = useRef(false);
  const keepLayerOwn = useCallback((bytes: ArrayBuffer | null) => {
    layerOwnRef.current = bytes;
    layerOwnRedactedRef.current = false;
    setLayerOwn(bytes);
  }, []);
  const layersShownRef = useRef<readonly string[] | null>(null);
  const [layersShown, setLayersShown] = useState<readonly string[] | null>(null);
  const forgetLayerView = useCallback(() => {
    keepLayerOwn(null);
    layersShownRef.current = null;
    setLayersShown(null);
  }, [keepLayerOwn]);
  // The page to come back to when the view reopens a copy of the same file.
  const returnToPage = useRef<number | null>(null);
  /** EmbedPDF's view is the one on screen (`embedShowing` below). */
  const embedShowingRef = useRef(false);
  const syncedRevision = useRef(0);
  const wasWarraqs = useRef(false);
  /** A switch between the engines is being carried out (the effect below). */
  const switchInFlight = useRef(false);
  /** The generation each file handed to a tool was read at (`readFile`), by the bytes themselves. */
  const readAt = useRef(new WeakMap<ArrayBuffer, number>());
  // The bytes EmbedPDF was given, and whether redaction marks were made on
  // them since: saves are kept as an update of those bytes, but not after a
  // redaction, whose point is that nothing under it survives anywhere.
  const embedBytesRef = useRef<ArrayBuffer | null>(null);
  const redactedRef = useRef(false);
  /**
   * Something was taken out of a tab's document for good (Redact), and the
   * file was not saved since: the generation that first had it out. The save
   * that writes it takes the copies from before away (`savedWithoutIt`).
   */
  const takenOutAt = useRef(new Map<number, number>());
  /**
   * The view is given another file (null: it is closed). The only way to do
   * it: from here a read takes these bytes, until the view has loaded them
   * (`readView`). At once, and never again when React draws them: an effect
   * did that as well, and with two steps of Undo pressed quickly the first
   * one's ran after the second one's bytes were given. The view was then
   * taken to be up to date with the older file, and Save read it: it failed,
   * or wrote the file without the last step and called it saved (2026-12-31).
   */
  const giveView = useCallback(
    (bytes: ArrayBuffer | null) => {
      embedBytesRef.current = bytes;
      truth.viewGiven(bytes);
      redactedRef.current = false;
      drawDocumentBytes(bytes);
    },
    [truth],
  );
  /** The bytes of the file last brought on screen in another's place: until the view has loaded them it shows that other one. */
  const comingRef = useRef<ArrayBuffer | null>(null);
  /** The files on the other side of each step of the undo history (`edit.stack`). */
  const [copies] = useState(createFileCopies);
  /** The histories of the documents in the background tabs. */
  const [tabHistories] = useState(createTabHistories);
  /**
   * The entry put on the history when the file left the view with marks made
   * there (`viewChanges` below), while the view still has them as steps of
   * its own: handed back unchanged, it takes them back one by one.
   */
  const viewEntry = useRef<number | null>(null);
  /** What can be undone, now: another history over the same document. */
  const setHistory = useCallback((stack: AppState['edit']['stack']) => tellDocument({ type: 'HISTORY_SET', stack }), [tellDocument]);
  /**
   * The live document leaves the screen: its tab is closed, or another
   * document takes its place. A switch between the engines under way for it
   * is over (`docTruth.ts`): the view may have gone with it, so what the
   * switch waits for may never come, and what it would write belongs to no
   * document that is left. Its changes still under way are waited for no
   * longer either (`underWay.ts`): what they make is dropped (`stillOpen`).
   * The one that comes next starts with the same file in both engines, and
   * with its own history or none, never this one's: a page deleted in one tab, another tab
   * chosen, Undo, and the first document's pages were in the second tab, to
   * be saved under its name (2026-12-21).
   */
  const leaveDocument = useCallback(() => {
    truth.letGo();
    changes.forget();
    viewChanges.forget();
    switchInFlight.current = false;
    syncedRevision.current = 0;
    dispatch({ type: 'SWITCH_DONE' });
    viewEntry.current = null;
    // Its page is not one to go to in the next document.
    returnToPage.current = null;
    setHistory(EMPTY_EDIT_STACK);
    // The next document's marks are counted when the view shows it.
    setPendingRedactions(0);
  }, [truth, changes, viewChanges, setHistory]);
  /**
   * Whether `doc` is still the open document, as the engine holds it. A
   * change takes the engine a moment, and the tab can be closed or left
   * meanwhile: what the change made is then no part of the document on
   * screen, and is dropped. Kept, it went to the document that had taken
   * its place: its undo history (the closed file's bytes, one Undo away),
   * its page count, or "The pages could not be changed." over a document
   * nobody had touched (2026-12-21).
   */
  const stillOpen = useCallback((doc: RemoteDocument) => documentRef.current === doc, []);
  const openSequence = useRef(0);
  // Document tabs (`tabs.ts`). The refs are what async work reads; `commitTabs` keeps both.
  const [tabs, setTabs] = useState<DocTab<SaveTarget>[]>([]);
  const tabsRef = useRef<DocTab<SaveTarget>[]>([]);
  const [activeTab, setActiveTabState] = useState<number | null>(null);
  const activeTabRef = useRef<number | null>(null);
  const nextTabKey = useRef(1);
  // Tab groups: a tab names its group; a group with no tab left goes.
  const [groups, setGroups] = useState<TabGroup[]>([]);
  const groupsRef = useRef<TabGroup[]>([]);
  const nextGroupId = useRef(1);
  const commitTabs = useCallback((next: DocTab<SaveTarget>[], live: number | null) => {
    tabsRef.current = next;
    activeTabRef.current = live;
    setTabs(next);
    setActiveTabState(live);
    tabHistories.keepOnly(new Set(next.map((tab) => tab.key)));
    const kept = pruneGroups(next, groupsRef.current);
    if (kept !== groupsRef.current) {
      groupsRef.current = kept;
      setGroups(kept);
    }
  }, [tabHistories]);
  const commitGroups = useCallback(
    (next: { tabs: DocTab<SaveTarget>[]; groups: TabGroup[] }) => {
      groupsRef.current = next.groups;
      setGroups(next.groups);
      commitTabs(next.tabs, activeTabRef.current);
    },
    [commitTabs],
  );
  /** The session (`session.rs`) is written only once the last one was read back, or it would be lost. */
  const sessionReady = useRef(false);
  /** The live document's file as it is now, edits and marks included; set once `readFile` exists below. */
  const liveBytes = useRef<(forChange?: boolean) => Promise<ArrayBuffer | null>>(async () => null);
  /** The same for what only reads it (`currentFileBytes`), and `replaceCurrentFile`: for the page changes, which are defined before them. */
  const shownBytes = useRef<() => Promise<ArrayBuffer | null>>(async () => null);
  const replaceLive = useRef<(bytes: ArrayBuffer, options: ReplaceOptions) => Promise<void>>(async () => undefined);
  /** The live document's history as its tab keeps it, set once `historyWithView` exists below. */
  const historyToLeave = useRef<() => AppState['edit']['stack']>(() => EMPTY_EDIT_STACK);
  // A file opened from a cloud drive is saved back to it (`cloud/`).
  const saveTarget = useRef<SaveTarget | null>(null);
  // The same, for what renders: who claims Save follows the live tab.
  const [saveClaim, setSaveClaim] = useState<SaveTarget | null>(null);
  const setSaveTarget = useCallback((target: SaveTarget | null) => {
    saveTarget.current = target;
    setSaveClaim(target);
  }, []);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // What the hidden input was last opened for: Open (a PDF) or Create PDF (anything it reads).
  const inputPurpose = useRef<'open' | 'create'>('open');
  const pickFor = (purpose: 'open' | 'create') => {
    const input = fileInputRef.current;
    if (!input) return;
    inputPurpose.current = purpose;
    input.accept = purpose === 'create' ? CREATE_ACCEPT : 'application/pdf,.pdf';
    input.multiple = purpose === 'create';
    input.click();
  };

  const client = useMemo(() => getSharedCoreClient(), []);

  useEffect(() => {
    // A state drawn before something `tellDocument` has already put here
    // would take it out again: the state drawn with it follows.
    if (documentDrawn === documentTold.current) stateRef.current = state;
  }, [state, documentDrawn]);

  // Desktop only: file inputs and download links through the native panels.
  useEffect(() => installDesktopFileBridge(), []);

  useEffect(() => {
    let cancelled = false;
    client.init().then((status) => {
      if (!cancelled) dispatch({ type: 'CORE_STATUS', status });
    });
    return () => {
      cancelled = true;
    };
  }, [client]);

  // Theme: manual override lives on <html data-theme>; "system" removes it.
  // Before the window is first drawn, like the look below: put on after it,
  // every start showed a frame or two of Liquid Glass in the system's blue and
  // then faded into the look the person chose (the settings proof, 2026-12-21).
  useLayoutEffect(() => {
    const root = globalThis.document.documentElement;
    if (state.theme === 'system') delete root.dataset.theme;
    else root.dataset.theme = state.theme;
    writePreferences({ theme: state.theme });
  }, [state.theme]);

  // The look (styles/looks.css) on <html data-look>; Liquid Glass is none.
  useLayoutEffect(() => {
    const root = globalThis.document.documentElement;
    if (state.look === 'glass') delete root.dataset.look;
    else root.dataset.look = state.look;
    writePreferences({ look: state.look });
  }, [state.look]);

  const { open: leftOpen, width: leftWidth, tab: leftTab } = state.leftPane;
  const { open: rightOpen, width: rightWidth } = state.rightPane;
  useEffect(() => {
    writePreferences({
      leftPaneOpen: leftOpen,
      leftPaneWidth: leftWidth,
      leftTab,
      rightPaneOpen: rightOpen,
      rightPaneWidth: rightWidth,
    });
  }, [leftOpen, leftWidth, leftTab, rightOpen, rightWidth]);

  const toastNonce = state.toast?.nonce;
  useEffect(() => {
    if (toastNonce === undefined) return;
    const timer = setTimeout(() => dispatch({ type: 'TOAST_CLEARED' }), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toastNonce]);

  const dropTarget = useRef<DropTarget | null>(null);
  const createFiles = useRef<File[]>([]);
  const createPage = useRef<number | undefined>(undefined);
  const startCreate = useCallback((files: readonly File[], now = false, page?: number) => {
    if (files.length === 0) return;
    createPage.current = page;
    // An open Create panel has claimed the window's drops: the files join its
    // list. One opened from elsewhere (Open with ZOOD, Folders) is made and
    // opened at once, as it is when the panel is closed: listed, it sat
    // there with nothing on screen saying so (0.4.22, ZOOD already running).
    if (dropTarget.current && stateRef.current.rightPane.activeTool === 'create') {
      if (now && dropTarget.current.make) dropTarget.current.make([...files]);
      else dropTarget.current.take([...files]);
      return;
    }
    createFiles.current = [...files];
    dispatch({ type: 'SET_ACTIVE_TOOL', tool: 'create' });
  }, []);

  /** Whether tab `key` holds work not saved yet, what is still being written included. */
  const unsavedIn = useCallback(
    async (key: number): Promise<boolean> => {
      if (key === activeTabRef.current) {
        // Still on its way after the wait: taken as work not saved, as closing a tab does.
        if (!(await viewChanges.settledWithin(CLOSE_SETTLE_MS)) || !(await changes.settledWithin(CLOSE_SETTLE_MS))) return true;
        await penSettled();
      }
      if (!(await pageCopies.settledWithin(CLOSE_SETTLE_MS))) return true;
      if (key === activeTabRef.current && (hasUnsavedEdits(stateRef.current) || embedEditsRef.current.made !== embedEditsRef.current.saved)) return true;
      return tabsRef.current.some((tab) => tab.key === key && tab.edited);
    },
    [changes, viewChanges, pageCopies, penSettled],
  );

  /** The file of tab `key` as it was opened or last saved; null when that is not known. */
  const fileAsSaved = useCallback(async (key: number): Promise<ArrayBuffer | null> => {
    if (key === activeTabRef.current) return savedBytesRef.current;
    const tab = tabsRef.current.find((one) => one.key === key);
    return (await (tab?.saved ?? tab?.parked)?.arrayBuffer()) ?? null;
  }, []);
  /**
   * Whether `bytes` are the file tab `key` was opened from, or last saved as:
   * what is on the disk, whatever was done in the tab since. True when that
   * is not known: nothing is then said to have changed.
   */
  const holds = useCallback(async (tab: DocTab<SaveTarget>, bytes: ArrayBuffer): Promise<boolean> => {
    const own = await fileAsSaved(tab.key);
    return !own || sameBytes(own, bytes);
  }, [fileAsSaved]);

  /** The tab this file is already open in, with the same things in it. */
  const tabHolding = useCallback(
    async (file: File): Promise<DocTab<SaveTarget> | undefined> => {
      const path = nativePathOf(file);
      const what = { name: file.name, size: file.size, path };
      const open = tabOf(tabsRef.current, what);
      if (!open || path) return open;
      // Without a path a name and a size are all there is to go by, and two
      // files can share both: a form filled by two people, the second never
      // opened (break-test, 2026-12-31). So what is in them is compared too.
      const alike = tabsRef.current.filter((tab) => tabOf([tab], what));
      const bytes = await file.arrayBuffer();
      for (const tab of alike) if (await holds(tab, bytes)) return tab;
      return undefined;
    },
    [holds],
  );

  /** Lists a file just opened under Recent, with its picture; settled once that is made. */
  const noteRecent = useCallback(async (file: File, opened: RemoteDocument, password: string | undefined, still: () => boolean): Promise<void> => {
    if (!getSettings().keepRecent) return;
    setRecent(addRecent(file.name, Date.now(), file.size));
    // On the desktop, where it came from too, so it opens again directly.
    const path = nativePathOf(file);
    if (path) rememberRecentPath(file.name, path);
    await keepFirstPage(file.name, opened, password, still);
  }, []);

  // The newest open under way, settled once it is over: opened, refused, or
  // waiting for a password.
  const opening = useRef<{ sequence: number; done: Promise<void> } | null>(null);
  // The last file opened has its tab, behind the one in front (`openBehind`).
  const keptBehind = useRef(false);
  const openAgain = useRef<(file: File, password?: string, options?: OpenOptions) => Promise<boolean>>(async () => false);
  /**
   * A file whose opening was overtaken: another tab was clicked, another file
   * opened or the one on screen closed before it was ready. The newest still
   * comes in front, and this one gets its tab behind it. It used to be let go
   * of, and nothing said so: on a slow or busy computer the file the person
   * chose simply never opened (bug L77, 2027-01-01).
   */
  const openBehind = useCallback(
    async (sequence: number, file: File, password: string | undefined, options: OpenOptions | undefined, fresh: DocTab<SaveTarget> | null, outcome: { opened: RemoteDocument } | { error: unknown }): Promise<boolean> => {
      const opened = 'opened' in outcome ? outcome.opened : null;
      try {
        while (opening.current && opening.current.sequence !== sequence) await opening.current.done;
        // In front after all: nothing else came on screen, or what was asked
        // for is done there (a tool, work brought back after a crash).
        const asking = lockedFile.current !== null;
        if (!asking && ((!documentRef.current && options?.tab === undefined) || options?.recovered || options?.tool)) return await openAgain.current(file, password, options);
        // Going back to a tab that is still there, as it was left: nothing is lost.
        if (options?.tab !== undefined && !options.recovered && !fresh) return false;
        const needsPassword = !opened && 'error' in outcome && errorKeyFor(outcome.error) === 'error.password';
        // One that could not be read is named, without taking away a question for a password.
        if (!opened && 'error' in outcome && !needsPassword && !isNotCurrent(outcome.error)) {
          letGoOf(file);
          if (asking) dispatch({ type: 'TOAST', key: 'error.openNamed', params: { name: file.name } });
          else dispatch({ type: 'DOCUMENT_FAILED', error: 'error.openNamed', name: file.name });
          return false;
        }
        if (fresh) {
          // The tab takes the file as it is on the disk now, unless it was
          // worked in or shown meanwhile. What could be undone was the old copy's.
          const now = tabsRef.current.find((tab) => tab.key === fresh.key);
          if (!now?.parked || now.edited) return false;
          tabHistories.take(fresh.key);
          commitTabs(
            tabsRef.current.map((tab) => (tab.key === fresh.key ? { ...tab, parked: file, saved: undefined, size: file.size } : tab)),
            activeTabRef.current,
          );
          keptBehind.current = true;
          return false;
        }
        // Chosen twice, it has its tab already. Asked again when the tabs
        // changed while that was looked up: two of the same file wake here
        // together, and each made a tab before it saw the other's (L112).
        let asked: typeof tabsRef.current;
        do {
          asked = tabsRef.current;
          if (await tabHolding(file)) return false;
        } while (tabsRef.current !== asked);
        if (tabsRef.current.length >= (options?.outside ? MAX_TABS_OUTSIDE : MAX_TABS)) {
          if (options?.outside && !asking) dispatch({ type: 'DOCUMENT_FAILED', error: 'error.outsideFull', name: file.name });
          else dispatch({ type: 'TOAST', key: 'tabs.full' });
          return false;
        }
        const live = tabsRef.current.find((tab) => tab.key === activeTabRef.current);
        // A page the file does not have (a Library hit's, and the file is
        // shorter now) is not gone to: it is at its start, as when it opens in
        // front (`openFile`). It was at its last page here (row L227).
        const wanted = Math.max(1, options?.page ?? 1);
        commitTabs(
          insertAfter(tabsRef.current, activeTabRef.current, {
            ...(live?.group !== undefined ? { group: live.group } : {}),
            key: nextTabKey.current++,
            name: file.name,
            path: nativePathOf(file),
            size: file.size,
            parked: file,
            // Asked for when the tab is shown, if it is still to be given.
            password: needsPassword ? undefined : password,
            page: opened && wanted > opened.pageCount ? 1 : wanted,
            edited: options?.unsaved === true,
            save: null,
          }),
          activeTabRef.current,
        );
        if (opened && options?.recent !== false) await noteRecent(file, opened, password, () => true).catch(onlyLogged('keeping a picture of the first page'));
        keptBehind.current = true;
        return false;
      } finally {
        void opened?.free();
      }
    },
    [commitTabs, tabHistories, tabHolding, noteRecent],
  );

  // The last file opened went to a window of its own: what follows an open
  // here (the tool a file from outside opens at) is that window's to do.
  const sentToWindow = useRef(false);
  const openFileNow = useCallback(
    async (file: File, password?: string, options?: OpenOptions): Promise<boolean> => {
      sentToWindow.current = false;
      keptBehind.current = false;
      // By content, not by name: see `pdfFile.ts`.
      if (!(await isPdf(file))) {
        // A Word, Excel or other file Create can make a PDF of goes there,
        // wherever it was opened from (Folders, the Library, Starred, search).
        // The PDF made of it opens at the page asked for (`takeCreatePage`).
        if (namedForCreate(file)) startCreate([file], true, options?.page);
        else {
          letGoOf(file);
          dispatch({ type: 'DOCUMENT_FAILED', error: 'error.notPdf' });
        }
        return false;
      }
      // Read before `options` is rebuilt for a tab that already holds the file.
      const keepError = options?.keepError === true;
      // A file already open in a tab is shown there, not opened twice.
      let switching = options?.tab;
      /** The tab that takes this file because the one on the disk is newer. */
      let renewed: DocTab<SaveTarget> | null = null;
      if (switching === undefined) {
        // Work brought back after a crash is shown in its file's tab whatever
        // that tab holds: the session had already opened the file as it is on
        // disk, "already open" was answered, and the recovered copy was then
        // thrown away unread (launch review, 2026-11-15).
        const recovered = options?.recovered;
        let open = recovered ? tabOf(tabsRef.current, { name: file.name, size: file.size, path: nativePathOf(file) }) : await tabHolding(file);
        // Work brought back takes its file's tab, unless that has newer work of
        // its own, not saved yet: it was replaced without a word (break-test, 2026-12-31).
        // Both stay then, the older beside the newer, under a name that says
        // which it is. It is no longer the file at that path.
        if (open && recovered && (await unsavedIn(open.key))) {
          file = new File([file], recovered.beside, { type: file.type });
          open = undefined;
        }
        // The file as it is on disk now is not the one the tab was opened
        // from: someone else saved it since. The tab went on showing the old
        // copy, and nothing said so (break-test, 2026-12-31). With nothing
        // unsaved in it, the tab takes the file as it is now; else the work
        // stays, and it is said.
        let fresh = false;
        if (open && !recovered && !open.lazy && nativePathOf(file) && !(await holds(open, await file.arrayBuffer()))) {
          if (await unsavedIn(open.key)) dispatch({ type: 'DOCUMENT_FAILED', error: 'tabs.changedOnDisk', name: file.name });
          else {
            fresh = true;
            renewed = open;
            password = open.password;
          }
        }
        if (open) {
          if (open.key === activeTabRef.current) {
            if (!recovered && !fresh) return true;
          } else if (open.parked) {
            if (!recovered && !fresh) {
              file = open.parked;
              password = open.password;
            }
          } else if (!open.lazy && !recovered && !fresh) return true;
          // A tab brought back from the last run, not read yet: this file is it,
          // read just now (or work brought back after a crash, still unsaved).
          switching = open.key;
          options = { recent: false, tab: open.key, ...(options?.unsaved ? { unsaved: true } : {}), ...(options?.tool ? { tool: options.tool } : {}), ...(recovered ? { recovered } : {}), ...(options?.page !== undefined ? { page: options.page } : {}) };
        } else if (recovered) {
          // Never sent to a window of its own (that reads the file on disk),
          // and never refused for the number of tabs.
        } else if (getSettings().openIn === 'windows' && documentRef.current && nativePathOf(file) && (await openDocumentWindow(nativePathOf(file)!, options?.tool))) {
          // Settings › Viewing: a second document gets a window of its own.
          sentToWindow.current = true;
          return true;
        } else if (options?.outside) {
          if (tabsRef.current.length >= MAX_TABS_OUTSIDE) {
            dispatch({ type: 'DOCUMENT_FAILED', error: 'error.outsideFull', name: file.name });
            return false;
          }
        } else if (tabsRef.current.length >= MAX_TABS) {
          dispatch({ type: 'TOAST', key: 'tabs.full' });
          return false;
        }
      }
      openSequence.current += 1;
      const sequence = openSequence.current;
      let settle = (): void => {};
      opening.current = { sequence, done: new Promise<void>((resolve) => (settle = resolve)) };
      dispatch({ type: 'DOCUMENT_LOADING', name: file.name, keepError: switching !== undefined || keepError });
      try {
        // The live document, as it is now, for its tab while another shows.
        // (Not when the live tab itself takes recovered work: there is nothing to go back to.)
        const leaving =
          documentRef.current && switching !== activeTabRef.current ? tabsRef.current.find((tab) => tab.key === activeTabRef.current) : undefined;
        let parked: DocTab<SaveTarget> | null = null;
        /** The generation the document being left was read at, for its tab. */
        let parkedAt: number | null = null;
        if (leaving) {
          // Not the bytes it was opened with when it cannot be read as it is
          // on screen: the tab would come back without the last change, and
          // say nothing. The person stays where they are, and is told.
          const now = await liveBytes.current().catch((error: unknown) => {
            if (isNotCurrent(error)) throw error;
            return null;
          });
          if (now) parkedAt = readAt.current.get(now) ?? null;
          const kept = now ?? documentBytesRef.current;
          if (kept) {
            const edit = stateRef.current.edit;
            const own = savedBytesRef.current;
            parked = {
              ...leaving,
              saved: own && !sameBytes(own, kept) ? new File([own], leaving.name, { type: 'application/pdf' }) : undefined,
              parked: keepNativePath(new File([kept], leaving.name, { type: 'application/pdf' }), leaving.path),
              page: wantedHere() ?? stateRef.current.currentPage,
              edited: leaving.edited || edit.revision !== edit.savedRevision || embedEditsRef.current.made !== embedEditsRef.current.saved,
              save: saveTarget.current,
            };
          }
        }
        const bytes = await file.arrayBuffer();
        // Kept before the core takes `bytes` over (it is transferred to the
        // worker); the desktop's core only reads them, so they are kept as they are.
        const kept = client.takesBuffers ? bytes.slice(0) : bytes;
        // The file as it was opened or last saved, for the version the next
        // save keeps: not the tab's work since. Left for another tab and come
        // back to, an edited document passed for the original, and the
        // original was in no version (break-test, 2026-12-31).
        const back = switching === undefined ? undefined : tabsRef.current.find((tab) => tab.key === switching);
        let own: ArrayBuffer | null = kept;
        if (back?.parked && (file === back.parked || options?.recovered)) own = await (back.saved ?? back.parked).arrayBuffer();
        else if (options?.recovered && back && switching === activeTabRef.current) own = savedBytesRef.current ?? kept;
        else if (options?.recovered && nativePathOf(file)) {
          // No tab had read the file yet: as it is on disk, or not known.
          own = await readChosenFile(nativePathOf(file)!).then((picked) => picked.bytes, () => null);
        }
        const opened = await client.open(bytes, password);
        if (parked) await glided();
        if (sequence !== openSequence.current) return await openBehind(sequence, file, password, options, renewed, { opened });
        // The document being left was read a moment ago, and the other file
        // has been opened since. Changed meanwhile (a letter typed, a stroke
        // landing), its tab would be put away without that, and say nothing:
        // the person stays where they are, and is told. (Seen in the code,
        // 2026-12-21; not seen to happen.)
        if (parkedAt !== null && !writtenIsCurrent(truth, parkedAt)) {
          void opened.free();
          throw new NotCurrentError();
        }
        lockedFile.current = null;
        lockedOptions.current = undefined;
        // What can be undone in the document being left goes with its tab.
        if (parked) tabHistories.leave(parked.key, parkedAt === null ? EMPTY_EDIT_STACK : historyToLeave.current());
        let history: AppState['edit']['stack'] | undefined;
        // The page the file on screen is on, or was asked for: read again in place, it comes back there.
        const pageHere = wantedHere() ?? returnToPage.current ?? stateRef.current.currentPage;
        // And the tab being left the page it is on now: a page turned a moment
        // before the other tab was clicked arrives while that file opens (row G23).
        // And where on that page: coming back went to its top (L153).
        const placeHere = headedPage() !== null ? headedPlace() : embedShowingRef.current && embedRef.current ? placeOnPage(embedRef.current, pageHere) : null;
        if (parked) parked = { ...parked, page: pageHere, place: placeHere };
        // A page asked for in the file being left is kept with its tab, not gone to in this one.
        forgetWantedHere();
        // Held from here, not from when the view takes the file up: the page box shows first.
        holdPages(HOLD_MS);
        // The tabs: the one left is parked, the one opened is live.
        let tabList = tabsRef.current.map((tab) => (parked && tab.key === parked.key ? parked : tab));
        let live: number;
        if (switching !== undefined && tabList.some((tab) => tab.key === switching)) {
          const back = tabList.find((tab) => tab.key === switching)!;
          // Only over the file that was left there: work brought back after a
          // crash is another file, with nothing before it to go back to.
          const left = tabHistories.take(switching);
          if (back.parked === file) history = left;
          tabList = tabList.map((tab) => (tab.key === switching ? { ...tab, parked: null, saved: undefined, lazy: false, password, edited: tab.edited || options?.unsaved === true } : tab));
          live = switching;
          setSaveTarget(back.save);
          const at = switching === activeTabRef.current ? { page: pageHere, place: placeHere } : back;
          const page = Math.min(at.page, opened.pageCount);
          const place = page === at.page ? (at.place ?? null) : null;
          if (page > 1 || place) requestPage(page, true, place);
        } else {
          live = nextTabKey.current++;
          // Without a tab to go back to, the live document is let go of here.
          if (!parked) tabList = tabList.filter((tab) => tab.key !== activeTabRef.current);
          // Opened from a tab in a group, it joins that group, as a browser's
          // new tab does; else it would split the group in two.
          const from = tabList.find((tab) => tab.key === activeTabRef.current);
          const inGroup = from?.group;
          tabList = insertAfter(tabList, activeTabRef.current, {
            ...(inGroup !== undefined ? { group: inGroup } : {}),
            key: live,
            name: file.name,
            path: nativePathOf(file),
            size: file.size,
            parked: null,
            password,
            page: 1,
            edited: options?.unsaved === true,
            save: null,
          });
          setSaveTarget(null);
        }
        commitTabs(tabList, live);
        // The view's count of unsaved changes was the document's that is
        // leaving (its tab has it, above); this one starts from nothing.
        noteEmbedEdits({ made: 0, saved: 0 });
        leaveDocument();
        void documentRef.current?.free();
        documentRef.current = opened;
        setDocument(opened);
        setDocumentPassword(password);
        // At once: from here the view's side of the file is these bytes,
        // not the document it still shows (`docTruth.ts`).
        giveView(kept);
        comingRef.current = kept;
        savedBytesRef.current = own;
        setOpenedFile(file);
        forgetLayerView();
        changeDocument({
          type: 'DOCUMENT_OPENED',
          ...(history && { stack: history }),
          keepError: switching !== undefined || keepError,
          document: {
            id: opened.id,
            name: file.name,
            pageCount: opened.pageCount,
            pageSizes: opened.pageSizes,
            metadata: opened.info,
          },
        });
        pictureBlocked.current = false;
        // One that could not be kept again stays where it was, for the next start.
        if (options?.recovered) {
          // (Of the file as it is now: whatever is done to it from here comes after.)
          if (options.recovered.takenOut) takenOutAt.current.set(live, truth.generation());
          void adoptRecovery(options.recovered.copy, live, { name: file.name, bytes: kept, path: nativePathOf(file), ...(options.recovered.takenOut && { takenOut: true }), ...(options.recovered.saved && { saved: options.recovered.saved }) }).catch(onlyLogged('keeping the copy of work brought back'));
        }
        // A file from a drive is listed with its drive, and pictured there
        // under the drive's own key (`cloud/`) — not among this device's.
        if (options?.recent !== false) void noteRecent(file, opened, password, () => !pictureBlocked.current);
        return true;
      } catch (err) {
        if (sequence !== openSequence.current) return openBehind(sequence, file, password, options, renewed, { error: err });
        if (isNotCurrent(err)) {
          dispatch({ type: 'DOCUMENT_FAILED', error: 'file.notReady' });
          return false;
        }
        if (errorKeyFor(err) === 'error.password') {
          // Not a failure: ask, and keep the file for the answer.
          lockedFile.current = file;
          lockedOptions.current = options;
          dispatch({ type: 'PASSWORD_NEEDED', name: file.name, wrong: password !== undefined });
          return false;
        }
        letGoOf(file);
        // Which file, and what to do: "Could not open the file" stayed on
        // screen through later steps and read as if they had failed (First Five, Rami).
        dispatch({ type: 'DOCUMENT_FAILED', error: 'error.openNamed', name: file.name });
        return false;
      } finally {
        settle();
        if (opening.current?.sequence === sequence) opening.current = null;
      }
    },
    [client, forgetLayerView, leaveDocument, commitTabs, setSaveTarget, startCreate, truth, changeDocument, noteEmbedEdits, tabHistories, unsavedIn, holds, giveView, tabHolding, openBehind, noteRecent],
  );
  useEffect(() => {
    openAgain.current = openFileNow;
  }, [openFileNow]);

  /** Opens a file, once the pages on their way to another tab are there, at the page asked for. */
  const openFile = useCallback(
    async (file: File, password?: string, options?: OpenOptions): Promise<boolean> => {
      if (!pageCopies.idle()) await pageCopies.settledWithin(HANDOVER_LIMIT_MS);
      const shown = await openFileNow(file, password, options);
      // Not when it went to a window of its own: the file in this one stays where it is.
      // Nor to a page the file no longer has: made shorter since the Library read it, its
      // hit's page was waited for, and the next file opened went there by itself (L63).
      const pages = stateRef.current.document?.pageCount ?? 0;
      if (shown && options?.page !== undefined && !sentToWindow.current && options.page <= pages) requestPage(options.page, true);
      return shown;
    },
    [openFileNow, pageCopies],
  );

  const unlockFile = useCallback(
    (password: string) => {
      if (lockedFile.current) void openFile(lockedFile.current, password, lockedOptions.current);
    },
    [openFile],
  );

  const cancelUnlock = useCallback(() => {
    lockedFile.current = null;
    lockedOptions.current = undefined;
    dispatch({ type: 'PASSWORD_CANCELLED' });
  }, []);

  const openFiles = useCallback(
    async (files: ArrayLike<File>, options?: OpenOptions) => {
      const list = Array.from(files);
      const pdf = list.find(isPdfFile) ?? list[0];
      if (pdf) await openFile(pdf, undefined, options);
    },
    [openFile],
  );

  const [dropLabel, setDropLabel] = useState<TKey>('drop.overlay');
  const claimDrops = useCallback((target: DropTarget | null) => {
    dropTarget.current = target;
    setDropLabel(target?.label ?? 'drop.overlay');
  }, []);
  const combineDrop = useRef<File[]>([]);
  const takeCombineDrop = useCallback(() => combineDrop.current.splice(0), []);
  const takeCreateFiles = useCallback(() => createFiles.current.splice(0), []);
  const takeCreatePage = useCallback(() => {
    const page = createPage.current;
    createPage.current = undefined;
    return page;
  }, []);
  const dropFiles = useCallback(
    (files: ArrayLike<File>, intent?: DropIntent) => {
      const list = Array.from(files);
      if (dropTarget.current) {
        dropTarget.current.take(list);
        return;
      }
      // No PDF among them, but files Create can make one of: that is what the drop is for.
      if (!list.some(isPdfFile) && list.some(namedForCreate)) {
        startCreate(list);
        return;
      }
      // Combine reads each file's first bytes, so a PDF without `.pdf` in its
      // name joins too, and anything else is refused there, by name — rather
      // than replacing the open document.
      const open = stateRef.current.document !== null;
      if (list.length > 0 && ((open && intent !== 'open') || (!open && list.length > 1))) {
        combineDrop.current = list;
        dispatch({ type: 'SET_ACTIVE_TOOL', tool: 'combine' });
        return;
      }
      void openFiles(list);
    },
    [openFiles, startCreate],
  );

  const requestCreateFiles = useCallback(() => {
    if (!isTauriHost()) {
      pickFor('create');
      return;
    }
    void pickFiles([{ name: 'PDF', extensions: CREATE_EXTENSIONS }], true)
      .then((picked) => startCreate(picked.map((file) => new File([file.bytes], file.name))))
      .catch(() => dispatch({ type: 'DOCUMENT_FAILED', error: 'create.failed' }));
  }, [startCreate]);

  /** Lets go of the live document (its tab is the caller's business). */
  const releaseDocument = useCallback(() => {
    openSequence.current += 1;
    leaveDocument();
    noteEmbedEdits({ made: 0, saved: 0 });
    void documentRef.current?.free();
    documentRef.current = null;
    setDocument(null);
    giveView(null);
    setDocumentPassword(undefined);
    setOpenedFile(null);
    forgetLayerView();
    setSaveTarget(null);
  }, [leaveDocument, forgetLayerView, setSaveTarget, noteEmbedEdits, giveView]);

  /**
   * Shows tab `key`: a parked one as it was left; one brought back from the
   * last run read from its file first. A file gone since (moved, renamed,
   * deleted) loses its tab with a message that names it. One that cannot be
   * read now keeps its tab, to be chosen again: a network drive not connected
   * yet at start took every tab of it, for good (break-test, 2026-12-31).
   * Either way, when nothing is on screen, the tab beside it is tried
   * instead, but none on a drive that did not answer.
   */
  const showTab = useCallback(
    async (first: number, page?: number) => {
      let key: number | null = first;
      const tried = new Set<number>();
      const away = new Set<string>();
      // Before the tab's file is looked at: the pages are put in it.
      if (!pageCopies.idle()) await pageCopies.settledWithin(HANDOVER_LIMIT_MS);
      while (key !== null) {
        const tab = tabsRef.current.find((t) => t.key === key);
        if (!tab || key === activeTabRef.current) return;
        const goTo = key === first && page !== undefined ? { page } : {};
        if (tab.parked) {
          await openFile(tab.parked, tab.password, { recent: false, tab: key, ...goTo });
          return;
        }
        if (!tab.lazy || !tab.path) return;
        const read = await readChosenFile(tab.path).then(
          (picked) => ({ picked, failure: null }),
          (error: unknown) => ({ picked: null, failure: openFailureOf(error) }),
        );
        const { picked } = read;
        // Still there, and not closed while it was read.
        if (picked && tabsRef.current.some((t) => t.key === key)) {
          await openFile(keepNativePath(new File([picked.bytes], picked.name, { type: 'application/pdf' }), tab.path), undefined, { recent: false, tab: key, ...goTo });
          return;
        }
        if (read.failure === null) return;
        const { failure } = read;
        tried.add(key);
        if (failure === 'away') away.add(driveOf(tab.path));
        const list = tabsRef.current;
        // The one after it, then the ones before it.
        const at = list.findIndex((t) => t.key === key);
        const next = [...list.slice(at + 1), ...list.slice(0, Math.max(at, 0)).reverse()].find(
          (t) => !tried.has(t.key) && !(t.lazy && t.path && away.has(driveOf(t.path))),
        );
        if (failure === 'gone') {
          commitTabs(
            list.filter((t) => t.key !== key),
            activeTabRef.current,
          );
        }
        const nothingShown: boolean = activeTabRef.current === null && !documentRef.current;
        // The one closed before this is not left on screen when no other can take its place.
        if (nothingShown && !next && (tabsRef.current.length === 0 || stateRef.current.document)) changeDocument({ type: 'DOCUMENT_CLOSED' });
        dispatch({ type: 'DOCUMENT_FAILED', error: failure === 'gone' ? 'tabs.gone' : failure === 'away' ? 'tabs.away' : OUTSIDE_FAILURES[failure], name: tab.name });
        // With a document on screen, the person stays where they are.
        key = nothingShown ? (next?.key ?? null) : null;
      }
    },
    [commitTabs, openFile, changeDocument, pageCopies],
  );

  const activateTab = useCallback((key: number, page?: number) => void showTab(key, page), [showTab]);

  const tabBytes = useCallback(async (key: number): Promise<ArrayBuffer | null> => {
    if (key === activeTabRef.current) return liveBytes.current().catch(() => null);
    const tab = tabsRef.current.find((t) => t.key === key);
    if (tab?.parked) return tab.parked.arrayBuffer();
    if (tab?.lazy && tab.path) return readChosenFile(tab.path).then((picked) => picked.bytes, () => null);
    return null;
  }, []);

  const closeTabNow = useCallback(
    (key: number) => {
      const list = tabsRef.current;
      if (key !== activeTabRef.current) {
        commitTabs(
          list.filter((tab) => tab.key !== key),
          activeTabRef.current,
        );
        return;
      }
      const next = list.find((tab) => tab.key === neighbourOf(list, key));
      const rest = list.filter((tab) => tab.key !== key);
      releaseDocument();
      if (next?.parked || next?.lazy) {
        commitTabs(rest, null);
        void showTab(next.key);
        return;
      }
      commitTabs([], null);
      changeDocument({ type: 'DOCUMENT_CLOSED' });
    },
    [commitTabs, showTab, releaseDocument, changeDocument],
  );

  // Closing a tab with work not saved asks first: Save, Close without saving,
  // or Cancel. Before, the tab simply went, and a drawing or a file just made
  // from Excel with it (First Five, Rami, 2026-10-31).
  const [closeQuestion, setCloseQuestion] = useState<{ key: number; name: string } | null>(null);
  const closeAnswerRef = useRef<((answer: CloseAnswer) => void) | null>(null);
  const answerClose = useCallback((answer: CloseAnswer) => {
    const settle = closeAnswerRef.current;
    closeAnswerRef.current = null;
    setCloseQuestion(null);
    settle?.(answer);
  }, []);
  /** Save, as the toolbar runs it; set once `save` exists further down. True once the file was written. */
  const saveForClose = useRef<() => Promise<boolean>>(async () => false);
  const closingRef = useRef(false);
  const closeTab = useCallback(
    async (key: number) => {
      if (closingRef.current) return;
      // A change still on its way is work not saved yet. Text typed in Edit
      // and the tab's close button clicked with the box still open (a click
      // outside commits): asked while the words were being written, nothing
      // was unsaved yet, and the tab went with them unasked. So did a stroke
      // drawn less than a second before, which the pen had not written yet
      // (2026-12-21).
      // Still on its way after the wait: asked about as work not saved.
      let stillWriting = false;
      if (key === activeTabRef.current) {
        stillWriting = !(await viewChanges.settledWithin(CLOSE_SETTLE_MS)) || !(await changes.settledWithin(CLOSE_SETTLE_MS));
        await penSettled();
      }
      // Pages on their way into this tab are work not saved, and ones on their
      // way out of it are read from it.
      if (!pageCopies.idle()) await pageCopies.settledWithin(CLOSE_SETTLE_MS);
      if (closingRef.current) return;
      const tab = tabsRef.current.find((one) => one.key === key);
      if (!tab) return;
      const live = key === activeTabRef.current;
      const editsLive = () =>
        documentRef.current !== null &&
        (hasUnsavedEdits(stateRef.current) || embedEditsRef.current.made !== embedEditsRef.current.saved);
      if (!(tab.edited || (live && (stillWriting || editsLive())))) {
        closeTabNow(key);
        return;
      }
      closingRef.current = true;
      try {
        // A tab in the background comes on screen first: the question is about
        // the document the person can see, and Save saves that one.
        if (!live) {
          if (!tab.parked) return;
          await openFile(tab.parked, tab.password, { recent: false, tab: key });
          if (activeTabRef.current !== key) return;
        }
        dispatch({ type: 'SHOW_HOME', shown: false });
        const answer = await new Promise<CloseAnswer>((resolve) => {
          closeAnswerRef.current?.('cancel');
          closeAnswerRef.current = resolve;
          setCloseQuestion({ key, name: tab.name });
        });
        if (answer === 'cancel') return;
        if (answer === 'save') {
          if (!(await saveForClose.current())) return;
          // Changed again while the file was being written (a slow drive):
          // that is not in the file, so the tab stays, still "Edited".
          if (activeTabRef.current === key && (tabsRef.current.some((one) => one.key === key && one.edited) || editsLive())) return;
        }
        if (activeTabRef.current === key) closeTabNow(key);
      } finally {
        closingRef.current = false;
      }
    },
    [changes, viewChanges, pageCopies, penSettled, closeTabNow, openFile],
  );

  // When the person last did anything in the window: a moment after a key or
  // a click, what it changed may not have reached any of the counts yet.
  const lastActed = useRef(0);
  useEffect(() => {
    const note = () => {
      lastActed.current = Date.now();
    };
    const kinds = ['keydown', 'input', 'pointerup', 'click', 'drop'] as const;
    for (const kind of kinds) window.addEventListener(kind, note, true);
    return () => {
      for (const kind of kinds) window.removeEventListener(kind, note, true);
    };
  }, []);
  const unsavedNow = useCallback(async (): Promise<number> => {
    // Details typed in Settings are no document's: they are kept, not asked about.
    await keepTypedWallet();
    const editsLive = () =>
      documentRef.current !== null &&
      (hasUnsavedEdits(stateRef.current) || embedEditsRef.current.made !== embedEditsRef.current.saved);
    // Words typed in an edit box that is still open are in no count: Quit's
    // key does not leave the box, as a click on a tab's close button does.
    const typed = () => window.document.querySelector('[data-unapplied]') !== null;
    let live = editsLive() || typed();
    // Nothing done lately and nothing on its way: answered at once, with no
    // timer (a window out of sight has its timers held back).
    if (!live && (Date.now() - lastActed.current < QUIT_QUIET_MS || (viewWrites.current?.pending() ?? 0) > 0 || !changes.idle() || !viewChanges.idle() || !pageCopies.idle())) {
      const landed = await Promise.all([
        viewChanges.settledWithin(QUIT_SETTLE_MS),
        changes.settledWithin(QUIT_SETTLE_MS),
        pageCopies.settledWithin(QUIT_SETTLE_MS),
        viewWrites.current?.quiet(QUIT_SETTLE_MS) ?? true,
        penSettled().then(() => true),
      ]);
      live = landed.includes(false) || editsLive() || typed();
    }
    return unsavedHere(tabsRef.current, activeTabRef.current, live);
  }, [changes, viewChanges, pageCopies, penSettled]);

  const closeDocument = useCallback(() => {
    const live = activeTabRef.current;
    if (live !== null) {
      void closeTab(live);
      return;
    }
    releaseDocument();
    changeDocument({ type: 'DOCUMENT_CLOSED' });
  }, [closeTab, releaseDocument, changeDocument]);

  // The view could not draw a file the core opened (cut short by a download,
  // damaged): its tab goes, with a message that names it and says what to do,
  // and it leaves the recent files. Before, a tab stayed open on PDFium's
  // "FPDF_LoadMemDocument failed / Error Code: 3", and the file was listed
  // under Recent as a blank card (First Five, Rami, 2026-10-31). New bytes
  // of a file already on screen (an edit) keep their tab: the work is there.
  const viewFailed = useCallback(
    (firstOpen: boolean) => {
      const name = stateRef.current.document?.name;
      if (!firstOpen || !name) {
        dispatch({ type: 'DOCUMENT_FAILED', error: 'error.open' });
        return;
      }
      forgetRecentPath(name);
      setRecent(removeStoredRecent(name));
      const live = activeTabRef.current;
      if (live !== null) closeTabNow(live);
      else {
        releaseDocument();
        changeDocument({ type: 'DOCUMENT_CLOSED' });
      }
      dispatch({ type: 'DOCUMENT_FAILED', error: 'error.damaged', name });
    },
    [closeTabNow, releaseDocument, changeDocument],
  );

  /**
   * A browser opens the hidden `<input type="file">`; the desktop webview
   * ignores that element entirely, so it goes through the native open panel.
   * A failure here used to be invisible — the click simply did nothing — so
   * it now reports itself like any other failed open.
   */
  const requestOpenFile = useCallback(() => {
    if (!isTauriHost()) {
      pickFor('open');
      return;
    }
    void (async () => {
      try {
        const picked = await pickPdfFile();
        if (!picked) return;
        await openFile(toFile(picked));
      } catch {
        dispatch({ type: 'DOCUMENT_FAILED', error: 'error.open' });
      }
    })();
  }, [openFile]);

  /**
   * A recent file, by name: on the desktop it opens again from where it was
   * last opened; in a browser, or once the file has moved, the picker asks
   * for it as before (only the name is kept there).
   */
  const openRecent = useCallback(
    (name: string) => {
      if (!isTauriHost()) {
        requestOpenFile();
        return;
      }
      void (async () => {
        // The picker used to open with no reason given. Now the reason is
        // said first: the file has moved, or it is there and cannot be read.
        try {
          const picked = await openRecentFile(name);
          if (picked) {
            clearFailure('recentMoved');
            clearFailure('recentUnread');
            await openFile(toFile(picked));
            return;
          }
          reportFailure('recentMoved');
        } catch (error) {
          reportFailure(openFailureOf(error) === 'gone' ? 'recentMoved' : 'recentUnread', error);
        }
        requestOpenFile();
      })();
    },
    [openFile, requestOpenFile],
  );

  // Tab groups (`tabs.ts`), as a browser has them.
  const groupTabs = useCallback(
    (keys: readonly number[]) => {
      const id = nextGroupId.current++;
      const next = groupTabList(tabsRef.current, groupsRef.current, keys, id);
      if (!next.groups.some((group) => group.id === id)) return null;
      commitGroups(next);
      return id;
    },
    [commitGroups],
  );
  const addTabToGroup = useCallback(
    (key: number, group: number) => commitGroups(addToGroup(tabsRef.current, groupsRef.current, key, group)),
    [commitGroups],
  );
  const removeTabFromGroup = useCallback((key: number) => commitGroups(ungroupTab(tabsRef.current, groupsRef.current, key)), [commitGroups]);
  const ungroup = useCallback((group: number) => commitGroups(ungroupAll(tabsRef.current, groupsRef.current, group)), [commitGroups]);
  const updateGroup = useCallback(
    (id: number, patch: Partial<Pick<TabGroup, 'name' | 'colour' | 'collapsed'>>) => {
      const groups = groupsRef.current.map((group) =>
        group.id === id
          ? {
              ...group,
              ...(patch.name !== undefined ? { name: patch.name.slice(0, 60) } : {}),
              ...(patch.colour !== undefined && isGroupColour(patch.colour) ? { colour: patch.colour } : {}),
              ...(patch.collapsed !== undefined ? { collapsed: patch.collapsed } : {}),
            }
          : group,
      );
      commitGroups({ tabs: tabsRef.current, groups });
    },
    [commitGroups],
  );
  const moveTab = useCallback(
    (key: number, index: number, group: number | null) => {
      const next = moveTabIn(tabsRef.current, key, index, group);
      commitGroups({ tabs: next, groups: pruneGroups(next, groupsRef.current) });
    },
    [commitGroups],
  );
  const closeGroup = useCallback(
    async (id: number) => {
      // The ones in the background first, the one on screen last: each close
      // of the live tab would otherwise bring the next of them on screen.
      const keys = tabsRef.current.filter((tab) => tab.group === id).map((tab) => tab.key);
      const ordered = [...keys.filter((key) => key !== activeTabRef.current), ...keys.filter((key) => key === activeTabRef.current)];
      for (const key of ordered) {
        await closeTab(key);
        // Cancelled at the unsaved-work question: the rest stay open.
        if (tabsRef.current.some((tab) => tab.key === key)) return;
      }
    },
    [closeTab],
  );

  /**
   * The tabs of the last run, back as they were (`session.rs`): order,
   * groups, the page each was on. Only the one in front is read now (unless
   * a file opened from outside takes the front); the others when they are
   * first shown. Desktop main window only, and only with Settings › General
   * › "When ZOOD opens: Last documents". Answers with the key of the tab that
   * was in front, for the caller that asked for it not to be shown yet.
   */
  const restoreSession = useCallback(
    async (openFront: boolean): Promise<number | null> => {
      if (getSettings().startWith !== 'reopen' || !isTauriHost() || (currentWindowLabel() ?? 'main') !== 'main') return null;
      if (tabsRef.current.length > 0) return null;
      const kept = await loadSession();
      if (!kept || kept.tabs.length === 0 || tabsRef.current.length > 0) return null;
      const ids = new Map<number, number>();
      const restoredGroups: TabGroup[] = [];
      for (const group of kept.groups) {
        if (!isGroupColour(group.colour) || ids.has(group.id)) continue;
        const id = nextGroupId.current++;
        ids.set(group.id, id);
        restoredGroups.push({ id, name: String(group.name ?? '').slice(0, 60), colour: group.colour, collapsed: group.collapsed === true });
      }
      const restored: DocTab<SaveTarget>[] = [];
      for (const tab of kept.tabs.slice(0, MAX_TABS_OUTSIDE)) {
        if (typeof tab.path !== 'string' || !tab.path || restored.some((one) => one.path === tab.path)) continue;
        const group = typeof tab.group === 'number' ? ids.get(tab.group) : undefined;
        restored.push({
          key: nextTabKey.current++,
          name: tab.path.split(/[\\/]/).pop() || tab.path,
          path: tab.path,
          size: 0,
          parked: null,
          page: Number.isInteger(tab.page) && tab.page > 0 ? tab.page : 1,
          edited: false,
          save: null,
          lazy: true,
          ...(group !== undefined ? { group } : {}),
        });
      }
      if (restored.length === 0 || tabsRef.current.length > 0) return null;
      groupsRef.current = restoredGroups;
      setGroups(restoredGroups);
      commitTabs(restored, null);
      const at = typeof kept.active === 'number' ? kept.active : 0;
      const front = restored[Math.min(Math.max(at, 0), restored.length - 1)];
      if (!front) return null;
      if (openFront) await showTab(front.key);
      return front.key;
    },
    [commitTabs, showTab],
  );

  // The main window's tabs, kept for the next start, a moment after each
  // change (and the page the one in front is on: the page it is still on its
  // way to, while it is). Never before the last session was read back: the
  // empty start would write over it. Sent only when something changed, and
  // once more, at once, when the window goes away (closed, or the app quit).
  const currentPage = state.currentPage;
  const sessionSent = useRef('');
  const writeSession = useCallback(() => {
    if (!sessionReady.current || !isTauriHost() || (currentWindowLabel() ?? 'main') !== 'main') return;
    const live = activeTabRef.current;
    const kept = tabsRef.current.filter((tab) => tab.path);
    const active = kept.findIndex((tab) => tab.key === live);
    const session = {
      tabs: kept.map((tab) => ({ path: tab.path!, page: tab.key === live ? (wantedPage() ?? stateRef.current.currentPage) : tab.page, group: tab.group ?? null })),
      groups: groupsRef.current.map(({ id, name, colour, collapsed }) => ({ id, name, colour, collapsed })),
      active: active < 0 ? null : active,
    };
    const text = JSON.stringify(session);
    if (text === sessionSent.current) return;
    sessionSent.current = text;
    void saveSession(session).then((kept) => {
      // Not kept: the same tabs are sent again at the next change or look.
      if (!kept && sessionSent.current === text) sessionSent.current = '';
    });
  }, []);
  useEffect(() => {
    const timer = setTimeout(writeSession, 150);
    return () => clearTimeout(timer);
  }, [tabs, activeTab, groups, currentPage, writeSession]);
  useEffect(() => {
    window.addEventListener('pagehide', writeSession);
    window.addEventListener('beforeunload', writeSession);
    return () => {
      window.removeEventListener('pagehide', writeSession);
      window.removeEventListener('beforeunload', writeSession);
    };
  }, [writeSession]);

  // Files named on the command line, opened once. The host hands each over
  // only the first time it is asked, so a reload does not reopen it. A PDF
  // double-clicked while the app runs comes the same way, announced by the
  // host: the open window takes it rather than a second one starting. At
  // start, the last run's tabs come back first, and the files opened from
  // outside go in front of them.
  //
  // One after another, never two at once: `openFile` lets the newest open
  // win, so of two PDFs that arrived together (three selected in Explorer,
  // then Enter) the first was dropped half-read without a word; and a file
  // that cannot be read says so, by name (the owner, 2026-12-21: a
  // double-clicked PDF did not open, and nothing said why).
  const startedOnce = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const openFileRef = useRef(openFile);
  useEffect(() => {
    openFileRef.current = openFile;
  }, [openFile]);
  const outsideWork = useRef<Promise<void>>(Promise.resolve());
  const openFromOutside = useCallback(async (requests: readonly OpenRequest[]) => {
    let failed = false;
    for (const request of requests) {
      if (!mounted.current) return;
      let picked: PickedFile;
      try {
        picked = await readOpenRequest(request);
      } catch (err) {
        failed = true;
        uiLog(`outside: ${request.name} could not be read: ${openFailureOf(err)}`);
        dispatch({ type: 'DOCUMENT_FAILED', error: OUTSIDE_FAILURES[openFailureOf(err)], name: request.name });
        continue;
      }
      if (!mounted.current) return;
      // A file that is not a PDF, is damaged or needs its password says so itself.
      const shown = await openFileRef.current(toFile(picked), undefined, { outside: true, tool: request.tool, ...(failed ? { keepError: true } : {}) });
      if (!shown && !keptBehind.current) failed = true;
      if (!shown || !mounted.current) continue;
      // In a window of its own ("Open documents in: New windows"): the tool
      // went with it. Applied here it reached the document this window
      // shows, and a quick "Print" printed the wrong file.
      if (sentToWindow.current) {
        uiLog(`outside: ${request.name} opened in a window of its own`);
        continue;
      }
      uiLog(`outside: ${request.name} opened in front`);
      // A quick "Sign" opens the file at Fill & sign; "Ask ZOOD" from the drop zone, at the AI.
      if (request.tool === 'fillSign' || request.tool === 'ai') dispatch({ type: 'SET_ACTIVE_TOOL', tool: request.tool });
      // The drop zone's Print tile: the PDF it made, straight to the print dialog.
      if (request.tool === 'print') void printFileRef.current();
    }
  }, []);
  const lostSaid = useRef(false);
  useEffect(() => {
    const queue = (work: () => Promise<void>) => {
      outsideWork.current = outsideWork.current.then(work).catch(() => {});
    };
    // The host could not be asked which files wait: a PDF double-clicked in
    // Finder or Explorer then opened nothing and nothing said so (sweep of
    // 21 December, section 4 row 5). Said once, not at every focus of the
    // window, which asks again each time.
    const waiting = () =>
      takeOpenRequests().catch((): OpenRequest[] => {
        if (!lostSaid.current && mounted.current) {
          lostSaid.current = true;
          dispatch({ type: 'DOCUMENT_FAILED', error: 'error.outsideLost' });
        }
        return [];
      });
    const take = () =>
      queue(async () => {
        if (!mounted.current) return;
        await openFromOutside(await waiting());
      });
    if (startedOnce.current) take();
    else {
      startedOnce.current = true;
      queue(async () => {
        const requests = await waiting();
        let front: number | null = null;
        try {
          front = await restoreSession(requests.length === 0);
        } catch {
          // A session that cannot be read back is no session: the app starts as it always did.
        } finally {
          sessionReady.current = true;
        }
        await openFromOutside(requests);
        // None of them could be shown (and none waits for its password): the
        // tab that was in front last time shows, as if none had been asked
        // for, under the words that say which file failed and why. The window
        // otherwise opened on a row of tabs with nothing in any of them.
        if (requests.length > 0 && front !== null && mounted.current && !documentRef.current && activeTabRef.current === null && !lockedFile.current) {
          await showTab(front);
        }
      });
    }
    return onOpenFileRequest(take);
  }, [openFromOutside, restoreSession, showTab]);

  const attachEmbed = useCallback((registry: PluginRegistry) => {
    viewWrites.current?.uninstall();
    smallPages.current?.stop();
    const small = keepSmallPages(registry);
    smallPages.current = small;
    viewWrites.current = watchViewWrites(registry, small.changed);
    embedRef.current = registry;
    setEmbed(registry);
  }, []);

  // The open form's checks of what is typed into it (`forms/formChecks.ts`).
  const formChecks = useRef<FormChecks | null>(null);
  const attachFormChecks = useCallback((checks: FormChecks | null) => {
    formChecks.current = checks;
  }, []);

  /**
   * EmbedPDF has loaded the bytes it was given: from here its own copy is
   * the one to read. Until then the bytes themselves are (`docTruth.ts`).
   */
  const embedLoaded = useCallback((bytes: ArrayBuffer, id: string) => truth.viewLoaded(bytes, id), [truth]);

  /** EmbedPDF opened a file: a switch back to it is complete. */
  const embedOpened = useCallback(() => {
    const page = returnToPage.current;
    // A copy of the same file, reopened: back to where the person was.
    if (page !== null && page > 1 && embedRef.current) {
      const registry = embedRef.current;
      setTimeout(() => scrollToPage(registry, page), 0);
    }
    if (stateRef.current.switching !== 'out') return;
    switchInFlight.current = false;
    dispatch({ type: 'SWITCH_DONE' });
  }, []);

  /**
   * New bytes of the open file are laid out, at the zoom they were at: to the
   * page again, unless the person has moved on. Gone to as the file opened
   * (above), it was often lost: the file had no pages yet to go to.
   */
  const embedSettled = useCallback((moved: boolean) => {
    const page = returnToPage.current;
    returnToPage.current = null;
    const registry = embedRef.current;
    if (page !== null && page > 1 && registry && !moved) scrollToPage(registry, page, 'instant');
  }, []);

  const runEmbedCommand = useCallback((command: string) => {
    if (embedRef.current) runCommand(embedRef.current, command);
  }, []);

  const warraqOwns = warraqOwnsDocument(state);
  const embedShowing = state.view === 'viewer' && documentBytes !== null && !warraqOwns;
  useEffect(() => {
    embedShowingRef.current = embedShowing;
  }, [embedShowing]);

  // The toolbar's page and Go to page follow the page EmbedPDF shows, and the
  // Edit menu what its history can undo.
  useEffect(() => {
    if (!embed) return;
    return watch(embed, {
      onPage: (page) => {
        // The page of the file just left: it was told to the one coming, whose
        // tab then kept it as its own (row G23, second judge, 2027-01-01).
        const behind = truth.viewBehind<ArrayBuffer>();
        if (behind !== null && behind === comingRef.current) return;
        if (!warraqOwnsDocument(stateRef.current)) dispatch({ type: 'SET_CURRENT_PAGE', page });
      },
      onHistory: setEmbedHistory,
      onChange: () => {
        truth.viewChanged();
        truth.changed();
        // Something drawn or filled in: what had been undone before it can no
        // longer be redone, or the redo would put back a file without it.
        const { stack } = stateRef.current.edit;
        const ended = endRedo(stack);
        if (ended !== stack) setHistory(ended);
        noteEmbedEdits({ ...embedEditsRef.current, made: embedEditsRef.current.made + 1 });
      },
      onDocument: () => {
        // The view counts its changes from nothing for each file it opens,
        // and it opens the file on screen again whenever it is handed new
        // bytes of it (a layer shown, an edit handed back). Changes it had
        // not saved are in those bytes and still not saved: the tab keeps
        // the mark. A stroke drawn, then a layer shown, lost "Edited".
        // (Another file coming on screen starts from nothing in `openFile`.)
        const edits = embedEditsRef.current;
        const live = activeTabRef.current;
        if (edits.made !== edits.saved && tabsRef.current.some((tab) => tab.key === live && !tab.edited)) {
          commitTabs(
            tabsRef.current.map((tab) => (tab.key === live ? { ...tab, edited: true } : tab)),
            live,
          );
        }
        noteEmbedEdits({ made: 0, saved: 0 });
      },
    });
  }, [embed, noteEmbedEdits, truth, commitTabs, setHistory]);

  useEffect(() => {
    if (embed) setKeyboard(embed, !warraqOwns, disabledCategories(isTauriHost()));
  }, [embed, warraqOwns]);

  // Marks not yet applied, for Export to warn about while they are there.
  useEffect(() => (embed ? watchPendingRedactions(embed, setPendingRedactions) : undefined), [embed]);

  // Which of EmbedPDF's toggles are on — fit width, fit page, its sidebar and
  // search — for the toolbar's pressed buttons and the menus' checks.
  const [embedToggles, setEmbedToggles] = useState<ViewToggles>(NO_TOGGLES);
  useEffect(() => {
    if (!embed) return;
    return watchToggles(embed, (next) =>
      setEmbedToggles((current) => (Object.entries(next).every(([key, on]) => current[key as keyof ViewToggles] === on) ? current : next)),
    );
  }, [embed]);

  // Choosing a tool puts the view in that tool's mode — Annotate, Form, Redact —
  // so the toolbar matches the panel the person just opened.
  const activeTool = state.rightPane.activeTool;
  useEffect(() => {
    const mode = activeTool ? findTool(activeTool)?.mode : undefined;
    if (!mode || !embed) return;
    // Fill & sign shares EmbedPDF's form mode with Prepare form, which opens
    // on designing fields: the page showed no boxes to fill at all until
    // "Fill form fields" was pressed (owner's review, 2026-11-15). Filling is
    // what Fill & sign is for, so it opens there; Prepare form, the other way.
    // EmbedPDF keeps that switch per file, so it is set again for each file
    // that comes on screen while the tool stays open.
    const apply = () => {
      if (warraqOwnsDocument(stateRef.current)) return;
      try {
        runCommand(embed, mode);
        if (activeTool !== 'fillSign' && activeTool !== 'prepareForm') return;
        // The command is EmbedPDF's "edit fields" switch: on = designing.
        if (commandActive(embed, FILL_FORM_COMMAND) !== (activeTool === 'prepareForm')) runCommand(embed, FILL_FORM_COMMAND);
      } catch {
        // No file on screen yet: the next one to arrive is set then.
      }
    };
    apply();
    return watchActiveDocument(embed, apply);
  }, [activeTool, embed]);

  /**
   * The document exactly as EmbedPDF holds it, or null without a view.
   *
   * EmbedPDF keeps new annotations as pending ("commitState: new") until they
   * are committed to the engine. Reading the engine directly — the first
   * version of this did — saved the file without them: a drawing on screen,
   * nothing in the file. Found by the end-to-end suite. So pending work is
   * committed first and the bytes come from EmbedPDF's own export plugin.
   */
  /**
   * The file with Arabic drawn where PDFium drew nothing (ADR-0007): PDFium
   * stores Arabic typed into a form field or a text box but writes its
   * appearance with a font that has no Arabic, so the saved file shows the
   * field empty. Warraq's core redraws those appearances, as an incremental
   * update sealed with the file's own key. A file with nothing to redraw comes
   * back as it was, and a failure never costs the save.
   */
  useEffect(() => {
    if (pendingRedactions === 0) return;
    redactedRef.current = true;
    // A redaction also stops the layer view's own bytes being rebased on.
    layerOwnRedactedRef.current = true;
    // Nor a picture of what is under the marks on the home screen.
    pictureBlocked.current = true;
    const name = stateRef.current.document?.name;
    if (name) forgetRecentThumbnail(name);
  }, [pendingRedactions]);
  // And no Undo that brings back what a redaction is to remove: the copies of
  // the file from before it go when something is marked, and again when the
  // marks are applied — a page turned in between kept the file as it was then.
  useEffect(() => {
    if (pendingRedactions === 0) return undefined;
    const tab = activeTabRef.current;
    setHistory(EMPTY_EDIT_STACK);
    // Another tab chosen is not the marks applied, and the history is by then
    // the other document's (`historyToLeave` kept none of this one's).
    return () => {
      if (activeTabRef.current === tab) setHistory(EMPTY_EDIT_STACK);
    };
  }, [pendingRedactions, setHistory]);

  /**
   * The history as it is, and on it, as one step, what was drawn or filled in
   * since the view was given the file: EmbedPDF forgets its own steps when it
   * is given another file. `step` is that entry's, or null when there is none
   * — nothing done, or a redaction among it.
   */
  const historyWithView = useCallback(() => {
    const { stack } = stateRef.current.edit;
    const registry = embedRef.current;
    const given = layerOwnRef.current ?? embedBytesRef.current;
    if (!registry || !given || redactedRef.current || truth.viewBehind() || !formHistory(registry)?.canUndo()) return { stack, step: null };
    const kept = copies.keep(new Uint8Array(given));
    const page = Math.max(0, stateRef.current.currentPage - 1);
    return { stack: applyEdit(stack, { page, ...kept, fromView: true }), step: kept.snapshot };
  }, [copies, truth]);
  useEffect(() => {
    historyToLeave.current = () => {
      // A redaction waits: the copies hold what it is to remove. Layers shown
      // by choice: a copy may have those, and which are the file's own is
      // forgotten when the tab is left (`forgetLayerView`).
      if (pendingRedactions > 0 || layerOwnRef.current) return EMPTY_EDIT_STACK;
      return warraqOwnsDocument(stateRef.current) ? stateRef.current.edit.stack : historyWithView().stack;
    };
  }, [historyWithView, pendingRedactions]);

  // The bytes looked at already and found to need no redrawing, by identity:
  // a file nobody has changed is asked for at every tab switch and tool.
  const nothingToRedraw = useRef(new WeakSet<ArrayBuffer>());
  const withArabicAppearances = useCallback(
    async (bytes: ArrayBuffer): Promise<ArrayBuffer> => {
      if (nothingToRedraw.current.has(bytes)) return bytes;
      try {
        const { arabic, more } = await loadFieldFaces();
        // The file as the view opened it: when it is signed, only what
        // changed since is redrawn — a third party's appearances redrawn
        // after the signature would show it changed on every save.
        const opened = embedBytesRef.current;
        const { result, blobs } = await client.callStatic<{ fields: number; comments: number; settled?: number }>(
          'forms.fix_appearances',
          { password: passwordRef.current ?? null, view: true },
          [lent(client, bytes), arabic, opened && opened.byteLength <= REBASE_LIMIT ? lent(client, opened) : new ArrayBuffer(0), ...more],
        );
        if (result.fields + result.comments + (result.settled ?? 0) === 0) {
          nothingToRedraw.current.add(bytes);
          return bytes;
        }
        return blobs[0] ?? bytes;
      } catch {
        return bytes;
      }
    },
    [client],
  );

  /**
   * EmbedPDF's save — PDFium writes a file whole — kept as an update of the
   * bytes it opened (`file.rebase`): what was signed stays signed, and a file
   * nothing was done to comes back as it was. Not after a redaction, nor for
   * a very large unsigned file, nor when the protection changed (the core
   * says so); then the rewrite is the file, as before. A large signed file is
   * kept as an update all the same, and if even that cannot be done the save
   * is refused (`E_SIGNED_TOO_LARGE`) rather than written over its signatures.
   */
  const keepOwnBytes = useCallback(
    async (rewritten: ArrayBuffer): Promise<ArrayBuffer> => {
      const own = embedBytesRef.current;
      if (!own) return rewritten;
      const policy = keepPolicy(own.byteLength, REBASE_LIMIT, redactedRef.current, () => mentionsSignature(own));
      if (policy === 'rewrite') return rewritten;
      try {
        const { result, blobs } = await client.callStatic<{ rebased: boolean }>(
          'file.rebase',
          { password: passwordRef.current ?? null },
          [lent(client, own), lent(client, rewritten)],
        );
        return result.rebased && blobs[0] ? blobs[0] : rewritten;
      } catch {
        if (policy === 'rebaseOrRefuse') throw new Error('E_SIGNED_TOO_LARGE: the signed file could not be kept as an update');
        return rewritten;
      }
    },
    [client],
  );

  /**
   * The view's side of the document, and the generation it is the file of.
   * With `keep`, as an update of the bytes the view was given (`keepOwnBytes`).
   * Only `readDocument` and the hand-over itself call this: everything else
   * reads through `readDocument`, which knows which holder is current.
   */
  const readView = useCallback(async (keep: boolean): Promise<ReadAt<ArrayBuffer> | null> => {
    // New bytes were just handed to the view (a change made outside it, a
    // copy with other layers shown) and it has not loaded them: asked now, it
    // would hand back the file as it was before. Nothing can have been done
    // to bytes it has not loaded, so they are the file. This used to wait
    // for the view, up to 20 s, and then asked it anyway: on a 95-page file
    // Save wrote the page that had just been deleted (2026-12-21).
    // Unless something was done there all the same: then the page showed
    // another document than the one in front. Save waits until it shows the
    // right one, or says it could not save; it never says "saved" of a file
    // without what the person just did.
    if (truth.viewStrayed()) await truth.whenViewCaughtUp(HANDOVER_LIMIT_MS);
    const behind = truth.viewBehind<ArrayBuffer>();
    // A copy: the caller may hand its bytes to the engine, which takes them over.
    if (behind) return { bytes: behind.slice(0), generation: truth.generation() };
    const registry = embedRef.current;
    if (!registry) return null;
    type Task<T> = { toPromise(): Promise<T> };
    const provides = <T,>(id: string): T | undefined => capability<T>(registry, id);
    // EmbedPDF's ink tool gathers strokes and writes them 800 ms after the last
    // one (its commitDelay), so several strokes become one drawing. Putting the
    // tool down before then discards them — a first attempt at this did exactly
    // that — so while a drawing tool is active, Save waits the strokes out.
    const id = provides<{ getActiveDocumentId(): string | null }>('document-manager')?.getActiveDocumentId();
    // Another document on the page than the one in front: its bytes are never this file's.
    if (!truth.viewShows(id ?? null)) throw new NotCurrentError();
    if (id) {
      const scope = provides<{
        forDocument(documentId: string): {
          getActiveTool(): unknown;
          commit(): Task<boolean>;
          getState?(): { hasPendingChanges?: boolean };
        };
      }>('annotation')?.forDocument(id);
      const tool = scope?.getActiveTool();
      const toolId = typeof tool === 'string' ? tool : (tool as { id?: string } | null)?.id;
      if (toolId && /ink/i.test(toolId)) await new Promise((resolve) => setTimeout(resolve, INK_SETTLE_MS));
      await scope?.commit().toPromise().catch(() => undefined);
      // EmbedPDF's commit answers "done" at once when another commit is
      // already writing (its own, a moment after a mark is placed), so a Save
      // pressed just then wrote the file without the newest change: a
      // signature just placed on a turned page was saved lying on its side
      // (2026-12-21). Save waits until nothing is left to write, within a bound.
      const pending = () => {
        try {
          return scope?.getState?.().hasPendingChanges === true;
        } catch {
          return false;
        }
      };
      const until = Date.now() + COMMIT_SETTLE_MS;
      while (pending() && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        await scope?.commit().toPromise().catch(() => undefined);
      }
      // Past the bound it used to be read anyway, without the newest change.
      // Now it is not read: the caller says the file is not ready.
      if (pending()) throw new NotCurrentError();
    }
    // What the view is still writing is part of what is on screen: a field
    // being typed into reaches the file a letter at a time, each in steps.
    if (viewWrites.current && !(await viewWrites.current.quiet(COMMIT_SETTLE_MS))) throw new NotCurrentError();
    // A value whose box was just left is checked by its form a moment later,
    // and one it refuses is taken out again: read before that, it was in the file.
    if (formChecks.current) {
      if (!(await formChecks.current.settled(COMMIT_SETTLE_MS))) throw new NotCurrentError();
      if (viewWrites.current && !(await viewWrites.current.quiet(COMMIT_SETTLE_MS))) throw new NotCurrentError();
    }
    // Noted before the view is asked, never after: a change made while it
    // writes is then newer than this read, and is not called saved.
    const generation = truth.generation();
    // Nothing was asked of the view's engine that could have changed the file
    // since it loaded these bytes: they are the file, as they are. Written
    // out whole by PDFium, compared with themselves and put back, they came
    // to the same bytes, at 3 s and five copies for a 79 MB scan, each time a
    // tab was left or a tool opened (2026-12-31).
    const had = truth.viewHas<ArrayBuffer>();
    if (had && id && had === embedBytesRef.current && viewWrites.current?.touched(id) === false) {
      const drawn = await withArabicAppearances(had);
      // A copy: the caller may hand its bytes to the engine, which takes them over.
      if (drawn === had) return { bytes: had.slice(0), generation };
      return { bytes: keep ? await keepOwnBytes(drawn) : drawn, generation };
    }
    const exporter = provides<{ saveAsCopy: () => Task<ArrayBuffer> }>('export');
    let written: ArrayBuffer;
    if (exporter) written = await exporter.saveAsCopy().toPromise();
    else {
      const active = provides<{ getActiveDocument(): unknown }>('document-manager')?.getActiveDocument();
      if (!active) return null;
      const engine = registry.getEngine() as unknown as { saveAsCopy(document: unknown): Task<ArrayBuffer> };
      written = await engine.saveAsCopy(active).toPromise();
    }
    const drawn = await withArabicAppearances(written);
    return { bytes: keep ? await keepOwnBytes(drawn) : drawn, generation };
  }, [truth, withArabicAppearances, keepOwnBytes]);


  // EmbedPDF's search and copy read the file through Warraq's engine, which
  // reads Arabic in logical order where PDFium does not (embed/embedText.ts).
  useEffect(() => {
    if (!embed) return;
    return installViewText(embed, {
      own: () => (warraqOwnsDocument(stateRef.current) || stateRef.current.switching ? null : documentRef.current),
      fromView: async () => (await readView(false))?.bytes ?? null,
      open: (bytes) => client.open(bytes, passwordRef.current),
    });
  }, [embed, readView, client]);

  /**
   * The handover between the two engines. Opening Edit text or Organize pages,
   * Warraq's engine takes the file exactly as EmbedPDF holds it, so nothing
   * done there is lost; closing them, EmbedPDF reopens Warraq's changes. Bytes
   * are the only contract between them, which is what keeps two engines honest
   * about one document.
   */
  useEffect(() => {
    if (wasWarraqs.current === warraqOwns) {
      // The reducer marks a switch the moment ownership changes; one that
      // changed back before this ran has nothing to carry out.
      if (!switchInFlight.current && stateRef.current.switching !== null) dispatch({ type: 'SWITCH_DONE' });
      return;
    }
    wasWarraqs.current = warraqOwns;
    switchInFlight.current = true;
    // The page that is open, on the other side as well: Edit text chosen on
    // page 41 opened page 1, and after a change there or in Organize pages
    // the file was shown from page 1 again (2027-01-01). Read now: the view
    // coming on screen with the old bytes may say page 1 while it is laid out.
    const leftAt = stateRef.current.currentPage;
    const done = () => {
      switchInFlight.current = false;
      dispatch({ type: 'SWITCH_DONE' });
    };
    // The switch takes a moment — EmbedPDF finishes a stroke and writes the
    // file, Warraq parses it — and until it is done neither engine's old copy
    // may pass for the current one: an edit made there was silently lost.
    dispatch({ type: 'SWITCH_ENGINE', direction: warraqOwns ? 'in' : 'out' });
    // One hand-over at a time, in the order they were asked for, and open
    // (readers wait) until the other holder has the file (`handOverInTurn`).
    // Edit opened the moment Organize's Done was pressed took the file from
    // the view before the engine had handed it the new pages: the deleted
    // page was back, in the editor and in the saved file.
    //
    // `current()`: the document this was asked for is still the one open.
    // Its tab closed while this waited, what comes back is another
    // document's: it is dropped, or the tab that took its place would get
    // this one's pages, in the editor or in the view.
    const carryOut = async (current: () => boolean) => {
      // A change still on its way in the engine is part of the file that is
      // handed over. Text typed in Edit and the tools button clicked with
      // the box still open (a click outside commits): Edit closed while the
      // words were still being written, this found nothing changed and gave
      // the view nothing. The page showed the old words, Save wrote them and
      // took "Edited" off. A page deleted and Done pressed in the same
      // breath went the same way (2026-12-21).
      await changes.settled();
      if (!current()) return;
      if (warraqOwns) {
        // Kept as an update of the file's own bytes, so Warraq's edits are
        // appended after them too.
        const read = await readView(true);
        if (!current()) return;
        const name = stateRef.current.document?.name;
        if (!read || !name) {
          done();
          return;
        }
        const { bytes, generation: handed } = read;
        // EmbedPDF's copy keeps the file's protection, so it needs the password
        // too; without it this open failed and the editor showed a stale copy.
        const opened = await client.open(bytes, passwordRef.current);
        if (!current()) {
          void opened.free();
          return;
        }
        void documentRef.current?.free();
        documentRef.current = opened;
        setDocument(opened);
        // DOCUMENT_OPENED starts the count of edits again, as for a file just
        // opened. Work not saved yet stays not saved: the tab keeps the mark
        // (pages deleted in Organize, then Edit opened: "Edited" went, and
        // the tab closed without asking).
        if (hasUnsavedEdits(stateRef.current)) {
          const live = activeTabRef.current;
          commitTabs(
            tabsRef.current.map((tab) => (tab.key === live ? { ...tab, edited: true } : tab)),
            live,
          );
        }
        const history = historyWithView();
        viewEntry.current = history.step;
        changeDocument({
          type: 'DOCUMENT_OPENED',
          stack: history.stack,
          page: leftAt,
          document: {
            id: opened.id,
            name,
            pageCount: opened.pageCount,
            pageSizes: opened.pageSizes,
            metadata: opened.info,
          },
        }, handed);
        // DOCUMENT_OPENED starts the count of edits again.
        syncedRevision.current = 0;
        done();
        return;
      }
      const doc = documentRef.current;
      const asStep = viewEntry.current;
      viewEntry.current = null;
      if (!doc || stateRef.current.edit.revision === syncedRevision.current) {
        // Nothing was changed: the view still has its own steps, one for each
        // mark, and they are not on the history a second time.
        if (asStep !== null) setHistory(withoutLast(stateRef.current.edit.stack, asStep));
        done();
        return;
      }
      const revision = stateRef.current.edit.revision;
      const saved = await doc.save();
      if (!current()) return;
      syncedRevision.current = revision;
      const handBack = saved.buffer.slice(saved.byteOffset, saved.byteOffset + saved.byteLength);
      // At once, not when the effect runs: from here these bytes are the
      // view's side of the file, until it has loaded them (`readView`).
      // Done when EmbedPDF has opened these bytes: `embedOpened`.
      returnToPage.current = Math.min(leftAt, documentRef.current?.pageCount ?? leftAt);
      giveView(handBack);
    };
    void truth.handOverInTurn(carryOut).catch(() => {
      switchInFlight.current = false;
      dispatch({ type: 'DOCUMENT_FAILED', error: 'error.open' });
    });
  }, [warraqOwns, readView, client, truth, changes, changeDocument, commitTabs, historyWithView, setHistory, giveView]);

  const clearRecent = useCallback(() => {
    clearStoredRecent();
    forgetZooms();
    forgetRecentPath();
    setRecent([]);
  }, []);

  const removeRecent = useCallback((name: string) => {
    forgetRecentPath(name);
    forgetZooms(name);
    setRecent(removeStoredRecent(name));
  }, []);

  /**
   * One paragraph replaced: the core is asked "this paragraph now reads like
   * this", and to move it or run its lines wider in the same call when that
   * was asked with it. Only a commit calls it; undo and redo put back copies of
   * the file (`stepInEngine`), because replaying a replace after the text has
   * wrapped hit the wrong paragraph (sweep 2026-12-21, D6). A failure leaves
   * the stack untouched so the UI never claims an edit the document does not
   * have.
   */
  const replaceParagraph = useCallback(
    async (
      doc: RemoteDocument,
      { page, paragraphIndex, before, after }: EditEntry,
      { by, width, asTyped }: WithWords,
    ): Promise<{ para: number; fontSubstituted: boolean; fontUsed?: FontUsed; shrunk: boolean; over: boolean } | null> => {
      dispatch({ type: 'EDIT_BUSY', busy: true });
      // A copy of the font each time: the bytes go to the worker, and the app keeps its own.
      const replace = async (font: Uint8Array | null) =>
        (
          await doc.call<TextReplaced>(
            'text.replace',
            { page, para: paragraphIndex, text: after, by, width, asTyped },
            font ? [font.slice().buffer as ArrayBuffer] : [],
          )
        ).result;
      try {
        // The same words, only somewhere else: the letters are not drawn again at all.
        if (after === before && by && width === undefined) {
          const { result } = await doc.call<TextPlaced>('text.move', { page, para: paragraphIndex, by });
          return { para: result.para, fontSubstituted: false, shrunk: false, over: false };
        }
        const choice = stateRef.current.edit.font;
        const paragraph = (await doc.paragraphs(page))[paragraphIndex];
        const face = faceOf(paragraph);
        // Its own font first — none handed over asks the core for it — unless
        // the person chose a face for the new words. New lines for the same
        // words are no reason to change what they are written in.
        if (choice === 'auto' || after === before) {
          try {
            const result = await replace(null);
            const fontUsed: FontUsed = { source: 'own', name: face?.family ?? '', wanted: face?.family ?? null };
            return { para: result.para, fontSubstituted: result.fontSubstituted, fontUsed, shrunk: result.shrunk === true, over: result.overflowed === true };
          } catch (err) {
            // Only "its own font cannot draw this" falls through; nothing was changed.
            if (!(err instanceof Error) || !err.message.includes('E_OWN_FONT')) throw err;
          }
        }
        if (choice !== 'auto') {
          const drawn = faceFor(choice, after);
          const result = await replace(await loadEditFont(drawn));
          const said = fontUsedFor(choice, drawn, after);
          const fontUsed: FontUsed = said.source === 'instead' ? said : { ...said, source: 'chosen', wanted: null };
          return { para: result.para, fontSubstituted: result.fontSubstituted, fontUsed, shrunk: result.shrunk === true, over: result.overflowed === true };
        }
        // Automatic (`edit/fontMatch.ts`): one found for it.
        const { used, bytes } = await resolveFont(face, after, paragraph?.direction ?? 'ltr', hostFontProviders(client));
        const result = await replace(bytes);
        // Words added here, corrected in the very face they were added in: nothing was substituted.
        const same = paragraph?.added === true && used.source === 'bundled' && used.name.toLowerCase() === used.wanted?.toLowerCase();
        return { para: result.para, fontSubstituted: result.fontSubstituted && (!same || used.missing === true), fontUsed: used, shrunk: result.shrunk === true, over: result.overflowed === true };
      } catch (error) {
        if (!stillOpen(doc)) return null;
        dispatch({ type: 'EDIT_BUSY', busy: false });
        dispatch({ type: 'DOCUMENT_FAILED', error: textFailure(error) });
        return null;
      }
    },
    [client, stillOpen],
  );

  // Edit PDF's own state (pictures or links, what is picked) belongs to Edit
  // mode: closed — by the toolbar's Edit text, the menu, another tool — it
  // goes back to text with nothing picked, so no picture control is left
  // acting on a document the view no longer shows, and Edit text opens text.
  useEffect(() => {
    if (!state.edit.active) resetEditPdf();
  }, [state.edit.active]);

  const rememberFileChange = useCallback(
    (page: number, before: Uint8Array, chosen?: ChosenAround) =>
      changeDocument({ type: 'EDIT_FILE_CHANGED', page, ...copies.keep(before), chosen }),
    [copies, changeDocument],
  );
  /** The history with one more change of the whole file on it: `before` is the file without it. */
  const historyWith = useCallback(
    (before: Uint8Array, stack = stateRef.current.edit.stack) =>
      applyEdit(stack, { page: Math.max(0, stateRef.current.currentPage - 1), ...copies.keep(before) }),
    [copies],
  );

  // A copy the history no longer names — undone and branched away from, past
  // the bound, or of another document — is let go. By the history as it is
  // now, not as it was drawn: a change made since has its copy already.
  useEffect(() => {
    copies.retain(new Set([...snapshotsIn(stateRef.current.edit.stack), ...tabHistories.snapshots()]));
  }, [copies, tabHistories, state.edit.stack, tabs]);

  /**
   * New text where the person pointed: a block of its own, chosen once it is
   * there, so that moving it and taking it away are beside it. The file as it
   * was is kept, as for a picture or a link, and Undo puts it back.
   */
  const addTextNow = useCallback(
    async (doc: RemoteDocument, page: number, words: NewText, added: NewTextPlace | null): Promise<boolean> => {
      dispatch({ type: 'EDIT_BUSY', busy: true });
      try {
        const choice = stateRef.current.edit.font;
        const drawn = fontForNewText(choice, words.text);
        const font = await loadEditFont(drawn);
        const fontUsed = fontUsedFor(choice, drawn, words.text);
        const before = await doc.save();
        const { para } = (await doc.call<TextPlaced>('text.add', { page, ...words }, [font.slice().buffer as ArrayBuffer])).result;
        if (!stillOpen(doc)) return false;
        changeDocument({
          type: 'EDIT_FILE_CHANGED',
          page,
          ...copies.keep(before),
          chosen: { before: null, after: { page, paragraphIndex: para } },
          added,
          // Said only when it is not the face that was asked for, or has not every letter.
          fontUsed: fontUsed.source === 'instead' || fontUsed.missing ? fontUsed : undefined,
        });
        return true;
      } catch (error) {
        if (!stillOpen(doc)) return false;
        dispatch({ type: 'EDIT_BUSY', busy: false });
        dispatch({ type: 'DOCUMENT_FAILED', error: textFailure(error) });
        return false;
      }
    },
    [changeDocument, copies, stillOpen],
  );
  const addText = useCallback(
    async (page: number, words: NewText) => {
      if (words.text.trim().length === 0) {
        dispatch({ type: 'EDIT_CANCEL' });
        return true;
      }
      // The box it was typed in, by now: another can be open before the core has drawn this one.
      const added = stateRef.current.edit.adding;
      return (await changeInTurn((doc) => addTextNow(doc, page, words, added))) === true;
    },
    [changeInTurn, addTextNow],
  );

  /**
   * One paragraph rewritten. The file as it was is kept first, as for a
   * picture or a line of new text: Undo puts those bytes back, and Redo the
   * bytes Undo left. Replaying the text by the paragraph's number drew the
   * last line twice once the new text wrapped (`edit/editStack.ts`).
   */
  const commitParagraph = useCallback(
    async (entry: EditEntry, also: WithWords = {}) => {
      const moved = also.by !== undefined && (also.by[0] !== 0 || also.by[1] !== 0);
      if (entry.after === entry.before && !moved && also.width === undefined) {
        dispatch({ type: 'EDIT_CANCEL' });
        if (also.leave) dispatch({ type: 'EDIT_CHOOSE', block: null });
        return true;
      }
      const applied = await changeInTurn(async (doc) => {
        // The file as it was, for Undo: see `stepInEngine`.
        let before: Uint8Array;
        try {
          before = await doc.save();
        } catch {
          if (stillOpen(doc)) dispatch({ type: 'DOCUMENT_FAILED', error: 'edit.failed' });
          return false;
        }
        if (!stillOpen(doc)) return false;
        const done = await replaceParagraph(doc, entry, { ...also, by: moved ? also.by : undefined });
        if (done === null || !stillOpen(doc)) return false;
        const { para, ...applied } = done;
        const block = (paragraphIndex: number) => ({ page: entry.page, paragraphIndex });
        changeDocument({
          type: 'EDIT_APPLIED',
          entry,
          ...copies.keep(before),
          chosen: { before: block(entry.paragraphIndex), after: also.leave ? null : block(para) },
          ...applied,
        });
        return true;
      });
      return applied === true;
    },
    [changeInTurn, replaceParagraph, changeDocument, stillOpen, copies],
  );

  /**
   * Undo or redo while Warraq's engine holds the file: it goes back to the
   * copy's bytes, and the file as it is takes the copy's place, for the step
   * back.
   */
  const stepInEngine = useCallback(
    async (direction: 'undo' | 'redo') => {
      const taken = (direction === 'undo' ? undoStack : redoStack)(stateRef.current.edit.stack);
      const doc = documentRef.current;
      const target = taken && copies.get(taken.change.snapshot);
      if (!doc || !taken || !target) return;
      const { change, stack } = taken;
      dispatch({ type: 'EDIT_BUSY', busy: true });
      dispatch({ type: 'ORGANIZE_BUSY', busy: true });
      try {
        const current = await doc.save();
        const opened = await client.open(target, passwordRef.current);
        // The bytes are this document's: put in the one that took its place,
        // they would be that tab's pages from then on.
        if (!stillOpen(doc)) {
          void opened.free();
          return;
        }
        copies.swap(change.snapshot, current);
        void doc.free();
        documentRef.current = opened;
        setDocument(opened);
        changeDocument({
          type: 'EDIT_STEPPED',
          stack,
          page: change.page,
          fontSubstituted: false,
          // A text is chosen where its tools are: not by a step taken in Organize.
          chosen: stateRef.current.edit.active ? change.chosen : null,
          shape: { pageCount: opened.pageCount, pageSizes: opened.pageSizes },
        });
        if (change.fromView && direction === 'undo') dispatch({ type: 'TOAST', key: 'undo.together' });
      } catch {
        if (!stillOpen(doc)) return;
        dispatch({ type: 'EDIT_BUSY', busy: false });
        dispatch({ type: 'ORGANIZE_BUSY', busy: false });
        dispatch({ type: 'DOCUMENT_FAILED', error: stateRef.current.edit.active ? 'edit.failed' : 'organize.failed' });
      }
    },
    [client, copies, stillOpen, changeDocument],
  );

  /** EmbedPDF's own undo or redo, for what was done in the view since it was given the file: false when it has none. */
  const stepOfView = useCallback(
    (direction: 'undo' | 'redo'): boolean => {
      // Given a file it has not loaded, its steps are the file's before.
      const history = embedRef.current && !truth.viewBehind() ? formHistory(embedRef.current) : null;
      if (!history || !(direction === 'undo' ? history.canUndo() : history.canRedo())) return false;
      history[direction]();
      return true;
    },
    [truth],
  );

  /**
   * Undo or redo while the page view holds the file. What was drawn or filled
   * in there came after everything on the history, so it goes first, a step
   * at a time, by EmbedPDF's own; then the file itself steps back, as a tool
   * changes it (`changePagesInView`): from the file as it is on screen, and
   * only while the document is still as it was read.
   */
  const stepInView = useCallback(
    async (direction: 'undo' | 'redo') => {
      const next = direction === 'undo' ? undoStack : redoStack;
      // A stroke just lifted is not a step yet. It is the last thing done all the same.
      await penSettled();
      // Nor is an answer, or a link between fields, that is still being written:
      // on a busy computer Undo took back the one before it (2026-12-31).
      await viewWrites.current?.quiet(COMMIT_SETTLE_MS);
      if (stepOfView(direction)) return;
      const doc = documentRef.current;
      if (!doc || !next(stateRef.current.edit.stack)) return;
      dispatch({ type: 'ORGANIZE_BUSY', busy: true });
      try {
        const own = await liveBytes.current(true);
        const generation = own ? readAt.current.get(own) : undefined;
        if (!own || generation === undefined) throw new NotCurrentError();
        // Reading it wrote what the view still had to write: that is a step of its own.
        const taken = stepOfView(direction) ? null : next(stateRef.current.edit.stack);
        const target = taken && copies.get(taken.change.snapshot);
        if (!taken || !target) {
          if (stillOpen(doc)) dispatch({ type: 'ORGANIZE_BUSY', busy: false });
          return;
        }
        if (!writtenIsCurrent(truth, generation) || !truth.settled()) throw new NotCurrentError();
        const { change, stack } = taken;
        await underWay(replaceLive.current(target.buffer, { step: { stack, snapshot: change.snapshot, current: own } }));
        if (change.fromView && direction === 'undo') dispatch({ type: 'TOAST', key: 'undo.together' });
      } catch (error) {
        // Its tab closed or left meanwhile: nothing is said over the document that took its place.
        if (!stillOpen(doc)) return;
        dispatch({ type: 'ORGANIZE_BUSY', busy: false });
        dispatch({ type: 'DOCUMENT_FAILED', error: isNotCurrent(error) ? 'file.notReady' : 'edit.failed' });
      }
    },
    [copies, penSettled, stepOfView, stillOpen, truth, underWay],
  );

  /**
   * Undo and Redo, for every tool. Each press is a step: one asked for while
   * a change or an earlier step is still on its way is made after it. (A
   * press used to be dropped then.) And it is part of the file from the
   * moment it is pressed, so Save straight after it writes the file with it.
   *
   * While the engine has the file it takes its turn among the changes made in
   * Edit (`changeInTurn`), so that what is asked for after it is made after
   * it: a text moved, Undo and another move in one breath are made in that
   * order. Anywhere else, and while the file is on its way from one holder to
   * the other, it is made by whichever has the file once that is over.
   */
  const stepHistory = useCallback(
    (direction: 'undo' | 'redo'): Promise<void> => {
      const tab = activeTabRef.current;
      const sequence = openSequence.current;
      // Pages put in this file from a protected one come out again: what was said of them is not true any more.
      const { openCopy, document: shown } = stateRef.current;
      if (direction === 'undo' && openCopy?.made === 'inserted' && openCopy.into === shown?.name) dispatch({ type: 'OPEN_COPY_READ' });
      // Pressed over another document than the one on screen by now, it is dropped.
      const here = () => tab === activeTabRef.current && sequence === openSequence.current && documentRef.current !== null;
      const asked = changes.settled();
      const inEngine = () =>
        changes.inTurn(async () => {
          // A page change in Organize takes no turn: one on its way is waited for.
          await asked;
          if (here()) await stepInEngine(direction);
        });
      if (warraqOwnsDocument(stateRef.current) && truth.settled()) return inEngine();
      const earlier = Promise.all([asked, viewChanges.settled()]);
      return viewChanges.track(
        (async () => {
          await earlier;
          await truth.whenSettled(HANDOVER_LIMIT_MS).catch(onlyLogged('waiting for the file before Undo'));
          if (!here() || !truth.settled()) return;
          await (warraqOwnsDocument(stateRef.current) ? inEngine() : stepInView(direction));
        })(),
      );
    },
    [changes, viewChanges, truth, stepInEngine, stepInView],
  );
  const undoEdit = useCallback(() => stepHistory('undo'), [stepHistory]);
  const redoEdit = useCallback(() => stepHistory('redo'), [stepHistory]);
  const pageRevision = useCallback((page: number) => stateRef.current.edit.pageRevisions[page] ?? 0, []);

  /**
   * One page change (`pages.rotate`, `reorder`, `delete`, `insert_blank`) on
   * the document Warraq's engine holds, then its new shape. The file as it was
   * is kept first, so the change can be undone byte for byte.
   */
  const organizePagesNow = useCallback(
    async (
      op: OrganizeOp,
      args: object,
      selectAfter: (pageCount: number) => number[],
      blobs: ArrayBuffer[] = [],
      /**
       * Whether the change did what was asked, from the pages there are now
       * and the pages there were; when not, the file goes back as it was.
       */
      accept?: (pageCount: number, had: number) => boolean,
    ) => {
      const doc = documentRef.current;
      if (!doc || stateRef.current.organize.busy) return false;
      // The pages there are now. Not `doc.pageCount`: that is the count the
      // file was opened with, and after a page was deleted, pages inserted
      // from another file were counted against it and refused as "could not
      // be read as a PDF" (2026-12-21).
      const had = stateRef.current.document?.pageCount ?? doc.pageCount;
      dispatch({ type: 'ORGANIZE_BUSY', busy: true });
      try {
        const before = await doc.save();
        const { result } = await doc.call<PageShape>(`pages.${op}`, args, blobs);
        if (!stillOpen(doc)) return false;
        if (accept && !accept(result.pageCount, had)) {
          const opened = await client.open(before.slice(), passwordRef.current);
          if (!stillOpen(doc)) {
            void opened.free();
            return false;
          }
          void doc.free();
          documentRef.current = opened;
          setDocument(opened);
          // The file as it was: no change to save, nothing to undo.
          dispatch({ type: 'ORGANIZE_BUSY', busy: false });
          return false;
        }
        changeDocument({
          type: 'DOCUMENT_RESHAPED',
          pageCount: result.pageCount,
          pageSizes: result.pageSizes,
          selection: selectAfter(result.pageCount),
          stack: historyWith(before),
        });
        return true;
      } catch {
        if (!stillOpen(doc)) return false;
        dispatch({ type: 'ORGANIZE_BUSY', busy: false });
        dispatch({ type: 'DOCUMENT_FAILED', error: 'organize.failed' });
        return false;
      }
    },
    [client, changeDocument, stillOpen, historyWith],
  );
  /**
   * A page change asked for while the view holds the file. The reading
   * view's page panel has the page menu Organize has
   * (`embed/EmbedPageMenu.tsx`), and there the engine's own copy is as old
   * as the last hand-over. "Delete Page" took the page out of that copy and
   * the view was never given the result: the toolbar said "Page 1 of 4 —
   * Edited", the page was still on screen, and Save wrote all five pages
   * and took "Edited" off (2026-12-21).
   *
   * So here the change is made as a tool makes one: to the file as it is on
   * screen, on a copy of its own, and what comes of it takes the document's
   * place in both holders, but only while the document is still as it was
   * read. `change` answers whether it did what was asked.
   */
  const changePagesInViewNow = useCallback(
    async (change: (copy: RemoteDocument) => Promise<boolean>): Promise<boolean> => {
      const doc = documentRef.current;
      if (!doc || stateRef.current.organize.busy) return false;
      dispatch({ type: 'ORGANIZE_BUSY', busy: true });
      let kept = false;
      try {
        // With what was filled in or drawn in the view, and after any change still on its way.
        const own = await liveBytes.current(true);
        const generation = own ? readAt.current.get(own) : undefined;
        if (!own || generation === undefined) throw new NotCurrentError();
        // From here it is a change under way as it is in Organize: a hand-over
        // waits for it too.
        kept = await underWay(
          (async () => {
            // A copy: `own` is the file Undo puts back.
            const copy = await client.open(own.slice(0), passwordRef.current);
            try {
              if (!(await change(copy))) return false;
              const made = await copy.save();
              // Something done in the view meanwhile, or another tab chosen:
              // this is not put in its place.
              if (!writtenIsCurrent(truth, generation) || !truth.settled()) throw new NotCurrentError();
              await replaceLive.current(made.buffer.slice(made.byteOffset, made.byteOffset + made.byteLength), { before: own });
              return true;
            } finally {
              void copy.free();
            }
          })(),
        );
      } catch (error) {
        // Its tab closed or left meanwhile: nothing is said over the document that took its place.
        if (!stillOpen(doc)) return false;
        dispatch({ type: 'DOCUMENT_FAILED', error: isNotCurrent(error) ? 'file.notReady' : 'organize.failed' });
      }
      // A change that was kept has ended the busy state itself, with the new pages.
      if (!kept && stillOpen(doc)) dispatch({ type: 'ORGANIZE_BUSY', busy: false });
      return kept;
    },
    [client, truth, underWay, stillOpen],
  );
  // Part of the file from the moment it is asked for, like any page change:
  // Save pressed straight after it waits, and writes the file with it.
  const changePagesInView = useCallback(
    (change: (copy: RemoteDocument) => Promise<boolean>) => viewChanges.track(changePagesInViewNow(change)),
    [viewChanges, changePagesInViewNow],
  );
  /** The document on screen has something out of it for good: said once it has taken its place. */
  const tookOutForGood = useCallback(() => {
    const tab = activeTabRef.current;
    if (tab !== null && !takenOutAt.current.has(tab)) takenOutAt.current.set(tab, truth.generation());
  }, [truth]);
  const takenOutUnsaved = useCallback((tab: number) => takenOutAt.current.has(tab), []);
  /**
   * Apply redactions, made as a tool makes a change: on the file as it is on
   * screen, by Warraq's core, and what comes of it takes the document's
   * place in both holders. The marks are in that file, as annotations, so
   * their names are enough. No Undo: it would bring the words back.
   */
  const applyRedactionsNow = useCallback(
    async (names: readonly string[] | null): Promise<boolean> => {
      const doc = documentRef.current;
      if (!doc) return false;
      try {
        const own = await liveBytes.current(true);
        const generation = own ? readAt.current.get(own) : undefined;
        if (!own || generation === undefined) throw new NotCurrentError();
        return await underWay(
          (async () => {
            const { result, blobs } = await client.callStatic<RedactAnswer>('redact.applyWaiting', { password: passwordRef.current ?? null, names }, [own]);
            // Pressed twice: the first press applied them.
            if (!blobs[0]) return true;
            if (!writtenIsCurrent(truth, generation) || !truth.settled()) throw new NotCurrentError();
            await replaceLive.current(blobs[0], { samePages: true });
            // The copies kept for Undo hold what was taken out, and so does
            // every update of the bytes from before.
            setHistory(EMPTY_EDIT_STACK);
            tookOutForGood();
            clearFailure('redactApply');
            dispatch({ type: 'TOOK_TOO', took: tookToo(activeTabRef.current, result) });
            return true;
          })(),
        );
      } catch (error) {
        // Its tab closed or left meanwhile: nothing is said over the document that took its place.
        if (!stillOpen(doc)) return false;
        if (isNotCurrent(error)) dispatch({ type: 'DOCUMENT_FAILED', error: 'file.notReady' });
        else reportFailure('redactApply', error);
        return false;
      }
    },
    [client, truth, underWay, stillOpen, setHistory, tookOutForGood],
  );
  const applyingRedactions = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    if (!embed) return;
    // One after the other, and never in the document of another tab, chosen
    // while the first was being done.
    const inTurn = (names: readonly string[] | null) => {
      const tab = activeTabRef.current;
      const done = applyingRedactions.current.then(() => activeTabRef.current === tab && applyRedactionsNow(names));
      applyingRedactions.current = done;
      return done;
    };
    // Part of the file from the moment it is asked for: Save pressed
    // straight after it waits.
    return applyRedactionsWith(embed, (_id, names) => viewChanges.track(inTurn(names)));
  }, [embed, viewChanges, applyRedactionsNow]);

  // A page change is part of the file from the moment it is asked for, as a
  // text edit is (`underWay`): Save, the recovery copy and a tab being left
  // wait for it. Delete pressed and another tab chosen at once: the tab was
  // put away as it was before the page went, and the page was back when the
  // person returned to it, with nothing to say a change had been lost
  // (2026-12-21).
  //
  // It is made where the file is held at that moment: by the engine in
  // Organize pages, on the view's file anywhere else (`changePagesInView`).
  const organizePages = useCallback(
    (...asked: Parameters<typeof organizePagesNow>): Promise<boolean> => {
      if (warraqOwnsDocument(stateRef.current)) return underWay(organizePagesNow(...asked));
      const [op, args, , blobs, accept] = asked;
      return changePagesInView(async (copy) => {
        const { result } = await copy.call<PageShape>(`pages.${op}`, args, blobs);
        return !accept || accept(result.pageCount, copy.pageCount);
      });
    },
    [underWay, organizePagesNow, changePagesInView],
  );

  /**
   * The engine's handle on the file as it is on screen, for what takes pages
   * out of it (Extract, Split). In Organize pages the engine holds the file,
   * and it is its own handle. From the reading view's page menu the view
   * holds it, and the engine's copy is as old as the last hand-over: a page
   * extracted there came without the stroke that had just been drawn on it
   * (2026-12-21). There the file is read as it is on screen and opened for
   * this alone; `done` lets that copy go.
   */
  const pagesToRead = useCallback(async (): Promise<{ doc: RemoteDocument; done: () => void } | null> => {
    const own = documentRef.current;
    if (!own) return null;
    if (warraqOwnsDocument(stateRef.current)) return { doc: own, done: () => undefined };
    const bytes = await shownBytes.current();
    if (!bytes) return null;
    const copy = await client.open(bytes, passwordRef.current);
    return { doc: copy, done: () => void copy.free() };
  }, [client]);

  const tellOpen = useCallback((copy: OpenCopy) => {
    if (copy.names.length > 0) dispatch({ type: 'OPEN_COPY', copy });
  }, []);

  /** A new file of the chosen pages, saved beside the open one; the open file is untouched. */
  const extractPages = useCallback(
    async (pages: number[]) => {
      const doc = documentRef.current;
      const name = stateRef.current.document?.name;
      if (!doc || !name || pages.length === 0) return;
      try {
        const from = await pagesToRead();
        if (!from) return;
        const asks = asksForPassword(from.doc, passwordRef.current);
        let blobs: ArrayBuffer[];
        try {
          ({ blobs } = await from.doc.call<{ pageCount: number }>('pages.extract', { pages }));
        } finally {
          from.done();
        }
        const bytes = new Uint8Array(blobs[0] ?? new ArrayBuffer(0));
        const fileName = extractedFileName(name, pages);
        if (isTauriHost()) {
          if (!(await savePdfFile(bytes, fileName))) return;
        } else {
          downloadPdf(bytes, fileName);
        }
        dispatch({ type: 'TOAST', key: 'organize.extracted' });
        if (asks) tellOpen({ made: 'taken', names: [name] });
      } catch (error) {
        // Its tab closed or left meanwhile: nothing is said over the document that took its place.
        if (stillOpen(doc)) dispatch({ type: 'DOCUMENT_FAILED', error: isNotCurrent(error) ? 'file.notReady' : 'organize.failed' });
      }
    },
    [pagesToRead, stillOpen, tellOpen],
  );

  /** Said once another file's pages are in the open one: that file asks for a password, and this one does not. */
  const tellInserted = useCallback(
    (name: string, asks: boolean) => {
      const into = stateRef.current.document?.name;
      if (asks && into !== undefined && !asksForPassword(documentRef.current, passwordRef.current)) tellOpen({ made: 'inserted', names: [name], into });
    },
    [tellOpen],
  );

  const insertPagesFromFile = useCallback(
    async (file: { name: string; bytes: ArrayBuffer }, at: number, password?: string): Promise<InsertOutcome> => {
      // Opened once first: how many pages come in, and whether it is locked.
      let pages: number;
      let asks: boolean;
      try {
        const probe = await client.open(file.bytes.slice(0), password);
        pages = probe.pageCount;
        asks = asksForPassword(probe, password);
        void probe.free();
      } catch (error) {
        if ((error as { code?: string } | null)?.code !== 'E_PASSWORD') return 'failed';
        return password ? 'wrongPassword' : 'locked';
      }
      // Every page it was counted with, or none: a damaged file counted one
      // page and brought none, and the insert still said it was done, with an
      // Undo step for nothing (break-zood, files-ui). Counted from the pages
      // there are now: counted from the pages the file was opened with, a
      // good file was refused once a page had been deleted or added
      // (lifecycle job c, 2026-12-21).
      const done = await organizePages(
        'insert_file',
        { at, password: password ?? null },
        () => Array.from({ length: pages }, (_, k) => at + k),
        [file.bytes.slice(0)],
        (pageCount, had) => pageCount === had + pages,
      );
      if (done) tellInserted(file.name, asks);
      return done ? 'inserted' : 'failed';
    },
    [client, organizePages, tellInserted],
  );

  /**
   * The page at `index` swapped for another file's pages: they go in after
   * it and it comes out, as one step of the history — Undo puts the page back.
   */
  const replacePageFromFileNow = useCallback(
    async (file: { name: string; bytes: ArrayBuffer }, index: number, password?: string): Promise<InsertOutcome> => {
      const doc = documentRef.current;
      if (!doc || stateRef.current.organize.busy) return 'failed';
      let pages: number;
      let asks: boolean;
      try {
        const probe = await client.open(file.bytes.slice(0), password);
        pages = probe.pageCount;
        asks = asksForPassword(probe, password);
        void probe.free();
      } catch (error) {
        if ((error as { code?: string } | null)?.code !== 'E_PASSWORD') return 'failed';
        return password ? 'wrongPassword' : 'locked';
      }
      dispatch({ type: 'ORGANIZE_BUSY', busy: true });
      try {
        const before = await doc.save();
        await doc.call<PageShape>('pages.insert_file', { at: index + 1, password: password ?? null }, [file.bytes.slice(0)]);
        const { result } = await doc.call<PageShape>('pages.delete', { pages: [index] });
        if (!stillOpen(doc)) return 'failed';
        changeDocument({
          type: 'DOCUMENT_RESHAPED',
          pageCount: result.pageCount,
          pageSizes: result.pageSizes,
          selection: Array.from({ length: pages }, (_, k) => index + k),
          stack: historyWith(before),
        });
        tellInserted(file.name, asks);
        return 'inserted';
      } catch {
        if (!stillOpen(doc)) return 'failed';
        dispatch({ type: 'ORGANIZE_BUSY', busy: false });
        dispatch({ type: 'DOCUMENT_FAILED', error: 'organize.failed' });
        return 'failed';
      }
    },
    [client, changeDocument, stillOpen, historyWith, tellInserted],
  );
  const replacePageFromFile = useCallback(
    async (...asked: Parameters<typeof replacePageFromFileNow>): Promise<InsertOutcome> => {
      if (warraqOwnsDocument(stateRef.current)) return underWay(replacePageFromFileNow(...asked));
      // From the reading view's page menu, where the view holds the file (`changePagesInView`).
      const [file, index, password] = asked;
      let asks: boolean;
      try {
        const probe = await client.open(file.bytes.slice(0), password);
        asks = asksForPassword(probe, password);
        void probe.free();
      } catch (error) {
        if ((error as { code?: string } | null)?.code !== 'E_PASSWORD') return 'failed';
        return password ? 'wrongPassword' : 'locked';
      }
      const done = await changePagesInView(async (copy) => {
        await copy.call<PageShape>('pages.insert_file', { at: index + 1, password: password ?? null }, [file.bytes.slice(0)]);
        await copy.call<PageShape>('pages.delete', { pages: [index] });
        return true;
      });
      if (done) tellInserted(file.name, asks);
      return done ? 'inserted' : 'failed';
    },
    [underWay, replacePageFromFileNow, changePagesInView, client, tellInserted],
  );

  /** Every part through `pages.extract`, then one zip: one save, whatever the host. */
  const splitDocument = useCallback(
    async (parts: number[][], word: string): Promise<boolean> => {
      const doc = documentRef.current;
      const name = stateRef.current.document?.name;
      if (!doc || !name || parts.length === 0) return false;
      try {
        const from = await pagesToRead();
        if (!from) return false;
        const asks = asksForPassword(from.doc, passwordRef.current);
        const files: Record<string, Uint8Array> = {};
        try {
          for (const part of parts) {
            const { blobs } = await from.doc.call<{ pageCount: number }>('pages.extract', { pages: part });
            files[extractedFileName(name, part)] = new Uint8Array(blobs[0] ?? new ArrayBuffer(0));
          }
        } finally {
          from.done();
        }
        // Stored, not deflated: the parts are PDFs, already compressed inside.
        const zip = zipSync(files, { level: 0 });
        const saved = await saveBytes(zip, splitArchiveName(name, word), {
          mime: 'application/zip',
          filter: { name: 'ZIP', extensions: ['zip'] },
        });
        if (saved) dispatch({ type: 'TOAST', key: 'organize.splitDone' });
        if (saved && asks) tellOpen({ made: 'taken', names: [name] });
        return saved;
      } catch (error) {
        // Its tab closed or left meanwhile: nothing is said over the document that took its place.
        if (stillOpen(doc)) dispatch({ type: 'DOCUMENT_FAILED', error: isNotCurrent(error) ? 'file.notReady' : 'organize.failed' });
        return false;
      }
    },
    [pagesToRead, stillOpen, tellOpen],
  );

  /**
   * `bytes` with the layer visibility the file has itself, while the view
   * shows other layers by choice (`showLayers`): the view's choice is not
   * written into the file until the person keeps it. As an update of the
   * file's own bytes, unless a redaction since they were taken means it must
   * be written whole — an update would keep the redacted text in them, even
   * after Edit text or Organize pages has handed the file round again.
   */
  const withOwnLayers = useCallback(
    async (bytes: ArrayBuffer): Promise<ArrayBuffer> => {
      const own = layerOwnRef.current;
      if (!own) return bytes;
      const rebase = !redactedRef.current && !layerOwnRedactedRef.current && own.byteLength <= REBASE_LIMIT;
      const { blobs } = await client.callStatic<{ rebased: boolean }>(
        'layers.restore',
        { password: passwordRef.current ?? null, rebase },
        [own.slice(0), bytes.slice(0)],
      );
      return blobs[0] ?? bytes;
    },
    [client],
  );

  /**
   * The open document as it is on screen, from whichever holder is current,
   * with the generation it is the file of. The one way to read it: Save, the
   * recovery copy, print, export, the tools and a tab being left all come
   * through here, so none of them can take the copy that is behind.
   *
   * It waits for an edit still under way and for a hand-over between the
   * engines; it reads; and if the document changed while it read, it reads
   * again. What it hands back is the file of the generation it names, or it
   * refuses (`NotCurrentError`): it never hands back an older file, nor the
   * file of another document than the one that was on screen when it was asked.
   */
  const readDocument = useCallback(
    (keep: boolean, forChange = false): Promise<ReadAt<ArrayBuffer> | null> =>
      // For the document on screen now, by its tab. Save pressed and another
      // tab chosen while the file is still being read: a read made again
      // would take the other tab's document, to be written under this one's
      // name. (Seen in the code, 2026-12-21; not seen to happen.)
      readForOne(
        () => activeTabRef.current,
        async () => {
          for (let attempt = 0; attempt < 3; attempt += 1) {
            // A page change asked for from the reading view is part of the
            // file too, though it has not been made yet: this is read after
            // it. `forChange` is that change's own read, which it waits for.
            if (!forChange && !(await viewChanges.settledWithin(HANDOVER_LIMIT_MS))) throw new NotCurrentError();
            // An edit still under way (an Arabic one finding its font) is part of
            // the file. One held up past the limit (a font that never arrives)
            // would keep Save waiting without a word: it is refused instead.
            // (Seen in the code, 2026-12-21; not seen to happen.)
            if (!(await changes.settledWithin(HANDOVER_LIMIT_MS))) throw new NotCurrentError();
            // A switch between the engines: the effect that carries it out opens
            // its hand-over in the same breath as the switch shows in the state.
            await truth.whenSettled(HANDOVER_LIMIT_MS);
            const doc = documentRef.current;
            if (!doc) return null;
            let read = warraqOwnsDocument(stateRef.current) ? null : await readView(keep);
            if (!read) {
              const generation = truth.generation();
              const saved = await doc.save();
              read = { bytes: saved.buffer.slice(saved.byteOffset, saved.byteOffset + saved.byteLength), generation };
            }
            if (!writtenIsCurrent(truth, read.generation) || !truth.settled()) continue;
            // Layers shown by choice are the view's, not the file's.
            return { bytes: await withOwnLayers(read.bytes), generation: read.generation };
          }
          throw new NotCurrentError();
        },
      ),
    [changes, viewChanges, truth, readView, withOwnLayers],
  );

  /** The file as the person sees it, for what only reads it (print, export, the AI tool). */
  const currentFileBytes = useCallback(async (): Promise<ArrayBuffer | null> => (await readDocument(false))?.bytes ?? null, [readDocument]);

  /** The same, kept as an update of the file's own bytes: for what goes on to be the file. */
  const readFileFor = useCallback(
    async (forChange = false): Promise<ArrayBuffer | null> => {
      const read = await readDocument(true, forChange);
      // Which state of the document these are the bytes of, for `replaceFile`.
      if (read) readAt.current.set(read.bytes, read.generation);
      return read?.bytes ?? null;
    },
    [readDocument],
  );
  // Without the argument: what a caller happens to pass must never make this one a change's own read.
  const readFile = useCallback((): Promise<ArrayBuffer | null> => readFileFor(), [readFileFor]);

  useEffect(() => {
    liveBytes.current = readFileFor;
    shownBytes.current = currentFileBytes;
  }, [readFileFor, currentFileBytes]);

  const copyPagesToTab = useCallback(
    async (key: number | null, pages: readonly number[]) => {
      const live = documentRef.current;
      const from = stateRef.current.document;
      if (!live || !from || pages.length === 0) return;
      const tabNow = () => tabsRef.current.find((tab) => tab.key === key);
      if (key !== null && !tabNow()?.parked && !tabNow()?.lazy) return;
      const asks = asksForPassword(live, passwordRef.current);
      // Taken now, as the pages are; put in their tab in turn, as each copy is
      // made over the one before it.
      const taken = live.call<{ pageCount: number }>('pages.extract', { pages: [...pages] });
      taken.catch(onlyLogged('taking pages for another tab: said where they are put in it'));
      const put = async () => {
        const { blobs } = await taken;
        const extracted = blobs[0];
        if (!extracted) throw new Error('E_EXTRACT: nothing came back');
        if (key === null) {
          // Onto "+": the pages as a document of their own, in a new tab.
          const name = extractedFileName(from.name, pages.map((page) => page + 1));
          const shown = await openFileNow(new File([extracted], name, { type: 'application/pdf' }), undefined, { recent: false, unsaved: true });
          if ((shown || keptBehind.current) && asks) tellOpen({ made: 'taken', names: [from.name] });
          return;
        }
        const target = tabNow();
        if (!target?.parked && !target?.lazy) throw new Error('E_CHANGED: the tab was closed or shown meanwhile');
        // A tab brought back from the last run and not shown yet is read from its file.
        const own = target.parked ? await target.parked.arrayBuffer() : await tabBytes(target.key);
        if (!own) throw new Error('E_READ: the tab\'s file could not be read');
        // The file without these pages, for its earlier version (made now: the engine takes the buffer over).
        const saved = target.saved ?? target.parked ?? new File([own], target.name, { type: 'application/pdf' });
        // Put in the tab's own file, as an update of it. Joined with Combine
        // instead, the two came back as a new file with no password: pages
        // dragged onto a protected document, and its next save was open to
        // anyone (break-test, 2026-12-31).
        const before = new Uint8Array(own.slice(0));
        const into = await client.open(own, target.password);
        const open = asks && !asksForPassword(into, target.password);
        let joined: ArrayBuffer;
        try {
          await into.call('pages.insert_file', { at: into.pageCount, password: null }, [extracted]);
          joined = (await into.save()).slice().buffer;
        } finally {
          void into.free();
        }
        // Shown, closed or given other pages meanwhile: what was made here is of the file before that.
        const now = tabsRef.current.find((tab) => tab.key === target.key);
        if (now?.parked !== target.parked || now?.lazy !== target.lazy) throw new Error('E_CHANGED: the tab was changed meanwhile');
        const file = keepNativePath(new File([joined], target.name, { type: 'application/pdf' }), target.path);
        // One step in that document's history, over what was done there before.
        tabHistories.leave(target.key, applyEdit(tabHistories.take(target.key), { page: Math.max(0, target.page - 1), ...copies.keep(before) }));
        commitTabs(
          tabsRef.current.map((tab) => (tab.key === target.key ? { ...tab, parked: file, saved, lazy: false, edited: true } : tab)),
          activeTabRef.current,
        );
        dispatch({ type: 'TOAST', key: 'tabs.copied' });
        if (open) tellOpen({ made: 'inserted', names: [from.name], into: target.name });
      };
      try {
        await pageCopies.inTurn(put);
      } catch {
        dispatch({ type: 'DOCUMENT_FAILED', error: 'tabs.copyFailed' });
      }
    },
    [client, commitTabs, openFileNow, pageCopies, tabBytes, copies, tabHistories, tellOpen],
  );

  const markForRedaction = useCallback((marks: readonly RedactionMark[]): number => {
    const registry = embedRef.current;
    if (!registry || !embedShowingRef.current) return 0;
    const added = addRedactionMarks(registry, marks, uuidV4);
    const first = marks.find((mark) => mark.rects.length > 0);
    if (added > 0 && first) scrollToPage(registry, first.page + 1);
    return added;
  }, []);

  // With the file's own layer visibility: a signature (or a mark) made now
  // must not take in the layers the view shows by choice.
  const fileBytesForChange = readFile;

  const combineFiles = useCallback(
    async (files: readonly CombineInput[], word?: string) => {
      if (files.length < 2) return;
      try {
        // Copies: the core takes the buffers over, and the list keeps its own.
        const { result, blobs } = await client.callStatic<{ pageCount: number }>(
          'pages.combine',
          { passwords: files.map((file) => file.password ?? null) },
          files.map((file) => file.bytes.slice(0)),
        );
        const bytes = blobs[0];
        if (!bytes || result.pageCount < 1) throw new Error('E_EDIT: nothing combined');
        // A damaged file can be counted when listed and still give no pages
        // when combined: "Combine 5 pages" made a file of 4, and said nothing
        // (break-zood, files-ui). Nothing is made rather than a file short of pages.
        const expected = files.reduce((sum, file) => sum + (file.pages ?? 0), 0);
        if (files.every((file) => file.pages !== undefined) && result.pageCount < expected) {
          dispatch({ type: 'DOCUMENT_FAILED', error: 'combine.pagesLost' });
          return;
        }
        dispatch({ type: 'SET_ACTIVE_TOOL', tool: null });
        const shown = await openFile(new File([bytes], combinedFileName(files.map((file) => file.name), word), { type: 'application/pdf' }), undefined, { unsaved: true });
        if (shown || keptBehind.current) tellOpen({ made: 'combined', names: [...new Set(files.filter((file) => file.asks).map((file) => file.name))] });
      } catch (error) {
        // The engine refuses a file that brings no readable pages: say which
        // problem it is, not just that combining failed.
        const lost = /no pages that can be read/.test(String((error as { message?: string } | null)?.message ?? error));
        dispatch({ type: 'DOCUMENT_FAILED', error: lost ? 'combine.pagesLost' : 'combine.failed' });
      }
    },
    [client, openFile, tellOpen],
  );

  const compressFile = useCallback(
    async (options: CompressChoice): Promise<CompressResult> => {
      const bytes = await currentFileBytes();
      if (!bytes) throw new Error('E_NOT_FOUND: no open file');
      type Answer = Omit<Extract<CompressResult, { bytes: ArrayBuffer }>, 'bytes'> | { refused: 'protected' | 'signed' };
      const { result, blobs } = await client.callStatic<Answer>(
        'compress.file',
        { password: passwordRef.current ?? null, ...options },
        [bytes],
      );
      if ('refused' in result) return result;
      return { ...result, bytes: blobs[0] ?? new ArrayBuffer(0) };
    },
    [client, currentFileBytes],
  );

  const saveCopy = useCallback(async (bytes: ArrayBuffer, name: string): Promise<boolean> => {
    const data = new Uint8Array(bytes);
    if (isTauriHost()) return savePdfFile(data, name);
    downloadPdf(data, name);
    return true;
  }, []);

  /**
   * The open file, replaced by `bytes` in both engines — for a change made to
   * the whole file outside either view, such as a text layer. It counts as an
   * edit, so the file is marked changed until it is saved.
   */
  const replaceCurrentFile = useCallback(
    async (made: ArrayBuffer, options: ReplaceOptions = {}) => {
      // The document these bytes were made for. Making them ready takes a
      // moment (below), and the tab can be closed or left meanwhile: put in
      // then, they would be the file of the document that took its place,
      // saved under its name. (Seen in the code, 2026-12-21; not seen to
      // happen.) So it is asked before anything of this document's is kept.
      const doc = documentRef.current;
      // A copy kept while Edit or Organize had the file has the layers the
      // view showed by choice, which are not the file's.
      const bytes = options.step ? await withOwnLayers(made) : made;
      if (documentRef.current !== doc) throw new NotCurrentError(true);
      // With layers shown by choice, the new file is shown the same way.
      let shown = bytes;
      const visible = layersShownRef.current;
      if (layerOwnRef.current && visible) {
        const { blobs } = await client
          .callStatic('layers.show', { password: passwordRef.current ?? null, visible }, [bytes.slice(0)])
          .catch(() => ({ blobs: [] as ArrayBuffer[] }));
        if (documentRef.current !== doc) throw new NotCurrentError(true);
        if (blobs[0]) {
          keepLayerOwn(bytes);
          shown = blobs[0];
        } else forgetLayerView();
      }
      const opened = await client.open(shown.slice(0), passwordRef.current);
      if (documentRef.current !== doc) {
        void opened.free();
        throw new NotCurrentError(true);
      }
      void documentRef.current?.free();
      documentRef.current = opened;
      setDocument(opened);
      if (options.samePages && embedRef.current) keepPlace(embedRef.current);
      else returnToPage.current = stateRef.current.currentPage;
      // The history with this on it, before the view is given the new file:
      // what was done in the view until now is a step of its own.
      let stack: AppState['edit']['stack'] | undefined;
      if (options.step) {
        stack = options.step.stack;
        copies.swap(options.step.snapshot, new Uint8Array(options.step.current));
      } else if (options.before) {
        const history = warraqOwnsDocument(stateRef.current) ? stateRef.current.edit.stack : historyWithView().stack;
        stack = historyWith(new Uint8Array(options.before), history);
      }
      // At once, not when the effect runs: a read straight after this takes
      // these, until the view has loaded them (`readView`).
      giveView(shown);
      changeDocument({
        type: 'DOCUMENT_RESHAPED',
        pageCount: opened.pageCount,
        pageSizes: opened.pageSizes,
        selection: [],
        ...(stack && { stack }),
      });
    },
    [client, copies, forgetLayerView, keepLayerOwn, changeDocument, historyWith, historyWithView, withOwnLayers, giveView],
  );
  useEffect(() => {
    replaceLive.current = replaceCurrentFile;
  }, [replaceCurrentFile]);

  /**
   * Layers are view state (the Layers pane): the view is given a copy whose
   * default configuration shows exactly `visible`, made by the core from the
   * file as it stands, and the file keeps its own visibility — it is put
   * back on everything that leaves the app — until the person keeps these.
   */
  const showLayers = useCallback(
    async (visible: readonly string[]) => {
      if (warraqOwnsDocument(stateRef.current) || stateRef.current.switching) return;
      const own = await readFile();
      if (!own) return;
      const { blobs } = await client.callStatic('layers.show', { password: passwordRef.current ?? null, visible }, [own.slice(0)]);
      if (!blobs[0]) return;
      keepLayerOwn(own);
      layersShownRef.current = [...visible];
      setLayersShown([...visible]);
      returnToPage.current = stateRef.current.currentPage;
      giveView(blobs[0]);
    },
    [client, readFile, keepLayerOwn, giveView],
  );

  /** The layers shown now become the file's own: it is changed, to be saved. */
  const keepLayerVisibility = useCallback(() => {
    if (!layerOwnRef.current) return;
    forgetLayerView();
    const open = stateRef.current.document;
    if (open) changeDocument({ type: 'DOCUMENT_RESHAPED', pageCount: open.pageCount, pageSizes: open.pageSizes, selection: [] });
  }, [forgetLayerView, changeDocument]);

  const resetLayers = useCallback(async () => {
    if (!layerOwnRef.current) return;
    const own = await readFile();
    forgetLayerView();
    // Copies kept in Edit or Organize meanwhile have the layers that were
    // shown, and nothing says any more which are the file's own.
    setHistory(EMPTY_EDIT_STACK);
    if (!own) return;
    returnToPage.current = stateRef.current.currentPage;
    giveView(own);
  }, [readFile, forgetLayerView, setHistory, giveView]);

  /**
   * `bytes`, made from the document as it was at `generation`, take its
   * place, but only if it is still that document: reading a long scan takes
   * minutes, and a field filled or a mark drawn meanwhile was replaced along
   * with the old file, without a word. Now the work is refused instead
   * (`NotCurrentError`), and what the person did meanwhile stays.
   */
  const replaceMadeFrom = useCallback(
    async (generation: number, bytes: ArrayBuffer, madeFrom: ArrayBuffer, options?: { forgetHistory?: boolean }) => {
      await changes.settled();
      const refuseStale = () => {
        if (!writtenIsCurrent(truth, generation) || !truth.settled()) throw new NotCurrentError();
      };
      refuseStale();
      let before: ArrayBuffer | null = null;
      if (!options?.forgetHistory) {
        // The file as it was, for Undo, is the one this was made from. In a
        // browser the engine takes over a buffer it is handed, which comes
        // back empty: the document has not changed since, so it is read again.
        before = madeFrom.byteLength > 0 ? madeFrom.slice(0) : ((await readDocument(true))?.bytes ?? null);
        refuseStale();
      }
      await replaceCurrentFile(bytes, { before });
      if (options?.forgetHistory) tookOutForGood();
    },
    [changes, truth, readDocument, replaceCurrentFile, tookOutForGood],
  );

  /** `replaceFile`, for the panels: a file made from an older state of the document is refused. */
  const replaceFile = useCallback(
    async (bytes: ArrayBuffer, madeFrom?: ArrayBuffer, options?: { forgetHistory?: boolean }) => {
      // Made from none of its states (an earlier version put back): it takes
      // the place of the document as it is now, which Undo brings back.
      const from = madeFrom ?? (await readFile());
      const generation = from ? readAt.current.get(from) : undefined;
      if (!from || generation === undefined) throw new NotCurrentError();
      await replaceMadeFrom(generation, bytes, from, options);
    },
    [readFile, replaceMadeFrom],
  );

  const recognizeText = useCallback(
    async (
      languages: readonly OcrLanguage[],
      scope: OcrScope,
      onProgress: (progress: OcrProgress) => void,
      signal?: AbortSignal,
      options?: ReadOptions,
    ): Promise<OcrOutcome> => {
      // The file it reads, by when it was opened: if that file is closed or
      // another tab is chosen while it reads, what it read goes nowhere. It
      // used to land in whichever document was on screen by then (First
      // Five, Rami, 2026-10-31): the scan's pages inside another file.
      const sequence = openSequence.current;
      // The layer is an update of the file's own bytes, not of PDFium's
      // rewrite of them: a signature over them stays whole.
      const from = await readDocument(true);
      if (!from) throw new Error('E_NOT_FOUND: no open file');
      const reading = { ...(options ?? PLAIN_READING), keepOnStop: true };
      const gone = () => sequence !== openSequence.current || !documentRef.current;
      // Nobody waits for the pages of a document that was closed or left: the reading ends with it.
      const ended = new AbortController();
      const stopped = () => ended.abort();
      if (signal?.aborted) stopped();
      signal?.addEventListener('abort', stopped);
      const told = (progress: OcrProgress) => (gone() ? stopped() : onProgress(progress));
      const read = await readScans(client, from.bytes, passwordRef.current, languages, scope, told, ended.signal, reading).finally(() => signal?.removeEventListener('abort', stopped));
      // The person goes on working while it reads. A page deleted meanwhile
      // used to throw the whole reading away: what was read is written on
      // the file as it is by now, each page wherever it went.
      for (let left = 3; ; left -= 1) {
        // Another tool may have been chosen meanwhile. Organize pages and Edit
        // text hold the file and undo by putting whole copies of it back,
        // which would take the words out again: they are written once the
        // file is back in the view.
        while (!gone() && (warraqOwnsDocument(stateRef.current) || stateRef.current.switching)) await new Promise((resolve) => setTimeout(resolve, 250));
        if (gone()) throw new Error('E_DOCUMENT_GONE: the document it read was closed');
        const now = await readDocument(true);
        if (gone() || !now) throw new Error('E_DOCUMENT_GONE: the document it read was closed');
        const moved = now.generation === from.generation ? { read, changed: [] } : await movedTo(client, from.bytes, now.bytes, passwordRef.current, read);
        const { bytes: written, ...outcome } = await writeRead(client, now.bytes, passwordRef.current, moved.read, true);
        if (gone()) throw new Error('E_DOCUMENT_GONE: the document it read was closed');
        try {
          if (outcome.pages > 0) await replaceMadeFrom(now.generation, written, now.bytes);
          return { ...outcome, changed: moved.changed };
        } catch (error) {
          // Changed again in the moment the words were written: once more, on what it is now.
          if (!(error instanceof NotCurrentError) || left <= 0) throw error;
        }
      }
    },
    [client, readDocument, replaceMadeFrom],
  );

  const bytesForSaveRef = useRef<() => Promise<Uint8Array<ArrayBuffer> | null>>(async () => null);
  // Desktop diagnostics only (`ocr/selfCheck.ts`): once the first document
  // is open in the view, the host may ask for Scan & OCR to be run on it.
  const selfChecked = useRef(false);
  useEffect(() => {
    if (selfChecked.current || !state.document || state.switching || !embed) return;
    selfChecked.current = true;
    void runSelfCheck({
      recognizeText,
      client,
      currentFileBytes,
      documentPassword: passwordRef.current,
      replaceCurrentFile,
      bytesForSave: () => bytesForSaveRef.current(),
      openSaved: (path, bytes) => openFileRef.current(toFile({ name: path.split(/[\\/]/).pop() || path, bytes, path }), undefined, { outside: true }),
    });
  }, [state.document, state.switching, embed, recognizeText, client, currentFileBytes, replaceCurrentFile]);

  const transformFile = useCallback(
    async <T,>(op: string, args: object, options: { font?: boolean } = {}): Promise<{ result: T; changed: boolean }> => {
      const sequence = openSequence.current;
      const from = await readDocument(true);
      if (!from) throw new Error('E_NOT_FOUND: no open file');
      const blobs = [from.bytes];
      if (options.font) blobs.push((await loadEditFont('amiri')).slice().buffer);
      const { result, blobs: out } = await client.callStatic<T>(op, { password: passwordRef.current ?? null, ...args }, blobs);
      // Never into another document than the one it changed (see `recognizeText`).
      if (sequence !== openSequence.current || !documentRef.current) throw new Error('E_DOCUMENT_GONE: the document it changed was closed');
      const next = out[0];
      if (next) await replaceMadeFrom(from.generation, next, from.bytes);
      return { result, changed: next !== undefined };
    },
    [client, readDocument, replaceMadeFrom],
  );

  const saveReport = useCallback(
    (html: string, name: string): Promise<boolean> =>
      saveBytes(new TextEncoder().encode(html), name, {
        mime: 'text/html;charset=utf-8',
        filter: { name: 'HTML', extensions: ['html'] },
      }),
    [],
  );


  // Desktop print: the host says whether it can, and how — PDFKit prints the
  // file itself on macOS; elsewhere the pages are laid out here for the
  // webview to print (print/printPages.ts). A browser prints through
  // EmbedPDF, or by pages when `warraq.print` is "pages" (how that path is
  // tested in a browser).
  const [nativePrint, setNativePrint] = useState(false);
  const [printWay, setPrintWay] = useState<PrintWay>(() =>
    !isTauriHost() && readJson<string>('warraq.print', '') === 'pages' ? 'pages' : 'embed',
  );
  useEffect(() => {
    if (!isTauriHost()) return;
    void printAvailable().then(setNativePrint, () => setNativePrint(false));
    void printMode().then(setPrintWay, () => setPrintWay('pdfkit'));
  }, []);

  const [printing, setPrinting] = useState<PrintProgress | null>(null);
  const printAbort = useRef<AbortController | null>(null);
  const printUndo = useRef<(() => void) | null>(null);

  const cancelPrint = useCallback(() => printAbort.current?.abort(), []);
  // Another file, or none: what was being drawn for print is not it any more.
  useEffect(() => () => printAbort.current?.abort(), [document]);

  const printByPages = useCallback(async () => {
    if (printAbort.current) return;
    const registry = embedRef.current;
    if (registry && !printAllowed(registry)) {
      dispatch({ type: 'DOCUMENT_FAILED', error: 'print.forbidden' });
      return;
    }
    const abort = new AbortController();
    printAbort.current = abort;
    printUndo.current?.();
    printUndo.current = null;
    let reading: RemoteDocument | null = null;
    try {
      const bytes = await currentFileBytes();
      if (!bytes) return;
      reading = await client.open(bytes, passwordRef.current);
      // Pages are drawn as a screen shows them; what is meant for paper alone is put on them first.
      await reading.call('pages.for_paper', {});
      setPrinting({ done: 0, total: reading.pageCount });
      const pages = await drawPages(reading, (done, total) => setPrinting({ done, total }), abort.signal);
      const undo = await mountSheet(pages);
      printUndo.current = undo;
      // The sheet goes when printing is over: the dialog closed, printed or not.
      window.addEventListener(
        'afterprint',
        () => {
          if (printUndo.current !== undo) return;
          undo();
          printUndo.current = null;
        },
        { once: true },
      );
      setPrinting(null);
      if (isTauriHost()) await printWebview();
      else window.print();
    } catch (error) {
      if ((error as Error)?.name !== 'AbortError') dispatch({ type: 'DOCUMENT_FAILED', error: 'print.failed' });
    } finally {
      void reading?.free();
      printAbort.current = null;
      setPrinting(null);
    }
  }, [client, currentFileBytes]);

  const printFile = useCallback(async () => {
    if (printWay === 'pages') return printByPages();
    const bytes = await currentFileBytes();
    if (!bytes) return;
    try {
      await printPdf(bytes, passwordRef.current);
    } catch (error) {
      const forbidden = String(error).includes('E_PRINT_FORBIDDEN');
      dispatch({ type: 'DOCUMENT_FAILED', error: forbidden ? 'print.forbidden' : 'print.failed' });
    }
  }, [currentFileBytes, printWay, printByPages]);
  useEffect(() => {
    printFileRef.current = printFile;
  }, [printFile]);

  const viewCommand = useCallback(
    (command: ViewCommand) => {
      // Mid-switch neither engine holds the current file.
      if (stateRef.current.switching) return;
      // The desktop prints the file itself, or its pages laid out for print,
      // in the system's print dialog — from either view.
      if (command === 'print' && (isTauriHost() || printWay === 'pages')) {
        void printFile();
        return;
      }
      // One history, whichever tool is open and whichever engine has the file.
      if (command === 'undo' || command === 'redo') return void stepHistory(command);
      // The page grid has no zoom or find.
      if (stateRef.current.rightPane.activeTool === 'organize') return;
      const registry = embedRef.current;
      if (registry && embedShowingRef.current) {
        runCommand(registry, EMBED_COMMANDS[command]);
        return;
      }
      switch (command) {
        case 'zoom-in':
          return dispatch({ type: 'ZOOM_IN' });
        case 'zoom-out':
          return dispatch({ type: 'ZOOM_OUT' });
        case 'fit-page':
        case 'fit-width':
          return dispatch({ type: 'SET_ZOOM_MODE', mode: command });
        case 'actual-size':
          return dispatch({ type: 'SET_ZOOM', zoom: 1 });
        case 'find':
          return dispatch({ type: 'FIND_OPEN' });
        case 'sidebar':
          return dispatch({ type: 'TOGGLE_LEFT_PANE' });
        case 'print':
          // EmbedPDF prints; the menu offers Print only while it is on screen.
          return;
      }
    },
    [stepHistory, printFile, printWay],
  );

  // From state, not refs: whatever shows these (the toolbar, the macOS menu
  // bar) renders again when they change. Read from refs during render, the
  // sidebar button showed the state before the click that changed it.
  const { zoomMode } = state;
  const findOpen = state.find.open;
  const viewCommandOn = useCallback(
    (command: ViewCommand): boolean => {
      if (embedShowing) return command in embedToggles ? embedToggles[command as keyof ViewToggles] : false;
      if (command === 'fit-page' || command === 'fit-width') return zoomMode === command;
      if (command === 'sidebar') return leftOpen;
      if (command === 'find') return findOpen;
      return false;
    },
    [embedShowing, embedToggles, zoomMode, leftOpen, findOpen],
  );

  const goToPage = useCallback((page: number, behavior?: ScrollBehavior, place: PagePlace | null = null) => {
    const registry = embedRef.current;
    // EmbedPDF's view not attached yet: nothing can move. Saying the page
    // changed anyway would tell a waiting search hit it had arrived.
    if (embedShowingRef.current) {
      // The file is still coming on screen, and its opening zoom would put the
      // view back on page 1 (the box said 2, or went back to 1 by itself;
      // break-test, 2026-12-31): gone to as soon as that is set. Another page
      // asked for before the first is reached takes its place.
      const wanted = wantedHere();
      if (!registry || pagesHeld() || (wanted !== null && (wanted !== page || wantedPlace() !== place))) requestPage(page, true, place);
      else {
        pageGoneTo();
        scrollToPage(registry, page, behavior, place);
      }
    } else dispatch({ type: 'SCROLL_TO_PAGE', page });
  }, []);

  const pageInViewNow = useCallback((): PageInView | null => {
    if (embedShowingRef.current) return embedRef.current ? pageInView(embedRef.current) : null;
    const page = stateRef.current.currentPage;
    return warraqOwnsDocument(stateRef.current) ? { page, visible: [page] } : null;
  }, []);

  // The steps the view has of its own, while it shows the file, and those of
  // the document. While a change is on its way too: a step asked for then is
  // made after it (`stepHistory`).
  const canUndo = (embedShowing && embedHistory.canUndo) || canUndoStack(state.edit.stack);
  const canRedo = (embedShowing && embedHistory.canRedo) || canRedoStack(state.edit.stack);
  // EmbedPDF's own Undo and Redo — its keys, and the buttons on its toolbars — are these.
  useEffect(() => {
    if (!embed) return;
    // The first change of all is no step while it is still being written, and
    // the key pressed then was dropped: it is taken, and waits (`stepInView`).
    let asked = false;
    const beingWritten = () => {
      const id = capability<{ getActiveDocumentId(): string | null }>(embed, 'document-manager')?.getActiveDocumentId();
      const writes = viewWrites.current;
      if (!id || !writes || writes.pending() === 0 || !writes.touched(id)) return false;
      if (!asked) {
        asked = true;
        void writes.quiet(COMMIT_SETTLE_MS).then(() => {
          asked = false;
          if (embedRef.current === embed) recheckCommands(embed);
        });
      }
      return true;
    };
    ownHistoryCommands(embed, {
      can: (direction) =>
        (truth.viewBehind() ? undefined : formHistory(embed)?.[direction === 'undo' ? 'canUndo' : 'canRedo']()) === true ||
        (direction === 'undo' ? canUndoStack : canRedoStack)(stateRef.current.edit.stack) ||
        (direction === 'undo' && beingWritten()),
      step: (direction) => void stepHistory(direction),
    });
  }, [embed, truth, stepHistory]);
  useEffect(() => {
    if (embed) recheckCommands(embed);
  }, [embed, state.edit.stack]);
  // A browser prints through EmbedPDF while it is on screen; the desktop
  // prints the file (or its pages), from either view, once no switch is
  // under way and no print is being prepared.
  const printsItself = isTauriHost() ? nativePrint : printWay === 'pages';
  const canPrint = printsItself
    ? state.view === 'viewer' && state.document !== null && state.switching === null && printing === null
    : embedShowing;

  /** The file to write, and the generation it is the file of (`readDocument`). */
  const readForSave = useCallback(async (): Promise<ReadAt<Uint8Array<ArrayBuffer>> | null> => {
    const read = await readDocument(true);
    return read && { bytes: new Uint8Array(read.bytes), generation: read.generation };
  }, [readDocument]);
  const bytesForSave = useCallback(async () => (await readForSave())?.bytes ?? null, [readForSave]);

  // For the desktop's own check of a save (`state/openSaveCheck.ts`), which is set up above this.
  useEffect(() => {
    bytesForSaveRef.current = bytesForSave;
  }, [bytesForSave]);

  const claimSave = useCallback((target: SaveTarget | null) => setSaveTarget(target), [setSaveTarget]);

  /** The live tab's changes are saved: it shows as unchanged again. Only `markSaved` may say so. */
  const markLiveSaved = useCallback(() => {
    noteEmbedEdits({ ...embedEditsRef.current, saved: embedEditsRef.current.made });
    const live = activeTabRef.current;
    if (tabsRef.current.some((tab) => tab.key === live && tab.edited)) {
      commitTabs(
        tabsRef.current.map((tab) => (tab.key === live ? { ...tab, edited: false } : tab)),
        live,
      );
    }
  }, [commitTabs, noteEmbedEdits]);

  /**
   * After a save (Settings › History): the file as it was before goes to its
   * earlier versions, and the tab needs no recovery copy any more.
   */
  const afterSave = useCallback((bytes: Uint8Array<ArrayBuffer>, name: string, withoutIt: boolean) => {
    const tab = activeTabRef.current;
    const path = tabsRef.current.find((one) => one.key === tab)?.path;
    const before = savedBytesRef.current;
    // The same bytes, not another copy of them: a save hands over a buffer of its own (`readForSave`).
    savedBytesRef.current = bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
    // The save itself is done. An earlier version that could not be kept is
    // said: File › Earlier versions was simply shorter, with no word why.
    // Not one that still holds what was taken out for good (`savedWithoutIt`).
    if (withoutIt) {
      if (tab !== null) takenOutAt.current.delete(tab);
    } else if (before && tab !== null) {
      const now = savedBytesRef.current;
      void orReport('versionKeep', () => keepVersion({ tab, name, path, saved: before }, now), { again: true });
    }
    // Only drops a recovery copy that is no longer needed; one left behind is offered once and harms nothing.
    if (tab !== null) void noteSaved(tab, bytes).catch(onlyLogged('dropping the recovery copy after a save'));
  }, []);

  /**
   * The file of `generation`, tab `tab`'s, was written to `path` (none: it is
   * known by its name). True when something was taken out of it for good
   * since the save before. What the app keeps of the file from then goes:
   * File › Versions offered the words back one click away, and the Library
   * went on finding them (2027-01-01). Of this file alone: saved as a new
   * one, the original is as it was, and so are its versions.
   */
  const savedWithoutIt = useCallback(
    (tab: number | null, generation: number, bytes: Uint8Array<ArrayBuffer>, name: string, path: string | undefined): boolean => {
      const since = tab === null ? undefined : takenOutAt.current.get(tab);
      if (tab === null || since === undefined || since > generation) return false;
      // Before `afterSave` puts the new one in its place.
      const before = fileAsSaved(tab);
      const forget = async () => {
        const file: KeptFile = { tab, name, path, saved: await before };
        // What the AI wrote of a document is kept by its words, not by its file: all of it, and written again when asked.
        await Promise.all([forgetKept(file), keptOnDevice().clear(), path && (await import('../library/reread')).rereadInLibrary(client, path, bytes.slice().buffer)]);
      };
      const clear = () => void orReport('takenOut', forget, { again: true, retry: clear });
      clear();
      return true;
    },
    [client, fileAsSaved],
  );

  /**
   * The file of `generation` was written. "Edited" goes only if that is
   * still the document on screen, unchanged since it was read: a change made
   * while the file was being written (a slow drive, a save panel left open)
   * is not in it, and neither is another tab's document. True when nothing
   * is left to save.
   */
  const markSaved = useCallback(
    (generation: number): boolean => {
      if (!truth.still(generation)) return false;
      tellDocument({ type: 'DOCUMENT_SAVED' });
      dispatch({ type: 'TOOK_TOO_SAVED', tab: activeTabRef.current });
      markLiveSaved();
      return true;
    },
    [truth, tellDocument, markLiveSaved],
  );

  /**
   * Tab `key`'s document was written to `path`: it is that file from here on,
   * as in any other app. It went on being the original, so the next Save
   * offered the original's name, and accepting it wrote over the original
   * (break-test, 2026-12-31).
   */
  const becomeFile = useCallback(
    (key: number | null, { path, name }: { path: string; name: string }, size: number) => {
      const tab = tabsRef.current.find((one) => one.key === key);
      if (!tab || (tab.path === path && tab.name === name)) return;
      // Left for another tab while the panel was open: the file it keeps goes by its name and path too.
      const parked = tab.parked && keepNativePath(new File([tab.parked], name, { type: tab.parked.type }), path);
      commitTabs(
        tabsRef.current.map((one) => (one.key === key ? { ...one, name, path, parked } : one)),
        activeTabRef.current,
      );
      if (key === activeTabRef.current) dispatch({ type: 'DOCUMENT_RENAMED', name });
      if (getSettings().keepRecent) {
        setRecent(addRecent(name, Date.now(), size));
        rememberRecentPath(name, path);
      }
    },
    [commitTabs],
  );

  /** Saves the document in front; true once it was written (a cancelled save panel is not a failure, but not a save either). */
  const writeOut = useCallback(
    async (toDevice: boolean, turn: SaveTurn): Promise<boolean> => {
      let name = stateRef.current.document?.name;
      if (!documentRef.current || !name) return false;
      // The value still in its box is checked as if the box had been left.
      const checks = embedShowingRef.current ? formChecks.current : null;
      checks?.takeRefused();
      const backToBox = checks?.leaveBox();
      // Read before the file is written: a form with a required field left
      // empty is saved all the same, and the word after it says so.
      let unfilled: string[] = [];
      let refused: string | null = null;
      const saved = (key: TKey) =>
        dispatch(
          refused !== null
            ? { type: 'TOAST', key: 'forms.rejected.saved', params: { name: refused } }
            : unfilled.length > 0
            ? { type: 'TOAST', key: unfilled.length === 1 ? 'forms.required.one' : 'forms.required.many', params: { n: unfilled.length, name: unfilled[0] ?? '' } }
            : { type: 'TOAST', key },
        );
      try {
        const read = await readForSave();
        if (!read) return false;
        const { bytes, generation } = read;
        refused = checks?.takeRefused() ?? null;
        turn.took(generation);
        // Pressed again while a Save was under way, and that one dealt with the
        // file as it still is: it is not asked where to save a second time.
        if (turn.before && (turn.before.generation === generation || truth.still(turn.before.generation)) && refused === null) {
          backToBox?.();
          return turn.before.saved;
        }
        unfilled = embedShowingRef.current ? emptyRequiredFields(embedRef.current) : [];
        backToBox?.();
        // The tab it was read from: another may be chosen while it is written.
        const live = activeTabRef.current;
        const from = tabsRef.current.find((tab) => tab.key === live)?.path;
        let path = from;
        const target = toDevice ? null : saveTarget.current;
        if (target) {
          const outcome = await target.save(bytes, name);
          if (!outcome.saved) return false;
          forgetRecentThumbnail(name);
          const withoutIt = savedWithoutIt(live, generation, bytes, name, from);
          if (markSaved(generation)) afterSave(bytes, name, withoutIt);
          saved(outcome.toast);
          return true;
        }
        if (isTauriHost()) {
          // The panel opens beside the file, not in the last folder used
          // (Downloads, on the owner's PC). Cancelling it is not a failure.
          const drive = saveTarget.current;
          const written = await saveDocumentFile(bytes, besideFile(from, pdfFileName(name)));
          if (!written) return false;
          // A file that lives in a drive stays that one: this was a copy of it.
          if (!drive) {
            becomeFile(live, written, bytes.byteLength);
            ({ name, path } = written);
          }
        } else {
          downloadPdf(bytes, name);
        }
        // The saved file may not look like the picture the home screen kept of
        // it: a page gone, a password set, a redaction applied. Taken again
        // when the file is next opened (home/recentPicture.ts).
        forgetRecentThumbnail(name);
        // A copy on the device of a file that lives in a drive is not that file saved.
        if (!toDevice || !saveTarget.current) {
          const withoutIt = savedWithoutIt(live, generation, bytes, name, path);
          if (markSaved(generation)) afterSave(bytes, name, withoutIt);
        }
        saved('file.saved');
        return true;
      } catch (error) {
        // Nothing was written: the file could not be read as it is on screen.
        if (isNotCurrent(error)) {
          // Another document is on screen by now: the one not saved is named,
          // since it is not the one the person is looking at.
          if (wasReplaced(error)) dispatch({ type: 'DOCUMENT_FAILED', error: 'file.saveOvertaken', name });
          else dispatch({ type: 'DOCUMENT_FAILED', error: 'file.saveNotReady' });
          return false;
        }
        const tooLarge = String(error instanceof Error ? error.message : error).includes('E_SIGNED_TOO_LARGE');
        dispatch({ type: 'DOCUMENT_FAILED', error: tooLarge ? 'signatures.error.tooLarge' : 'file.saveFailed' });
        return false;
      }
    },
    [readForSave, markSaved, afterSave, becomeFile, savedWithoutIt, truth],
  );
  const [saveTurns] = useState(createSaveTurns);
  const save = useCallback(
    (toDevice: boolean): Promise<boolean> => {
      const tab = activeTabRef.current;
      const name = stateRef.current.document?.name;
      const pressed = truth.generation();
      return saveTurns(`${tab} ${toDevice ? 'device' : 'file'}`, async (turn) => {
        if (activeTabRef.current === tab) return writeOut(toDevice, turn);
        // Another tab came in front while this press waited for the Save before
        // it: that one's document is not this press's to write.
        if (turn.before && turn.before.generation >= pressed) return turn.before.saved;
        dispatch({ type: 'DOCUMENT_FAILED', error: 'file.saveOvertaken', name });
        return false;
      });
    },
    [saveTurns, writeOut, truth],
  );
  useEffect(() => {
    saveForClose.current = () => save(false);
  }, [save]);
  const saveDocument = useCallback(() => save(false), [save]);
  const saveToDevice = useCallback(() => save(true), [save]);

  const onFileInput = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files ? [...event.target.files] : [];
    const purpose = inputPurpose.current;
    // Back to Open's picker, whatever this one was for.
    inputPurpose.current = 'open';
    event.target.accept = 'application/pdf,.pdf';
    event.target.multiple = false;
    event.target.value = '';
    if (files.length === 0) return;
    if (purpose === 'create') startCreate(files);
    else void openFiles(files);
  };

  const liveEdited =
    document !== null && (hasUnsavedEdits(state) || embedDirty || tabs.some((tab) => tab.key === activeTab && tab.edited));

  const services = useMemo<AppServices>(
    () => ({
      client,
      document,
      documentBytes,
      fileBytes: layerOwn ?? documentBytes,
      documentPassword,
      recent,
      openFile,
      openedFile,
      unlockFile,
      cancelUnlock,
      openFiles,
      dropFiles,
      takeCombineDrop,
      startCreate,
      takeCreateFiles,
      takeCreatePage,
      claimDrops,
      dropLabel,
      dropClaimed: dropLabel !== 'drop.overlay',
      closeDocument,
      liveEdited,
      closeQuestion,
      answerClose,
      tabs,
      activeTab,
      activateTab,
      closeTab,
      unsavedNow,
      tabBytes,
      groups,
      groupTabs,
      addTabToGroup,
      removeTabFromGroup,
      ungroup,
      updateGroup,
      closeGroup,
      moveTab,
      copyPagesToTab,
      requestOpenFile,
      openRecent,
      requestCreateFiles,
      attachEmbed,
      attachFormChecks,
      embedRegistry: embed,
      embedOpened,
      embedSettled,
      embedLoaded,
      viewFailed,
      runEmbedCommand,
      embedShowing,
      viewCommand,
      viewCommandOn,
      canUndo,
      canRedo,
      canPrint,
      printing,
      cancelPrint,
      goToPage,
      pageInView: pageInViewNow,
      organizePages,
      extractPages,
      insertPagesFromFile,
      splitDocument,
      currentFileBytes,
      fileBytesForChange,
      replaceFile,
      pendingRedactions,
      markForRedaction,
      readFile,
      layersShown,
      showLayers,
      keepLayerVisibility,
      resetLayers,
      combineFiles,
      compressFile,
      saveCopy,
      recognizeText,
      saveReport,
      tellOpen,
      transformFile,
      clearRecent,
      removeRecent,
      replacePageFromFile,
      commitParagraph,
      rememberFileChange,
      stillOpen,
      changeInTurn,
      pageRevision,
      addText,
      undoEdit,
      redoEdit,
      saveDocument,
      saveToDevice,
      bytesForSave,
      readForSave,
      documentGeneration: truth.generation,
      takenOutUnsaved,
      fileAsSaved,
      markSaved,
      claimSave,
      saveClaim,
    }),
    [
      client,
      document,
      documentBytes,
      layerOwn,
      documentPassword,
      recent,
      openFile,
      openedFile,
      unlockFile,
      cancelUnlock,
      openFiles,
      dropFiles,
      takeCombineDrop,
      startCreate,
      takeCreateFiles,
      takeCreatePage,
      claimDrops,
      dropLabel,
      closeDocument,
      liveEdited,
      closeQuestion,
      answerClose,
      tabs,
      activeTab,
      activateTab,
      closeTab,
      unsavedNow,
      tabBytes,
      groups,
      groupTabs,
      addTabToGroup,
      removeTabFromGroup,
      ungroup,
      updateGroup,
      closeGroup,
      moveTab,
      copyPagesToTab,
      requestOpenFile,
      openRecent,
      requestCreateFiles,
      attachEmbed,
      attachFormChecks,
      embed,
      embedOpened,
      embedSettled,
      embedLoaded,
      viewFailed,
      runEmbedCommand,
      embedShowing,
      viewCommand,
      viewCommandOn,
      canUndo,
      canRedo,
      canPrint,
      printing,
      cancelPrint,
      goToPage,
      pageInViewNow,
      organizePages,
      extractPages,
      insertPagesFromFile,
      splitDocument,
      currentFileBytes,
      fileBytesForChange,
      replaceFile,
      pendingRedactions,
      markForRedaction,
      readFile,
      layersShown,
      showLayers,
      keepLayerVisibility,
      resetLayers,
      combineFiles,
      compressFile,
      saveCopy,
      recognizeText,
      saveReport,
      tellOpen,
      transformFile,
      clearRecent,
      removeRecent,
      replacePageFromFile,
      commitParagraph,
      rememberFileChange,
      stillOpen,
      changeInTurn,
      pageRevision,
      addText,
      undoEdit,
      redoEdit,
      saveDocument,
      saveToDevice,
      bytesForSave,
      readForSave,
      truth,
      takenOutUnsaved,
      fileAsSaved,
      markSaved,
      claimSave,
      saveClaim,
    ],
  );

  return (
    <StateContext.Provider value={state}>
      <DispatchContext.Provider value={dispatch as Dispatch<AppAction>}>
        <ServicesContext.Provider value={services}>
          {children}
          {/* Hidden picker behind File → Open and Ctrl/Cmd+O. */}
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={onFileInput}
          />
        </ServicesContext.Provider>
      </DispatchContext.Provider>
    </StateContext.Provider>
  );
}

function useRequired<T>(context: React.Context<T | null>, name: string): T {
  const value = useContext(context);
  if (value === null) throw new Error(`${name} must be used inside <AppProvider>`);
  return value;
}

export function useAppState(): AppState {
  return useRequired(StateContext, 'useAppState');
}

export function useAppDispatch(): Dispatch<AppAction> {
  return useRequired(DispatchContext, 'useAppDispatch');
}

export function useServices(): AppServices {
  return useRequired(ServicesContext, 'useServices');
}
