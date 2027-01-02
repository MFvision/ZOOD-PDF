import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  Check,
  ClipboardPaste,
  Copy,
  FileSpreadsheet,
  FileText,
  FileType,
  FolderInput,
  FolderOpen,
  Globe,
  History,
  Keyboard,
  Loader,
  MessageSquareText,
  Mic,
  MousePointerClick,
  PenLine,
  Play,
  Presentation,
  RotateCcw,
  Search,
  Send,
  SkipForward,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import '../styles/tokens.css';
import '../styles/looks.css';
import '../styles/looks/premium.css';
import '../styles/appearance.css';
import '../styles/fonts.css';
import './ask.css';
import { searchLibrary } from '../ai/chat/library';
import { machineMemoryGiB } from '../ai/device/useDeviceModel';
import type { DeviceModel } from '../ai/device/models';
import { answerFor, askedDetail, keptFromModels, lessonFromTalk, saidDetail, withLessons } from '../ai/profile/learn';
import { loadWallet, saveWallet, UNREADABLE } from '../ai/profile/walletState';
import { targetWords, valueOf } from '../ai/profile/wallet';
import type { Target, WalletProfile } from '../ai/profile/wallet';
import { getSharedCoreClient } from '../core/client';
import { onlyLogged } from '../core/failures';
import { announceReady, invokeHost, isTauriHost, onHostEvent, openExternalUrl, saveDeck, sortVoice, uiLog } from '../core/host-tauri';
import { I18nProvider } from '../i18n/I18nProvider';
import { useI18n } from '../i18n/useT';
import { translate } from '../i18n/messages';
import type { TKey } from '../i18n/messages';
import { prefersReducedMotion } from '../components/useReducedMotion';
import { useChosenLook } from '../settings/SettingsEffects';
import { readJson, writeJson } from '../state/preferences';
import {
  anotherDraft,
  draftGrammar,
  draftSystemPrompt,
  draftUserMessage,
  lookupWords,
  readDraft,
  speaksAsAssistant,
  unprovenDetails,
  unprovenMoney,
  todayWords,
  answerThisToo,
  answersItNow,
  detailLeftOut,
  fitWindowText,
  notToThemselves,
  replyFault,
  replyTurn,
  takesTheirPromise,
  languageToReplyIn,
} from './draft';
import type { Draft, DocumentLine } from './draft';
import { recall } from './memory';
import {
  ending,
  explainPrompt,
  MAX_STEPS,
  near,
  nextStepPrompt,
  partsGrammar,
  readingTime,
  readNextStep,
  readParts,
  risky,
  stepGrammar,
} from './guide';
import type { GuideMode, Step } from './guide';
import {
  asksFirst,
  bookEnding,
  bookOptions,
  controlNamed,
  controlNamedAlone,
  controlOptions,
  intentOf,
  partsOf,
  stepFor,
  stepOf,
  stepWords,
} from './book';
import type { BookEntry, BookStep, Control, Intent } from './book';
import { settingAsked, settingFirst, settingsPageAsked, settingWords, unknownSetting } from './settingsBook';
import type { SettingAsk } from './settingsBook';
import { answerFile, answerTitle } from './answerFile';
import { AnswerText } from './AnswerText';
import { PAGES_READ, cellText, markdownTable, researchAsked, researchMessages, researchQuery, sourceLines } from './research';
import type { WebHit, WebPage } from './research';
import { LARGE_CONTEXT, SAFE_CHARS_PER_TOKEN, SMALL_CONTEXT, contextTokensFor, materialTokensFor, replyTokensFor } from '../ai/device/context';
import type { AnswerFileKind } from './answerFile';
import { asksAGeneralQuestion, asksForText, asksAboutWords, asksTheWorld, asksToReadOut, pointsHere } from './content';
import { aCommandMayDoIt, asksOfAnother, asksOfThePage, asksSomethingElse, saidInPassing } from './elsewhere';
import { asksForASetting, oneWithAReason, withoutReason } from './reason';
import { arabicShare, languageAsked, translationAsked, writtenInAnother, wrongLanguage } from './tongue';
import { asksForReply, asksToFind, asksToSayTo, notForATool, ordersIt } from './orders';
import { asksToSee, leftToThePerson, takesAway } from './losing';
import { getSettings } from '../state/settings';
import { ASKS_FIRST, keysOf, shortcutAsked } from './shortcuts';
import { namesIt, pickByWords, sayChoices } from './choices';
import { FOLLOW_UP_MS, answerLanguages, asksBack, historyMessages, isClearYes, isNo, isYes, offeredUrl, readAgainAs, safeSite, settledAnswer, siteAsked, siteName, stillFresh } from './followUp';
import { habitRefused, refusal, settingRefused } from './negation';
import type { LastTurn } from './followUp';
import { DECK_LOOKS, DECK_SIZES, canvasMeasure, deckAsked, deckFile, deckGrammar, deckPrompt, deckRequest, deckTopic, drawBackground, readDeck } from './deck';
import type { DeckLook } from './deck';
import type { Shortcut } from './shortcuts';
import { fuzzyOffers, fuzzyPick } from './fuzzy';
import type { Picked } from './fuzzy';
import { decisionGrammar, languageOf, readDecision, systemPrompt } from './plan';
import { PLANNER_PROMPT, arrange, asksToBeReminded, startsAsAReminder, factOf, mightHoldSeveral, toolCommand, toolsNamed, planGrammar, plannerTurn, readPlan, settle } from './agent';
import { ANSWER_PROMPT, FEELING_PROMPT, letterPrompt, onlyAFeeling, saysAFeeling, tellsTheDate, translatorPrompt, answerDecision, answerTurn, cleanAnswer, plainHistory, retryLine, summaryOfScreenOnly } from './answer';
import type { Step as PlanStep } from './agent';
import { addTurnFile, keepFact, keepTurn, memoryNotes, readJournal } from './journal';
import {
  answerFault,
  answerVerdict,
  bestPick,
  bestPickGrammar,
  bestPickMessages,
  clock,
  factVerdict,
  fileVerdict,
  answered,
  nothingWritten,
  opensWithTheRequest,
  withoutStrayDash,
  onlyAnswered,
  researchVerdict,
  rowNames,
  saysItDid,
  tallyWords,
  tieRows,
  toolVerdict,
  withBestPick,
  withoutExamples,
} from './checks';
import { IN_SETTINGS, problemWords } from './problems';
import type { Problem } from './problems';
import type { MadeCheck, MadeFile, StepEnd, ToolDone, Verdict } from './checks';
import {
  ANSWER_MS,
  BEST_PICK_MS,
  DECISION_MS,
  GRACE_MS,
  LIMIT_MS,
  MINUTE,
  PERSON_MS,
  PLAN_MS,
  RETRY_NEEDS_MS,
  SLIDES_MS,
  SPEECH_WAITS_MS,
  STEP_STAYS_MS,
  WRITE_UP_MS,
  callLimit,
  filesForTool,
  materialFor,
  secondTry,
  timeLeft,
  turnSteps,
} from './run';
import type { StepResult } from './run';
import { findQuickTool } from '../quick/plan';
import type { AskTool, Decision, Moment } from './plan';
import { QUIET_AFTER_START_MS, pushLevel, quietEnough, watchQuiet } from './listen';
import {
  CERTAIN,
  SURE,
  QUICK_OPTIONS,
  QUICK_QUESTION,
  decide,
  isQuick,
  optionLabel,
  quickDecision,
  quickReady,
  readQuick,
  tidyChoice,
  tidyNames,
  warmQuick,
} from './quick';
import type { QuickKey, TidyPreview } from './quick';
import type { QuietWatch } from './listen';
import { readWindow, warmUp } from './read';
import { asksOfAPaper, asksOfTheWorld, asksWhatItSays } from './chosenFile';
import { aboutSize, sizeAnswer, sizeAsked, withSizes } from './fileSize';
import type { SizedFile } from './fileSize';
import { chosenBrain, configureAsk, followStruck, onMac, readAskPreferences, readyBrain, readyEar, struckToTell, tapKeyLabel, upgradeBrain, isLighter, writerFor } from './settings';
import { isolate } from '../signatures/model';
import { readStyle } from './style';
import { shouldTalk, stopSpeaking, talk } from './voice';

/** True in Ask ZOOD's island window. */
export function isAskWindow(): boolean {
  if (!isTauriHost()) return false;
  try {
    return new URLSearchParams(globalThis.location?.search ?? '').has('ask');
  } catch {
    return false;
  }
}

/** Terminals and consoles, by their app names: a line pasted there runs. */
/** How long a window may take to list its buttons before the picture is used instead. */
const CONTROLS_WAIT_MS = 2500;
/** Fewer buttons than this, and the window is asked once more: a browser lists its page late. */
const FEW_CONTROLS = 8;
/** At most this much of an answer is said aloud: the rest stays on the card to read. */
const SPOKEN_MOST = 2400;
const TERMINAL = /\b(?:terminal|iterm2?|powershell|pwsh|cmd|command prompt|conhost|windowsterminal|warp|alacritty|kitty|wezterm|ghostty|putty)\b/i;

/** The quick tools' names, as the island says them. */

const TOOL_NAME: Record<AskTool, TKey> = {
  compress: 'quick.tool.compress',
  word: 'quick.tool.word',
  excel: 'quick.tool.excel',
  powerpoint: 'quick.tool.powerpoint',
  text: 'quick.tool.text',
  images: 'quick.tool.images',
  ocr: 'quick.tool.ocr',
  combine: 'quick.tool.combine',
  protect: 'quick.tool.protect',
  unlock: 'quick.tool.unlock',
  rotate: 'quick.tool.rotate',
  extract: 'quick.tool.extract',
  split: 'quick.tool.split',
  resize: 'quick.tool.resize',
  numbers: 'quick.tool.numbers',
  watermark: 'quick.tool.watermark',
  sign: 'quick.tool.sign',
  topdf: 'quick.tool.topdf',
};

interface Hit {
  key: string;
  name: string;
  page: number;
  text: string;
}

/** What the host knows of the moment of asking. */
interface HostMoment {
  files: string[];
  screen: boolean;
  app: string;
  title: string;
  readable: boolean;
  /** ZOOD PDF itself was in front. */
  ours: boolean;
}

/** The host's moment, with what an older host or a voice question leaves out filled in. */
function momentOf(raw: unknown): HostMoment {
  const value = (raw ?? {}) as Partial<HostMoment>;
  return {
    files: Array.isArray(value.files) ? value.files : [],
    screen: value.screen === true,
    app: typeof value.app === 'string' ? value.app : '',
    title: typeof value.title === 'string' ? value.title : '',
    readable: value.readable === true,
    ours: value.ours === true,
  };
}

/**
 * Where a guide is: waiting for the person's click (Show me), looking at
 * the screen again, clicking (Do it for me), asking before a step that
 * sends, deletes, pays or signs, stopped because the mouse moved, or
 * saying a part (Explain this).
 */
type GuideWait = 'click' | 'looking' | 'busy' | 'confirm' | 'paused' | 'telling';

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** How long Show me waits for one click before it stops. */
const CLICK_WAITS_MS = 5 * 60_000;

/**
 * A request as the list the island shows and works through: its steps, the
 * one being done, how each ended and why (`checks.ts`), and what each left
 * behind (`run.ts`). A request that is one thing is a list of one line
 * (`solo`).
 */
interface PlanRun {
  /** The whole message. */
  words: string;
  steps: PlanStep[];
  at: number;
  spoken: boolean;
  /** What the steps before did, said in a line each, for the model that does a later one. */
  done: string[];
  /** What the steps left to read, in order: what a file is made from, and what the last card shows again. */
  results: StepResult[];
  ends: (StepEnd | undefined)[];
  /** The few words beside each step's mark: the proof of a tick, the reason of a cross. */
  notes: string[];
  /** The files each step made. */
  files: MadeFile[][];
  /** The last step whose end was noted (each is noted once). */
  noted: number;
  /** The moment the request was made in: the files selected, the window in front. */
  moment: HostMoment;
  /** One thing asked, not planned into steps. */
  solo: boolean;
  /** One thing asked that is still being read: what it is is not known yet. */
  reading: boolean;
  /** When the step being done began (or began to wait for the person), and the longest it may take from then. */
  stepAt: number;
  limitMs: number;
  /** What the step waits on the person for (`waitsOn`); '' while ZOOD works. */
  waits: string;
  /** When the step was told to stop. */
  stopAt: number;
  /** The time the request is kept in History under, once it has ended. */
  keptAt: number;
}

/** The list as the island shows it. */
interface PlanView {
  words: string;
  steps: PlanStep[];
  at: number;
  ends: (StepEnd | undefined)[];
  notes: string[];
  files: MadeFile[][];
  results: StepResult[];
  solo: boolean;
  reading: boolean;
  stepAt: number;
  limitMs: number;
  waits: string;
}

const viewOf = (run: PlanRun, at = run.at): PlanView => ({
  words: run.words,
  steps: [...run.steps],
  at,
  ends: [...run.ends],
  notes: [...run.notes],
  files: run.files.map((made) => [...(made ?? [])]),
  results: [...run.results],
  solo: run.solo,
  reading: run.reading,
  stepAt: run.stepAt,
  limitMs: run.limitMs,
  waits: run.waits,
});

/**
 * What the island waits on the person for, as a mark that changes with each
 * thing waited for (the step's clock starts again with it); '' while ZOOD
 * works. A form being filled in changes its mark with every key.
 */
function waitsOn(phase: Phase): string {
  switch (phase.kind) {
    case 'confirm':
    case 'choose':
    case 'pick':
      return phase.kind;
    case 'tidy':
      return phase.working ? '' : 'tidy';
    case 'deck':
      return phase.working ? '' : `deck:${phase.topic.length}:${phase.notes.length}:${phase.size}:${phase.look}`;
    case 'guide':
      return `guide:${phase.step}:${phase.wait}`;
    default:
      return '';
  }
}

/** What the engine gives back: the words, and whether it stopped at its length or at its time limit (`ai.rs`). */
interface Thought {
  text: string;
  cutOff?: boolean;
  timedOut?: boolean;
}

/** How a step ended as its lane found it, with what it left to read. */
type Outcome = Verdict & { result?: string };

/** No moment: a request of one thing gets its own from the host. */
const NO_MOMENT: HostMoment = { files: [], screen: false, app: '', title: '', readable: false, ours: false };

/** A step's lane is done with it: its result is on the island. */
function stepEnded(phase: Phase): boolean {
  return (
    phase.kind === 'said' ||
    phase.kind === 'found' ||
    phase.kind === 'tidied' ||
    phase.kind === 'placed' ||
    phase.kind === 'decked' ||
    phase.kind === 'problem'
  );
}

/** What a step did, in one line, for the model that does a later one. */
function endedLine(phase: Phase): string {
  if (phase.kind === 'said' || phase.kind === 'found') return (phase.decision.say || phase.decision.text).replace(/\s+/g, ' ').slice(0, 300);
  if (phase.kind === 'tidied' || phase.kind === 'placed' || phase.kind === 'decked') return phase.say;
  return '';
}

/** An answer or a search a step ended with, whole: what a file can be made from. */
function resultOf(phase: Phase): string {
  if (phase.kind !== 'said' || phase.decision.act !== 'answer' || !phase.decision.text) return '';
  return [phase.decision.say, phase.decision.text].filter(Boolean).join('\n\n');
}

/** Apps whose windows hold nothing a question could be about: a list of files, settings, a song. */
const NOTHING_TO_READ = /\b(?:finder|explorer|desktop|(?:system )?settings|calculator|spotify|music|program manager)\b/i;

/** Whether something that can be read is open in front: a document, a page, an email. */
function inFront(moment: HostMoment): boolean {
  return (moment.app !== '' || moment.title !== '') && !NOTHING_TO_READ.test(moment.app || moment.title);
}

/** A file's name without its folders. */
function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** Why a draft waits, by what it waits for; the two with details in their words are said where they are shown. */
const HELD_WORDS = { library: 'ask.heldLibrary', terminal: 'ask.heldTerminal', assistant: 'ask.heldAssistant', order: 'ask.heldOrder', notArabic: 'ask.heldNotArabic', notEnglish: 'ask.heldNotEnglish', echo: 'ask.heldEcho' } as const;

type Phase =
  | { kind: 'idle' }
  | { kind: 'listening'; screen: boolean; tapped: boolean }
  | { kind: 'short'; tapped: boolean }
  | { kind: 'hearing' }
  | { kind: 'typing' }
  | { kind: 'reading' }
  | { kind: 'drafting'; app: string }
  | { kind: 'thinking'; words: string; screen: boolean }
  /** An answer being written: its words so far. */
  | { kind: 'answering'; words: string; text: string }
  | { kind: 'researching'; words: string; step: 'search' | 'read' | 'write'; count: number }
  /** A quick tool at work for the request, or its window waiting for the person's choice (`waits`). */
  | { kind: 'tooling'; words: string; tool: AskTool; count: number; waits: boolean }
  | {
      kind: 'confirm';
      words: string;
      decision: Decision;
      profile: WalletProfile | null;
      files: number;
    }
  | { kind: 'found'; words: string; decision: Decision; hits: Hit[] }
  /** `wrote`: what the model wrote and is not so (it said it did what was asked), behind a button below the truth. */
  | { kind: 'said'; words: string; decision: Decision; wrote?: string }
  | { kind: 'choose'; words: string; keys: [QuickKey, QuickKey]; spoken: boolean }
  /** No command or setting clearly named: the few it could be, to choose from (`fuzzy.ts`). */
  | { kind: 'pick'; words: string; offers: Picked[]; spoken: boolean }
  | { kind: 'tidy'; words: string; preview: TidyPreview; working: boolean }
  | { kind: 'tidied'; words: string; say: string; undo: boolean }
  /**
   * A draft pasted where the cursor was; `held`: not pasted yet, shown first (it quotes the Library, the
   * window is a terminal, it names amounts, `unsure`, that nothing the model was given holds, it
   * speaks to the person as an assistant where their own message was wanted, something was to be
   * done, not written: `order`, or it came out in another language than it was asked for in).
   */
  | {
      kind: 'placed';
      words: string;
      say: string;
      text: string;
      app: string;
      held?: 'library' | 'terminal' | 'figures' | 'details' | 'assistant' | 'order' | 'notArabic' | 'notEnglish' | 'echo';
      unsure?: string;
      /** What the window asks the person for and the reply leaves out (`detailLeftOut`). */
      missing?: string;
    }
  | { kind: 'ideas'; draft: Draft }
  | {
      kind: 'guide';
      mode: GuideMode;
      words: string;
      say: string;
      /** The step, from 1; for an explanation, the part and how many there are. */
      step: number;
      of: number;
      wait: GuideWait;
      /** What it takes away, said before the yes (`losing.ts`). */
      away?: string;
      /** Do it for me was asked outside ZOOD PDF: it only points there. */
      onlyPoints: boolean;
    }
  /** "Make me a presentation": its few questions, then the slides being written (`deck.ts`). */
  | {
      kind: 'deck';
      words: string;
      topic: string;
      notes: string;
      size: (typeof DECK_SIZES)[number];
      look: DeckLook;
      working: boolean;
      /** The answer the slides are made from, when an answer asked for them. */
      source?: string;
    }
  | { kind: 'decked'; words: string; say: string; file?: MadeFile }
  | ({ kind: 'problem' } & Problem);

/** Something is being done or written: what Esc in the app in front stops. An answer, a question and a list to read are not. */
const WORKING: ReadonlySet<Phase['kind']> = new Set<Phase['kind']>(['listening', 'hearing', 'reading', 'drafting', 'thinking', 'answering', 'researching', 'tooling', 'guide']);
const isWorking = (phase: Phase): boolean => WORKING.has(phase.kind) || ((phase.kind === 'deck' || phase.kind === 'tidy') && phase.working);

/** How long an answer stays once said, and a list or a question waits. */
const SAID_STAYS_MS = 9000;
/** The site an answer that asks back is about: what its Yes button opens. */
function offeredSite(words: string, decision: Decision): string | null {
  if (decision.query.startsWith(SITE_OPENED)) return null;
  return offeredUrl(words, decision.say, decision.text);
}

/** Marks an answer that opened a site, so a "yes" after it does not open it again. */
const SITE_OPENED = 'site:';

/** The screen's notch, in points (`src-tauri/src/ask/notch.rs`). */
interface Notch {
  width: number;
  height: number;
}

/**
 * The notch the island last sat under, kept between runs of the app: under a
 * notch the island is the notch's black on the look's dark side, and the
 * host's answer comes a moment after the first frame, so the first request
 * is drawn from what was true the last time.
 */
const NOTCH_KEY = 'warraq.ask.notch';

function lastNotch(): Notch | null {
  const kept = readJson<unknown>(NOTCH_KEY, null);
  if (typeof kept !== 'object' || kept === null) return null;
  const { width, height } = kept as Partial<Notch>;
  const sound = (size: unknown): size is number => typeof size === 'number' && Number.isFinite(size) && size > 0 && size < 1000;
  return sound(width) && sound(height) ? { width, height } : null;
}

function keepNotch(found: Notch | null): Notch | null {
  const kept = lastNotch();
  // Written only when it changed: every write wakes the app's other windows.
  if (kept?.width !== found?.width || kept?.height !== found?.height) writeJson(NOTCH_KEY, found);
  return found;
}
const WAITS_MS = 25000;
const SHORT_STAYS_MS = 2600;
/** How long the island takes to go back into the notch. */
const LEAVE_MS = 200;
/** A draft's note stays long enough to press Write it again. */
const PLACED_STAYS_MS = 14000;
/** How long typing waits for the first key before the box goes. */
const TYPING_WAITS_MS = 60000;

let asked = 0;

/** A lane's request has gone: closed, or a new one begun. It ends there, and says nothing. */
class Gone extends Error {}

/**
 * Ask ZOOD's island: a small card at the top of the screen — while it
 * listens (from one tap until the next, or while the keys are held) and
 * after, after a double tap of the tap key, or with a box to type in.
 * Listening, it draws the voice as a moving line, stops by itself once the
 * person goes quiet after a tap, and offers Done and Type instead.
 * It shows what was heard or typed, the answer, and when there is something
 * to do, what it will be with Do it and Cancel. A double tap's reply is
 * pasted straight away (it is never sent) and the island says where, with
 * Write it again. The window is never focused but to type in (the host
 * makes it so), so the app the person was in keeps the keyboard and the
 * cursor where text is put.
 */
function Island() {
  const { t, lang: uiLang } = useI18n();
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [level, setLevel] = useState(0);
  const [bars, setBars] = useState<number[]>([]);
  /** After a tap: when the person has gone quiet. Null while the keys are held. */
  const quiet = useRef<QuietWatch | null>(null);
  /** The microphone is open for the request on the island: only then are the words it heard taken. */
  const listening = useRef(false);
  /** The last listening began with a tap. */
  const lastTapped = useRef(false);
  /** The screen's notch, in points, for the island to grow out of; null where it draws its own. */
  const [notch, setNotch] = useState<Notch | null>(lastNotch);
  /** Moved to the bottom of the screen, out of the way of the step the pointer shows. */
  const [aside, setAside] = useState(false);
  /** Shrinking back into the notch before the window goes. */
  const [leaving, setLeaving] = useState(false);
  const leaveTimer = useRef(0);
  const [typed, setTyped] = useState('');
  const [copied, setCopied] = useState(false);
  /** An answer being kept as a file. */
  const [making, setMaking] = useState<AnswerFileKind | null>(null);
  /** An answer is being read out from its Read button. */
  const [readingOut, setReadingOut] = useState(false);
  const card = useRef<HTMLDivElement | null>(null);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const request = useRef<string | null>(null);
  /** The last answer, so "yes" or "and in summer?" right after it answers it (`followUp.ts`). */
  const lastTurn = useRef<LastTurn | null>(null);
  /** What was last said of a chosen file that nobody has read: "when does it end?" after it is of that file still. */
  const unreadSaid = useRef('');
  /** The names of the files chosen for this request that nobody has read: every answer written beside them says so. */
  const notRead = useRef<readonly string[]>([]);
  /** A question was answered as the world's with something to read in front, which was not looked at. */
  const notLooked = useRef(false);
  /** A request split into steps, done one after another (`agent.ts`). */
  const plan = useRef<PlanRun | null>(null);
  const [planView, setPlanView] = useState<PlanView | null>(null);
  /** The answer a plan ended on: remembered with the plan, as one conversation. */
  const planEnd = useRef<Phase | null>(null);
  /** The list that has just ended, while its last card is shown. */
  const lastRun = useRef<PlanRun | null>(null);
  /** The time the last request was kept in History under: a file made later from its answer is added to it. */
  const lastKept = useRef<number | null>(null);
  /** How the step being done ended, as its lane found it (`checks.ts`): set right before its result is shown, read once. */
  const verdict = useRef<Outcome | null>(null);
  /** Whether the host has done something for the step being done: what a tick with no other proof stands for. */
  const acted = useRef(false);
  /** The step being done is to stop: the person skipped it, or its time is up. */
  const skipping = useRef<'person' | 'time' | null>(null);
  /** Counts the requests begun and dropped here: a lane whose request has gone says nothing more. */
  const era = useRef(0);
  /**
   * The number of the last thing the host was asked to do. From the time the page opened, so the host,
   * which is told up to which number to stop (`ask/still.rs`), never sees one twice.
   */
  const acts = useRef(Date.now());
  /** What a model wrote and is not so, while it is read all the same. */
  const [wroteShown, setWroteShown] = useState<string | null>(null);
  /** How many of those are under way in the host. */
  const [acting, setActing] = useState(0);
  /** Counts the times the person called: each has an app of its own in front. */
  const [called, setCalled] = useState(0);
  /** Closed, until the person calls Ask ZOOD again: nothing is begun meanwhile, not even by a press on the card as it leaves. */
  const shut = useRef(true);
  /** The quick tool a step waits on: its ticket, and what ends the wait. */
  const toolWait = useRef<{ ticket: number; resolve: (report: ToolDone | null) => void } | null>(null);
  /** A quick tool's report that came before its step began to wait for it. */
  const toolEarly = useRef<ToolDone | null>(null);
  /** What is being said: a step's result is heard out before the next step starts. */
  const speech = useRef<Promise<void>>(Promise.resolve());
  /** The step was told to stop and has not let go yet. */
  const [stopping, setStopping] = useState(false);
  /** The step whose result the last card shows again; null for the newest, -1 for none. */
  const [shownAt, setShownAt] = useState<number | null>(null);
  /** The time, each second while a step works: its clock. */
  const [now, setNow] = useState(() => Date.now());
  /** Said once: the lighter model has taken over on this computer (`settings.ts`). */
  const [struckNotice, setStruckNotice] = useState(false);
  /** A made file that could not be opened any more, by its path. */
  const [goneFile, setGoneFile] = useState<string | null>(null);
  /** History was pressed and could not be opened. */
  const [historyFailed, setHistoryFailed] = useState(false);
  /** The tapped window's words, read once per moment. */
  const windowText = useRef<Promise<string> | null>(null);
  /** The draft before, when "Write it again" asked for another: the text written next is asked for in other words. */
  const another = useRef('');
  /** The buttons of the window in front, as read for one request. */
  const controlsRead = useRef<{ asked: number; at: number; list: Control[] } | null>(null);
  /** Counts the guides begun: a guide whose turn has passed stops. */
  const guideTurn = useRef(0);
  /** A guide, a setting or a command is under way. */
  const guiding = useRef(false);
  /** What the guide waits for: the person's Next, Go on or Stop, or their click. */
  const waiter = useRef<((choice: 'next' | 'stop') => void) | null>(null);
  /** The step on the screen, 0..1, that a click near counts as done. */
  const target = useRef<{ x: number; y: number } | null>(null);

  /**
   * A question on the card ("Should I do it?"), kept while the person is
   * answering it with the keys instead of the button: held or tapped to say
   * "yes", or to type it. Their next words answer it: a yes goes on with what
   * was asked, anything else lets go of it (`answersHeld`). Until 0.4.46 the
   * keys ended the question, and the "yes" became a request about nothing.
   */
  const held = useRef<{ phase: Phase; at: number } | null>(null);

  const waitFor = (atMost = 0) =>
    new Promise<'next' | 'stop'>((resolve) => {
      waiter.current = resolve;
      if (atMost) window.setTimeout(() => resolve('stop'), atMost);
    });
  const answer = (choice: 'next' | 'stop') => {
    const resolve = waiter.current;
    waiter.current = null;
    resolve?.(choice);
  };
  /** Begins a guide, a setting or a command, and ends the one before; answers whether it is still the one going on. */
  const beginGuide = (): (() => boolean) => {
    endGuide();
    const turn = (guideTurn.current += 1);
    const mine = era.current;
    guiding.current = true;
    return () => guideTurn.current === turn && era.current === mine;
  };
  /**
   * Ends a guide, if one is running: the pointer goes, clicks are no longer
   * watched, and the editor lets go of a step it has lit and not run yet.
   */
  const endGuide = () => {
    const running = guiding.current;
    guiding.current = false;
    guideTurn.current += 1;
    target.current = null;
    answer('stop');
    if (running) {
      void invokeHost('ask_command_stop').catch(() => undefined);
      void invokeHost('ask_guide_end').catch(() => undefined);
      void invokeHost('ask_island_aside', { aside: false }).catch(() => undefined);
      setAside(false);
    }
  };

  // The look the main window chose, in its light or dark side; under the
  // screen's notch the island is the notch's black, so it keeps to the dark side.
  useChosenLook(notch !== null);

  // The window is as tall as the card, so the screen below stays clickable.
  useEffect(() => {
    document.documentElement.classList.add('ask-page');
    const node = card.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      void invokeHost('ask_resize', {
        height: Math.ceil(node.getBoundingClientRect().height) + 24,
      }).catch(() => undefined);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  /**
   * The host lets go of what it was asked and has not finished: a paste on its way, details being typed.
   * `tools`: the file tools it started stop too; not for a new request, which only takes the old one's place.
   */
  const stopActing = (tools: boolean) => {
    void invokeHost('ask_stop_acting', { upTo: acts.current, tools }).catch(onlyLogged('telling the computer to stop'));
  };

  /** Lets go of the request being done and of the last one's card: nothing of it is waited for or shown any more. */
  const dropRun = () => {
    era.current += 1;
    held.current = null;
    listening.current = false;
    plan.current = null;
    lastRun.current = null;
    setPlanView(null);
    skipping.current = null;
    verdict.current = null;
    setStopping(false);
    setShownAt(null);
    setGoneFile(null);
    const waiting = toolWait.current;
    toolWait.current = null;
    toolEarly.current = null;
    waiting?.resolve(null);
  };

  const close = () => {
    shut.current = true;
    stopActing(true);
    dropRun();
    setStruckNotice(false);
    endGuide();
    stopSpeaking();
    if (request.current)
      void invokeHost('ai_cancel', { id: request.current }).catch(() => undefined);
    request.current = null;
    windowText.current = null;
    setTyped('');
    // It goes back into the notch first, unless motion is reduced.
    window.clearTimeout(leaveTimer.current);
    setLeaving(true);
    leaveTimer.current = window.setTimeout(
      () => {
        setLeaving(false);
        setPhase({ kind: 'idle' });
        void invokeHost('ask_hide').catch(() => undefined);
      },
      prefersReducedMotion() ? 0 : LEAVE_MS,
    );
  };
  const closeLater = useEffectEvent(close);

  /**
   * Every wait of a lane goes through here. `mine` is the request it works
   * for (`era`, read before its first wait): once that request has gone,
   * closed with Esc or replaced by a new one, the lane goes no further, and
   * a step that was told to stop goes no further either. A lane that waited
   * without asking pasted its reply into the email after Esc.
   */
  const still = async <T,>(mine: number, work: Promise<T> | T): Promise<T> => {
    const got = await work;
    wanted(mine);
    return got;
  };

  /** Ends the lane here unless its request is still the one on the island, and its step was not told to stop. */
  const wanted = (mine: number) => {
    if (shut.current || era.current !== mine) throw new Gone();
    stopIfSkipped();
  };

  /**
   * The host does something for the request: pastes, presses, clicks, runs a
   * command, opens or saves. Never begun for a request that has gone; each
   * goes with a number of its own, so what the host has begun but not done
   * yet is let go of there too (`stopActing`, `ask/still.rs`). Async, so a
   * button pressed on a card already closing ends in its own `catch`.
   */
  const act = async (mine: number, command: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    wanted(mine);
    acts.current += 1;
    setActing((count) => count + 1);
    const did = await still(
      mine,
      invokeHost(command, { ...args, act: acts.current }).finally(() => setActing((count) => count - 1)),
    );
    acted.current = true;
    return did;
  };

  /** A lane's error, said on its card; nothing for a request that has gone: whatever card is up is not its own. */
  const failed = (mine: number, error: unknown) => {
    if (shut.current || era.current !== mine || error instanceof Gone) return;
    request.current = null;
    setPhase(problemOf(error));
  };

  /** A lane's error as the card says it. A step stopped at its limit says that, not only that it stopped. */
  const problemOf = (error: unknown): Phase => {
    const key = problemWords(error);
    // The words it came in are for whoever is asked to help.
    if (key.hint) uiLog(`ask: ${String(error).slice(0, 300)}`);
    if (skipping.current === 'time' && key.message === 'ask.problem.stopped') return { kind: 'problem', message: 'ask.problem.timeout' };
    return { kind: 'problem', ...key };
  };
  const endGuideNow = useEffectEvent(endGuide);
  const dropRunNow = useEffectEvent(dropRun);
  /** The keys, while a question is on the card: it is kept for the answer. False when there is none. */
  const holdNow = useEffectEvent((): boolean => {
    if (held.current) return Date.now() - held.current.at < FOLLOW_UP_MS;
    if (shut.current || !((phase.kind === 'guide' && phase.wait === 'confirm' && waiter.current) || phase.kind === 'confirm')) return false;
    held.current = { phase, at: Date.now() };
    setPlanView(null);
    return true;
  });
  /** The question kept, as the answer before it is: it says which language a short spoken "yes" is heard in. */
  const heldTurn = (): LastTurn | null => {
    const question = held.current;
    if (!question || !('words' in question.phase)) return null;
    const { words } = question.phase;
    return { words, say: translate(languageOf(words), 'ask.guide.confirmAway'), text: '', url: null, at: question.at };
  };
  /** Whether `words` were the answer to a question kept, and are done with. Any but a yes or a no is a request of its own, and nothing of the question goes on. */
  const answersHeld = (words: string, spoken: boolean): boolean => {
    const question = held.current;
    if (!question) return false;
    held.current = null;
    if (Date.now() - question.at < FOLLOW_UP_MS && (isYes(words) || isClearYes(words))) {
      const run = plan.current;
      if (run) setPlanView(viewOf(run));
      setPhase(question.phase);
      // "Why not?", "sure?", «افتحه»: near a yes and not one, so the question stays, and is asked once more.
      if (!isClearYes(words)) {
        aloud(question.phase.kind === 'guide' && question.phase.away ? `${question.phase.say}. ${question.phase.away} ${translate(languageOf(question.phase.words), 'ask.guide.confirmAway')}` : translate(languageOf(words), 'ask.guide.confirmAway'), spoken);
        return true;
      }
      if (question.phase.kind === 'confirm') doIt(question.phase.decision, question.phase.profile);
      else answer('next');
      return true;
    }
    endGuide();
    dropRun();
    if (!isNo(words)) return false;
    lastTurn.current = null;
    sayOnly(words, translate(languageOf(words), 'ask.followUp.no'), spoken);
    return true;
  };
  const stopActingNow = useEffectEvent(stopActing);

  /** A step by its name: the tool, the file to make, or the kind of thing it is. */
  const stepName = (step: PlanStep, language: 'ar' | 'en') =>
    step.kind === 'tool' && step.tool
      ? translate(language, TOOL_NAME[step.tool])
      : step.kind === 'file' && step.file
        ? translate(language, `ask.step.file.${step.file}` as TKey)
        : translate(language, `ask.step.${step.kind}` as TKey);

  /**
   * The list is through. The whole request is one conversation to remember
   * (`journal.ts`): what was done, the answer it ended on, each step with its
   * tick or its cross and why, and the files made. Its last card stays.
   */
  const finishRun = (run: PlanRun, ended: Phase) => {
    const language = languageOf(run.words);
    const last = ended.kind === 'said' ? ended.decision : null;
    const lastSay =
      ended.kind === 'said' || ended.kind === 'found'
        ? ended.decision.say
        : ended.kind === 'tidied' || ended.kind === 'placed' || ended.kind === 'decked'
          ? ended.say
          : ended.kind === 'problem'
            ? translate(language, ended.message)
            : '';
    // What the steps before the last did, then what the last one said.
    const lastEnd = run.ends[run.steps.length - 1];
    const before = (lastEnd === 'done' || lastEnd === 'answered') && endedLine(ended) ? run.done.slice(0, -1) : run.done;
    const newest = run.results[run.results.length - 1];
    run.keptAt = Date.now();
    lastKept.current = run.keptAt;
    keepTurn({
      at: run.keptAt,
      words: run.words,
      say: [...before, lastSay].filter(Boolean).join(' ').slice(0, 1000),
      text: last?.text || newest?.text || '',
      steps: turnSteps(run.steps, run.ends, run.notes, (step) => stepName(step, language)),
      files: run.files.flatMap((made) => made ?? []),
    });
    run.reading = false;
    planEnd.current = ended;
    lastRun.current = run;
    plan.current = null;
    skipping.current = null;
    verdict.current = null;
    setStopping(false);
    setPlanView(viewOf(run, run.steps.length));
  };
  const finishRunLater = useEffectEvent(finishRun);

  /**
   * Stops the step being done: the person skipped it, or its time is up. A
   * model at work is cancelled, a tool's window is no longer waited for, a
   * guide ends; the step's lane then ends it, and the list notes why and
   * goes on. Where only the person was waited for, the step ends here.
   */
  const stopStep = (why: 'person' | 'time') => {
    const run = plan.current;
    if (!run || run.noted === run.at || skipping.current) return;
    skipping.current = why;
    run.stopAt = Date.now();
    setStopping(true);
    stopActing(true);
    stopSpeaking();
    if (request.current) void invokeHost('ai_cancel', { id: request.current }).catch(() => undefined);
    const waiting = toolWait.current;
    toolWait.current = null;
    waiting?.resolve(null);
    if (!run.waits) return;
    // A guide, a setting or a command ends whatever it was at: waiting, looking or about to click.
    if (run.waits.startsWith('guide')) endGuide();
    setPhase({ kind: 'problem', message: why === 'time' ? 'ask.problem.timeout' : 'ask.problem.stopped' });
  };

  /**
   * The step did not let go after it was told to stop: the request ends
   * here, so nothing its lane writes later can be taken for a later step's.
   * What was done stays on the card, and what was not is said.
   */
  const abandon = (run: PlanRun) => {
    uiLog(`ask: step ${run.at + 1} (${run.steps[run.at]?.kind ?? '?'}) did not stop; the request ends here`);
    const language = languageOf(run.words);
    const why = skipping.current;
    era.current += 1;
    if (request.current) void invokeHost('ai_cancel', { id: request.current }).catch(() => undefined);
    request.current = null;
    endGuide();
    stopSpeaking();
    run.noted = run.at;
    run.ends[run.at] = why === 'person' ? 'stopped' : 'failed';
    run.notes[run.at] =
      why === 'person'
        ? translate(language, 'ask.check.stopped')
        : translate(language, 'ask.check.time', { minutes: Math.max(1, Math.round(run.limitMs / MINUTE)) });
    for (let i = run.at + 1; i < run.steps.length; i += 1) run.notes[i] = translate(language, 'ask.check.notStarted');
    const ended: Phase = { kind: 'problem', message: why === 'person' ? 'ask.problem.stopped' : 'ask.problem.timeout' };
    finishRun(run, ended);
    setPhase(ended);
  };

  /** Each second while a step works: its clock is redrawn and its limit kept. */
  const tick = useEffectEvent(() => {
    const time = Date.now();
    setNow(time);
    const run = plan.current;
    if (!run || run.noted === run.at || held.current) return; // Between two steps, or its question is being answered.
    if (skipping.current) {
      if (time - run.stopAt >= GRACE_MS) abandon(run);
      return;
    }
    // Asked alone, a question to the person waits as it always did: nothing is queued behind it.
    if (run.solo && run.waits) return;
    if (time - run.stepAt >= run.limitMs) stopStep('time');
  });
  /** A click while Show me waits: near the step, it counts as done. */
  const onClicked = useEffectEvent((clicked: { x: number; y: number }) => {
    const step = target.current;
    const aspect = globalThis.screen ? screen.width / screen.height : 16 / 9;
    if (step && near(clicked, step, aspect)) answer('next');
  });

  // A step of the list has ended. Its end is what its lane proved (`checks.ts`):
  // a tick with the proof, or a cross with the reason — or that the person
  // skipped it, or that its time ran out. What it left behind is kept for the
  // steps after it and for the last card. Then the next step starts by itself,
  // once what was said has been heard; after the last one, the whole request
  // is remembered and its card stays.
  useEffect(() => {
    const run = plan.current;
    // "I did not hear you", while its question is being answered, is not the step's end.
    if (!run || held.current || !stepEnded(phase)) return;
    const step = run.steps[run.at];
    if (run.noted !== run.at) {
      run.noted = run.at;
      run.reading = false;
      const language = languageOf(run.words);
      const stopped = skipping.current;
      const found = verdict.current;
      skipping.current = null;
      verdict.current = null;
      setStopping(false);
      const end: Verdict =
        stopped === 'person'
          ? { end: 'stopped', note: translate(language, 'ask.check.stopped'), files: found?.files }
          : stopped === 'time' && found?.end !== 'failed'
            ? {
                end: 'failed',
                note: translate(language, 'ask.check.time', { minutes: Math.max(1, Math.round(run.limitMs / MINUTE)) }),
                files: found?.files,
              }
            : (found ??
              (phase.kind === 'problem'
                ? { end: 'failed', note: translate(language, phase.message) }
                // A tick is for what the host did for this step. Words on a card are words, whatever they say.
                : { end: acted.current ? 'done' : 'answered', note: '' }));
      acted.current = false;
      run.ends[run.at] = end.end;
      run.notes[run.at] = end.note;
      run.files[run.at] = end.files ?? [];
      const text = found?.result ?? resultOf(phase);
      if (text) run.results.push({ at: run.at, words: step?.words.split('\n')[0] ?? run.words, text, web: step?.kind === 'web' });
      const line = endedLine(phase);
      if ((end.end === 'done' || end.end === 'answered') && line) run.done.push(line);
    }
    if (run.at + 1 >= run.steps.length) {
      finishRunLater(run, phase);
      return;
    }
    setPlanView(viewOf(run));
    let live = true;
    let timer = 0;
    void Promise.race([speech.current, sleep(SPEECH_WAITS_MS)]).then(() => {
      if (live) timer = window.setTimeout(() => nextStepLater(), STEP_STAYS_MS);
    });
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [phase]);

  // The step's clock starts again whenever what is waited for changes: ZOOD's
  // own work has its kind's limit, each wait for the person its own.
  const waiting = waitsOn(phase);
  useEffect(() => {
    const run = plan.current;
    if (!run || run.noted === run.at || held.current) return;
    const step = run.steps[run.at];
    run.waits = waiting;
    run.stepAt = Date.now();
    run.limitMs = waiting ? PERSON_MS : LIMIT_MS[step?.kind ?? 'do'];
    setPlanView(viewOf(run));
  }, [waiting]);

  const ticking = planView !== null && planView.at < planView.steps.length;
  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => tick(), 1000);
    return () => window.clearInterval(timer);
  }, [ticking]);

  // An answer goes by itself after a while; a question waits longer.
  useEffect(() => {
    if (plan.current && !plan.current.solo) return; // A list's steps go on by themselves (above).
    const ended = stepEnded(phase) ? lastRun.current : null;
    // Something to open or a cross to read: the card stays for it.
    const holds = ended !== null && (ended.files.some((made) => (made ?? []).length > 0) || ended.ends.some((end) => end !== 'done' && end !== 'answered')) || (phase.kind === 'said' && Boolean(phase.wrote));
    if (ended && !ended.solo) {
      // The last card of a list stays until it is closed while it holds that, or a result to read.
      if (holds || ended.results.length > 0) return;
      const timer = window.setTimeout(() => closeLater(), WAITS_MS);
      return () => window.clearTimeout(timer);
    }
    const stays =
      phase.kind === 'said'
        ? asksBack(phase.decision.say) || holds
          ? WAITS_MS
          : SAID_STAYS_MS
        : phase.kind === 'short'
          ? SHORT_STAYS_MS
          : phase.kind === 'placed'
            ? PLACED_STAYS_MS
            : phase.kind === 'typing'
              ? TYPING_WAITS_MS
              : phase.kind === 'confirm' ||
                  phase.kind === 'found' ||
                  phase.kind === 'choose' ||
                  phase.kind === 'pick' ||
                  phase.kind === 'tidy' ||
                  phase.kind === 'tidied' ||
                  phase.kind === 'decked' ||
                  phase.kind === 'problem' ||
                  phase.kind === 'ideas'
                ? WAITS_MS
                : 0;
    if (!stays || (phase.kind === 'typing' && typed)) return;
    if (phase.kind === 'said' && phase.decision.text) return; // Something to read: it stays.
    if (phase.kind === 'tidy' && phase.working) return;
    const timer = window.setTimeout(() => closeLater(), stays);
    return () => window.clearTimeout(timer);
  }, [phase, typed]);

  useEffect(() => {
    if (phase.kind === 'typing') field.current?.focus();
  }, [phase.kind]);

  // Every answer is remembered for a few minutes: the next words may answer it back.
  useEffect(() => {
    if (phase.kind !== 'said' || phase.decision.act !== 'answer') return;
    const { text, query } = phase.decision;
    const say = phase.decision.say || text.split('\n')[0] || '';
    if (!say) return;
    // A step of a list is the list's to remember, once, when it ends (above).
    if (plan.current) return;
    // A site just opened is not offered again by a "yes".
    const opened = query.startsWith(SITE_OPENED);
    lastTurn.current = {
      words: phase.words,
      say,
      text,
      url: opened ? null : offeredUrl(phase.words, say, text),
      at: Date.now(),
    };
    // Kept across days too, so a later question about the same thing finds it (`journal.ts`).
    if (planEnd.current !== phase) {
      lastKept.current = Date.now();
      keepTurn({ at: lastKept.current, words: phase.words, say, text });
    }
  }, [phase]);

  // Esc closes it from anywhere in the island, not only the typing box: after a
  // typed question the box is gone but the island still has the keyboard.
  const open = phase.kind !== 'idle';
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      closeLater();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  // After a double tap, or while it listens, the app in front keeps the keyboard, and so its Esc: the host
  // listens for it there, only while something is under way (`ask/still.rs`).
  const working = acting > 0 || isWorking(phase);
  useEffect(() => {
    if (!working) return;
    const hear = (on: boolean) => void invokeHost('ask_hear_esc', { on }).catch(onlyLogged('listening for Esc in other apps'));
    hear(true);
    return () => hear(false);
  }, [working, called]);

  /** The words of the window in front, for a model that does not see it. */
  const wordsOfWindow = (moment: HostMoment, brain: DeviceModel): Promise<string> => {
    // A model that sees is shown the picture itself, when the host took one for it.
    if ((brain.sees && moment.screen) || !moment.readable) return Promise.resolve('');
    windowText.current ??= readWindow().catch(() => '');
    return windowText.current;
  };

  /** Lines of the person's Library about this window and these words. */
  const lookUp = async (title: string, text: string): Promise<DocumentLine[]> =>
    recall(getSharedCoreClient(), lookupWords(title, text)).catch(() => []);

  /**
   * Pastes `text` where the cursor was, and says so. A draft that quotes the
   * person's own documents is shown first and pasted only when they say so
   * (what the window said picked those lines, and the window may be someone
   * else's words); into a terminal, where a pasted line runs as a command,
   * it is never pasted, only shown to copy. One that names an amount of
   * money nothing the model was given holds (`unsure`) is shown first too:
   * the amount is the model's own. So is a reply (`reply`) that speaks to
   * the person as an assistant: it is not a message to send. Nor is what is
   * written for "turn off the Wi-Fi" or "email this to Ahmed", which only
   * their own hands can do; nor a text in another language than it was
   * asked for in (`wrong`: the one it was to be in). `missing`: a question of
   * the window that it leaves out, said beside it. Written or shown, it is never a thing done: its
   * line gets no tick and says that nothing was sent.
   */
  const place = async (mine: number, words: string, say: string, text: string, app: string, quotes = false, unsure: readonly string[] = [], reply = false, wrong: 'ar' | 'en' | 'echo' | null = null, missing = '') => {
    const placed = { kind: 'placed' as const, words, say, text, app, ...(missing ? { missing } : {}) };
    if (plan.current) verdict.current = answered(besideAnswer(translate(languageOf(words), 'ask.check.wrote'), languageOf(words)));
    if (TERMINAL.test(app)) return setPhase({ ...placed, held: 'terminal' });
    if (quotes) return setPhase({ ...placed, held: 'library' });
    if (unsure.length > 0) return setPhase({ ...placed, held: unsure.every((one) => unprovenMoney(one, '').length > 0) ? 'figures' : 'details', unsure: unsure.join(' · ') });
    if (wrong) return setPhase({ ...placed, held: wrong === 'echo' ? wrong : wrong === 'ar' ? 'notArabic' : 'notEnglish' });
    if (reply && speaksAsAssistant(text)) return setPhase({ ...placed, held: 'assistant' });
    if (reply && ordersIt(words) && !asksForReply(words) && !asksToSayTo(words)) return setPhase({ ...placed, held: 'order' });
    await act(mine, 'ask_paste', { text });
    setPhase(placed);
  };

  /**
   * The amounts of money, phone numbers, addresses and dates a written reply
   * names that are in nothing the model was given (`draft.ts`): `given` is the window's words when
   * they were read, the person's notes and documents, and what they asked for.
   * A model that was shown the window as a picture never had its words, so
   * they are read now, and only when the reply names one at all.
   */
  const unsureParts = async (reply: string, given: readonly string[], moment: HostMoment, sawPicture: boolean): Promise<string[]> => {
    const style = readStyle();
    const known = [...given, style.about, style.examples].join('\n');
    const unproven = (from: string) => {
      const money = unprovenMoney(reply, from);
      return [...money, ...unprovenDetails(reply, from).filter((one) => !money.some((amount) => amount.includes(one)))];
    };
    const unsure = unproven(known);
    if (unsure.length === 0 || !sawPicture || !moment.readable) return unsure;
    windowText.current ??= readWindow().catch(() => '');
    return unproven(`${known}\n${await windowText.current}`);
  };

  /** Double tap: read the window, then draft the reply or suggest. `previous`: the draft before, when another is asked for. */
  const draft = async (previous = '') => {
    const mine = era.current;
    // On the screen from the first moment, with its Close: until now there was nothing to press while it began.
    setPhase({ kind: 'drafting', app: '' });
    const prefs = readAskPreferences();
    asked += 1;
    const id = `ask-${Date.now()}-${asked}-draft`;
    try {
      const memory = await still(mine, machineMemoryGiB());
      // A reply is read by someone: written by the best model there is.
      const brain = await still(mine, writerFor(chosenBrain(prefs, memory), memory));
      const moment = momentOf(await still(mine, invokeHost('ask_moment')));
      const sees = Boolean(brain.sees) && moment.screen;
      if (!sees && !moment.readable)
        return setPhase({ kind: 'problem', message: prefs.screen ? 'ask.problem.screen' : 'ask.problem.screenOff' });
      if (!sees) setPhase({ kind: 'reading' });
      const text = await still(mine, wordsOfWindow(moment, brain));
      setPhase({ kind: 'drafting', app: moment.app });
      const documents = await still(mine, lookUp(moment.title, text));
      const context = {
        app: moment.app,
        title: moment.title,
        text,
        sees,
        style: readStyle(),
        documents,
        today: todayWords(),
        language: uiLang === 'ar' ? ('ar' as const) : ('en' as const),
      };
      const write = async (call: string, extra = '') => {
        const done = await still(
          mine,
          think(
            call,
            {
              model: brain.id,
              messages: [
                { role: 'system', content: draftSystemPrompt(context) },
                { role: 'user', content: [draftUserMessage(context, previous), extra].filter(Boolean).join('\n\n') },
              ],
              grammar: draftGrammar(),
              maxTokens: 700,
              contextTokens: 8192,
              screen: sees,
            },
            DECISION_MS,
          ),
        );
        const draft = readDraft(done.text, `${context.style.about}\n${context.style.examples}`);
        return draft && { ...draft, text: withoutStrayDash(draft.text, '') };
      };
      let result = await write(id);
      let fault = result?.kind === 'reply' ? replyFault(result.text, text, context.style) : null;
      // In Arabic the lighter model takes the sender's part, and then it mostly asks: «هل يمكنني إرسال الفاتورة الآن؟» to
      // the one who is to send it. Its reply that asks something is written again by the few lines, which answer.
      // And one that promises them what they promised («نرسل لك الفاتورة بكرة») is from their side in either language.
      const unsureSide =
        result?.kind === 'reply' &&
        ((isLighter(brain) && /[?؟]/.test(result.text) && languageToReplyIn(text) === 'ar') || takesTheirPromise(result.text, text));
      if (result && (fault || unsureSide)) {
        // Their own words sent back, or the wrong language: asked once more with a few lines of its own, and never pasted unseen.
        uiLog(`ask: the draft is no reply (${fault ?? 'whose side'}): writing it once more`);
        const into = fault === 'notArabic' ? 'ar' : fault === 'notEnglish' ? 'en' : arabicShare(text) > 0.5 ? 'ar' : 'en';
        const messages = replyTurn(text, into, context.style, previous);
        const again = await still(mine, think(`${id.slice(0, -'-draft'.length)}-plain-draft`, { model: brain.id, messages, grammar: null, maxTokens: 400, contextTokens: 8192 }, DECISION_MS)).catch((error: unknown) => {
          if (era.current !== mine) throw error;
          uiLog(`ask: the second draft failed: ${String(error)}`);
          return null;
        });
        const reply = again && !again.cutOff && !again.timedOut ? withoutStrayDash(cleanAnswer(again.text), '') : '';
        if (reply && !reply.startsWith('{') && replyFault(reply, text, context.style) === null && !takesTheirPromise(reply, text)) {
          // What the first try said of itself was mostly its own wrong reply: shown beside the better one, and read aloud.
          result = { ...result, say: '', text: reply };
          fault = null;
        }
      }
      let missing = result?.kind === 'reply' ? detailLeftOut(result.text, text) : null;
      if (missing) {
        // Asked for their number, and the reply passes over it: written once more with the question, or said beside it.
        uiLog('ask: the draft left a question out: writing it once more');
        const again = await write(`${id.slice(0, -'-draft'.length)}-again-draft`, answerThisToo(missing)).catch((error: unknown) => {
          if (era.current !== mine) throw error;
          uiLog(`ask: the second draft failed: ${String(error)}`);
          return null;
        });
        if (again?.kind === 'reply' && answersItNow(again.text, text, missing)) {
          result = again;
          missing = null;
        }
      }
      if (!result) return setPhase({ kind: 'problem', message: 'ask.problem.noDraft' });
      if (result.kind === 'reply') result = { ...result, say: notToThemselves(result.say, text), text: notToThemselves(result.text, text) };
      if (result.kind === 'reply') {
        if (shouldTalk(prefs.talkBack, false)) void utter(result.say || translate(languageOf(result.text), 'ask.check.wrote'));
        const unsure = await still(mine, unsureParts(result.text, [text, ...documents.map((line) => line.text)], moment, sees));
        return await place(mine, '', result.say, result.text, moment.app, documents.length > 0, unsure, true, fault === null ? null : fault === 'echo' ? fault : fault === 'notArabic' ? 'ar' : 'en', missing?.question);
      }
      // The ideas are said with the question, so someone listening can answer one.
      if (shouldTalk(prefs.talkBack, false)) {
        const language = languageOf(`${result.say} ${result.ideas.join(' ')}`);
        void utter(sayChoices(result.say || translate(language, 'ask.ideas.question'), result.ideas, language));
      }
      setPhase({ kind: 'ideas', draft: result });
    } catch (error) {
      failed(mine, error);
    }
  };

  /** Says `text`, and keeps what is being said: a list hears a step's result out before its next step. */
  const utter = (text: string): Promise<void> => {
    const said = talk(text);
    speech.current = said;
    return said;
  };

  /** Said aloud as Settings › Talk back has it. */
  const aloud = (say: string, spoken: boolean) => {
    if (shouldTalk(readAskPreferences().talkBack, spoken)) void utter(say);
  };

  /** More of the list is to come after the step being done. */
  const moreToDo = () => {
    const run = plan.current;
    return run !== null && run.at + 1 < run.steps.length;
  };

  /** For a lane, after a wait that could not be stopped: its step was skipped or ran out of time meanwhile. */
  const stopIfSkipped = () => {
    if (skipping.current) throw new Error('E_CANCELLED: stopped');
  };

  /** The clock of the step being done, for a model call's own limit (`run.ts`). */
  const stepClock = () => {
    const run = plan.current;
    return run && run.noted !== run.at ? { stepAt: run.stepAt, limitMs: run.limitMs } : null;
  };

  /**
   * One call to the model. It is not begun for a step that was stopped, is
   * cancelled with it (`stopStep`), and has its own time limit, kept by the
   * engine and never past what is left of the step (`ai.rs`, `maxMs`).
   */
  const think = async (id: string, body: Record<string, unknown>, own: number): Promise<Thought> => {
    stopIfSkipped();
    request.current = id;
    try {
      return (await invokeHost('ask_think', {
        request: { id, ...body, maxMs: callLimit(own, stepClock(), Date.now()) },
      })) as Thought;
    } finally {
      if (request.current === id) request.current = null;
    }
  };

  /**
   * A request that is one thing learns what it is: its line in the list is
   * named, and its clock starts with that kind's limit.
   */
  const soloIs = (kind: PlanStep['kind'], tool?: AskTool, file?: PlanStep['file']) => {
    const run = plan.current;
    const step = run?.steps[0];
    if (!run || !run.solo || !step || run.noted === run.at) return;
    if (!run.reading && step.kind === kind && step.tool === tool && step.file === file) return;
    run.reading = false;
    run.steps[0] = { kind, words: step.words, ...(tool ? { tool } : {}), ...(file ? { file } : {}) };
    run.stepAt = Date.now();
    run.limitMs = LIMIT_MS[kind];
    setPlanView(viewOf(run));
  };

  /** A short fixed reply, shown and said. `failed`: it says what could not be done, which is the reason beside the step's cross. */
  const sayOnly = (words: string, say: string, spoken: boolean, failed = false, wrote = '') => {
    if (failed && !verdict.current) verdict.current = { end: 'failed', note: say };
    aloud(say, spoken);
    setPhase({
      kind: 'said',
      words,
      ...(wrote ? { wrote } : {}),
      decision: {
        say,
        act: 'answer',
        tool: null,
        query: '',
        fields: [],
        profile: '',
        x: -1,
        y: -1,
        text: '',
      },
    });
  };

  /**
   * A request to do something that the model only answered. Its words are
   * shown with no tick, and beside them that nothing was done; when they say
   * that it was done, that comes first, is what is said and kept, and they
   * stand behind a button (`checks.ts`). `known`: they are known not to be
   * so already. True when it was said here.
   */
  const answeredOnly = (words: string, decision: Decision, spoken: boolean, toDo = false, known: 'claim' | null = null): boolean => {
    const language = languageOf(words);
    const written = [decision.say, decision.text].filter(Boolean).join('\n');
    const found = known ?? onlyAnswered(written, words, toDo);
    if (!found) return false;
    const note = besideAnswer(translate(language, 'ask.check.answer.notDone'), language);
    // The steps after it are given nothing that is not so.
    verdict.current = { ...answered(note), ...(found === 'claim' ? { result: '' } : {}) };
    if (found === 'claim') {
      uiLog('ask: the model said it did what it did not do');
      sayOnly(words, translate(language, 'ask.answer.notDone'), spoken, false, written);
    } else {
      // Someone who only listens is told it too.
      aloud(`${written.slice(0, SPOKEN_MOST)}\n${note}`, spoken);
      setPhase({ kind: 'said', words, decision });
    }
    return true;
  };

  /** A fact kept, and read back from memory before it is ticked (`checks.ts`). */
  const remember = async (words: string, spoken: boolean) => {
    const mine = era.current;
    const language = languageOf(words);
    soloIs('remember');
    const fact = factOf(words);
    // "Remember that my mobile is 05…", «احفظ أن ايباني …»: a detail of My details is kept there, where
    // forms are filled from. An ID or a bank account is kept only there, never in the notes a model reads.
    const said = saidDetail(words);
    if (said) {
      const saving = loadWallet(t('wallet.me')).then((wallet) => {
        wanted(mine);
        const lesson = wallet.profiles[0] && lessonFromTalk(said, wallet.profiles[0], targetWords(said.target, language));
        return lesson && wallet.profiles[0] ? saveWallet(withLessons(wallet, wallet.profiles[0].id, [lesson]), () => wanted(mine)) : undefined;
      });
      if (keptFromModels(said.target)) {
        // An ID or a bank account is kept in My details and nowhere else, so
        // "kept" is said only once it is: it used to be said before the
        // save had ended, and when that failed only the log knew.
        try {
          await still(mine, saving);
        } catch (error) {
          if (era.current !== mine || skipping.current) throw error;
          uiLog(`ask: saving to My details failed: ${String(error)}`);
          return sayOnly(words, translate(language, String(error).includes(UNREADABLE) ? 'failure.detailsRead' : 'failure.detailsSave'), spoken, true);
        }
        verdict.current = { end: 'done', note: '' };
        return sayOnly(words, translate(language, 'learn.ask.kept', { detail: targetWords(said.target, language) }), spoken);
      }
      // Kept as a note below as well, and that is what the answer speaks of.
      void saving.catch((error: unknown) => uiLog(`ask: saving to My details failed: ${String(error)}`));
    }
    keepFact(fact, Date.now());
    const kept = factVerdict(fact, readJournal(), language);
    if (kept.end === 'done' && asksToBeReminded(words)) {
      // Kept, and never "done": nothing here speaks up when the time comes.
      verdict.current = answered(translate(language, 'ask.check.fact.noReminder'));
      return sayOnly(words, translate(language, 'ask.plan.noReminder', { fact }), spoken);
    }
    verdict.current = kept;
    return sayOnly(words, kept.end === 'done' ? translate(language, 'ask.plan.remembered', { fact }) : kept.note, spoken);
  };

  /** A file just saved, looked at again on the disk (`ask/made.rs`): the proof behind its tick. */
  const madeVerdict = async (path: string, language: 'ar' | 'en'): Promise<{ found: Verdict; file: MadeFile }> => {
    const file = { path, name: baseName(path) };
    const check = (await invokeHost('ask_made_check', { path }).catch(() => null)) as MadeCheck | null;
    return { found: fileVerdict(check, file, language), file };
  };

  /**
   * A file made from an answer's "Keep it as" buttons, after its request has
   * ended: added to that request on the card and in History.
   */
  const addMade = (file: MadeFile) => {
    if (lastKept.current !== null) addTurnFile(lastKept.current, file);
    const ended = lastRun.current;
    if (!ended) return;
    const at = ended.steps.length - 1;
    ended.files[at] = [...(ended.files[at] ?? []).filter((one) => one.path !== file.path), file];
    setPlanView(viewOf(ended, ended.steps.length));
  };

  /** Opens a file Ask ZOOD made, or shows it in its folder; one that has gone is said so beside it. */
  const openMade = (file: MadeFile, reveal: boolean) => {
    setGoneFile(null);
    void invokeHost('ask_made_open', { path: file.path, reveal }).catch(() => setGoneFile(file.path));
  };

  /** ZOOD PDF's Settings, at one setting or page of it; `failed` says that it could not be opened. */
  const openSettingsAt = (setting: string, label: string, failed: () => void) => {
    void (async () => {
      // Whether the editor had to be started first: a failure here shows in the command below.
      if (await invokeHost('ask_open_editor').catch(() => false)) await sleep(2500);
      const step: BookStep = { id: 'setting', setting, value: null, label };
      await invokeHost('ask_command', { step, mode: 'do' });
    })().catch((error: unknown) => {
      // Said under the button: it used to do nothing.
      uiLog(`ask: ${setting} not opened: ${String(error)}`);
      failed();
    });
  };

  /** History: Settings › AI at its Request history, where every request is kept with its ticks, its answer and its files. */
  const openHistory = () => {
    setHistoryFailed(false);
    openSettingsAt('askHistory', t('ask.history.title'), () => setHistoryFailed(true));
  };

  /** The island goes at once, and what it was doing with it. */
  const leave = () => {
    shut.current = true;
    dropRun();
    setPhase({ kind: 'idle' });
  };

  /**
   * Nobody clicked in the time a guide waits for it: a list crosses the step
   * and goes on; asked alone, the island goes.
   */
  const waitedOut = () => {
    const run = plan.current;
    if (run && !run.solo) stopStep('time');
    else close();
  };

  /**
   * "Go to amazon dot sa", «افتح يوتيوب», or "yes" to an answer that named a
   * site: the browser opens it at once, with no model (`followUp.ts`).
   */
  const openSite = async (words: string, url: string, spoken: boolean) => {
    const mine = era.current;
    const language = languageOf(words);
    const site = siteName(url);
    // Only a named web site, never a file, a script, or this computer's network (`safeSite`).
    if (!safeSite(url)) {
      uiLog(`ask: not opening ${url}: not a web site`);
      return sayOnly(words, translate(language, 'ask.site.refused', { site }), spoken, true);
    }
    try {
      await openExternalUrl(url);
      wanted(mine);
      acted.current = true;
    } catch (error) {
      if (era.current !== mine || skipping.current) throw error;
      uiLog(`ask: opening ${url} failed: ${String(error)}`);
      return sayOnly(words, translate(language, 'ask.site.failed', { site }), spoken, true);
    }
    const say = translate(language, 'ask.site.opening', { site });
    aloud(say, spoken);
    setPhase({
      kind: 'said',
      words,
      decision: { say, act: 'answer', tool: null, query: `${SITE_OPENED}${url}`, fields: [], profile: '', x: -1, y: -1, text: '' },
    });
  };

  /**
   * The one row to choose, asked for alone when the answer did not say it:
   * a row's name as the table writes it, then why (`checks.ts`). Null when
   * it could not be had; the search stands without it.
   */
  const pickBest = async (words: string, answer: string, language: 'ar' | 'en', model: string, context: number): Promise<string | null> => {
    const names = rowNames(answer);
    if (names.length < 2) return null;
    asked += 1;
    const id = `ask-${Date.now()}-${asked}-pick`;
    try {
      const done = await think(
        id,
        {
          model,
          messages: bestPickMessages(words, answer, language),
          grammar: bestPickGrammar(names),
          maxTokens: 90,
          contextTokens: context,
          screen: false,
        },
        BEST_PICK_MS,
      );
      const line = done.text.replace(/\s+/g, ' ').trim();
      if (!line || done.timedOut) return null;
      return `${translate(language, 'ask.web.best')} ${line}${done.cutOff ? '…' : ''}`;
    } catch (error) {
      uiLog(`ask: no best pick: ${String(error)}`);
      return null;
    }
  };

  /**
   * "Search the internet for…" (`research.ts`): the host searches and
   * fetches the first pages as text (`ask/web.rs`), and the best model here
   * writes the answer from them — a table with links for things to compare
   * or buy, with the one to choose said in a line, kept as an Excel sheet
   * with one press. Before it is shown, every row is tied to a page that was
   * really found, and a row nothing backs is left out (`checks.ts`).
   */
  const research = async (words: string, spoken: boolean) => {
    const language = languageOf(words);
    const mine = era.current;
    soloIs('web');
    const blank: Decision = { say: '', act: 'answer', tool: null, query: '', fields: [], profile: '', x: -1, y: -1, text: '' };
    setPhase({ kind: 'researching', words, step: 'search', count: 0 });
    let hits: WebHit[];
    try {
      hits = ((await still(mine, invokeHost('ask_web_search', { query: researchQuery(words) }))) as WebHit[]).slice(0, 8);
    } catch (error) {
      if (era.current !== mine || skipping.current) throw error;
      uiLog(`ask: web search failed: ${String(error)}`);
      verdict.current = { end: 'failed', note: translate(language, 'ask.check.web.offline') };
      return sayOnly(words, translate(language, 'ask.web.offline'), spoken);
    }
    if (hits.length === 0) {
      verdict.current = { end: 'failed', note: translate(language, 'ask.check.web.nothing') };
      return sayOnly(words, translate(language, 'ask.web.nothing'), spoken);
    }
    setPhase({ kind: 'researching', words, step: 'read', count: Math.min(PAGES_READ, hits.length) });
    const pages = await Promise.all(
      hits.map((hit, k) =>
        k < PAGES_READ ? (invokeHost('ask_web_read', { url: hit.url }) as Promise<WebPage>).catch(() => null) : Promise.resolve(null),
      ),
    );
    wanted(mine);
    setPhase({ kind: 'researching', words, step: 'write', count: hits.length });
    const memory = await still(mine, machineMemoryGiB());
    const model = await still(mine, writerFor(chosenBrain(readAskPreferences(), memory), memory));
    const context = contextTokensFor(memory, false);
    const room = Math.floor(materialTokensFor(context) * SAFE_CHARS_PER_TOKEN);
    const today = new Date().toISOString().slice(0, 10);
    asked += 1;
    const id = `ask-${Date.now()}-${asked}-web`;
    const done = await think(
      id,
      {
        model: model.id,
        messages: researchMessages(words, hits, pages, language, room, today),
        maxTokens: replyTokensFor(context),
        contextTokens: context,
        screen: false,
      },
      WRITE_UP_MS,
    );
    if (era.current !== mine) return;
    const written = cleanAnswer(done.text);
    const sources = `${translate(language, 'ask.web.sources')}\n${sourceLines(hits)}`;
    const tied = tieRows(written, hits, pages);
    const found = researchVerdict({ results: hits.length, read: pages.filter(Boolean).length, tied, empty: !written }, language);
    if (found.end === 'failed') {
      // Nothing written, or a table nothing that was found backs: it is not shown as an answer. The pages found are.
      verdict.current = { ...found, result: '' };
      const say = translate(language, written ? 'ask.web.unproven' : 'ask.web.unwritten', { count: hits.length });
      aloud(say, spoken);
      return setPhase({ kind: 'said', words, decision: { ...blank, say, text: sources } });
    }
    const fault = done.timedOut ? 'time' : done.cutOff ? 'cut' : null;
    // The one to choose, in a line: the answer's own when it names a row that is there, else asked for alone.
    let pick = tied.table ? bestPick(tied.answer) : null;
    if (tied.table && tied.rows > 1 && !pick && !fault) {
      pick = await pickBest(words, tied.answer, language, model.id, context);
      if (era.current !== mine) return;
    }
    const answer = tied.table ? withBestPick(tied.answer, pick) : tied.answer;
    const text = `${answer}\n\n${sources}`;
    const base = translate(language, 'ask.web.found', { count: hits.length });
    const say = pick ? `${base} ${pick}` : base;
    verdict.current = fault
      ? { ...answerVerdict(fault, language, Math.max(1, Math.round(WRITE_UP_MS / MINUTE))), result: text }
      : { ...found, result: text };
    // A table is read as its choices, one by one; other answers whole. With more of the list to do, only the line that sums it up.
    const table = markdownTable(answer);
    const items = table ? table.slice(1).map((row) => cellText(row[0] ?? '')).filter(Boolean) : [];
    const heard = moreToDo() ? say : table ? `${say} ${items.map((item, k) => `${k + 1}: ${item}.`).join(' ')}` : `${say}\n${answer}`;
    aloud(heard.slice(0, SPOKEN_MOST), spoken);
    setPhase({ kind: 'said', words, decision: { ...blank, say, text } });
  };

  /** The Library's files for a "find", at most five, each once. */
  const showFound = async (words: string, decision: Decision) => {
    const mine = era.current;
    const hits = await still(mine, searchLibrary(getSharedCoreClient(), decision.query).catch(() => []));
    const seen = new Set<string>();
    const files = hits.filter((hit) => !seen.has(hit.key) && seen.add(hit.key)).slice(0, 5);
    // Found nothing: not done. Found something where a call or a booking was asked for: that is not it.
    verdict.current =
      files.length === 0
        ? { end: 'failed', note: translate(languageOf(words), 'ask.foundNone', { query: decision.query }) }
        : ordersIt(words) && !asksToFind(words)
          ? answered(translate(languageOf(words), 'ask.check.answer.notDone'))
          : { end: 'done', note: '' };
    setPhase({ kind: 'found', words, decision, hits: files });
  };

  const toolName = (tool: AskTool, language: 'ar' | 'en') => translate(language, TOOL_NAME[tool]);

  /**
   * The quick lane: the small decider picks the action, and a quick one is
   * done here with a short fixed reply. False when the larger model is to
   * answer instead (no decider downloaded, or words to write, or the screen).
   */
  const quickLane = async (
    words: string,
    spoken: boolean,
    moment: HostMoment,
    chosen?: QuickKey,
  ): Promise<boolean> => {
    const mine = era.current;
    // A step of a plan names its tool already: no decider is needed for it.
    const model = await still(mine, quickReady());
    if (!model && !chosen) return false;
    const language = languageOf(words);
    let key: QuickKey;
    let sure = 1;
    if (chosen) key = chosen;
    else if (!model) return false;
    else {
      const ranked = await still(mine, decide(model, words, QUICK_QUESTION, QUICK_OPTIONS).catch(() => null));
      if (!ranked) return false;
      const outcome = readQuick(ranked);
      if (outcome.kind === 'model') return false;
      if (outcome.kind === 'choose') {
        // The choices themselves are said, not only the question (`choices.ts`).
        aloud(sayChoices(translate(language, 'ask.quick.choose'), outcome.keys.map((one) => optionLabel(one, language, toolName)), language), spoken);
        setPhase({ kind: 'choose', words, keys: outcome.keys, spoken });
        return true;
      }
      key = outcome.key;
      sure = outcome.p;
    }
    if (!isQuick(key)) return false;
    if (key === 'organize') {
      if (!model) return false;
      const { place, how } = await still(mine, tidyChoice(model, words, moment.files.length));
      const preview = (await still(
        mine,
        invokeHost('ask_tidy_plan', { request: { place, how, names: tidyNames(language) } }),
      )) as TidyPreview;
      if (preview.count === 0) {
        sayOnly(
          words,
          translate(language, 'ask.tidy.nothing', { folder: preview.folderName }),
          spoken,
        );
        return true;
      }
      aloud(
        translate(language, `ask.tidy.plan.${preview.how}` as TKey, {
          count: preview.count,
          folder: preview.folderName,
        }),
        spoken,
      );
      setPhase({ kind: 'tidy', words, preview, working: false });
      return true;
    }
    if (key === 'undo') {
      const last = await still(mine, invokeHost('ask_tidy_last'));
      if (!last) {
        sayOnly(words, translate(language, 'ask.tidy.nothingToUndo'), spoken);
        return true;
      }
      const back = (await act(mine, 'ask_tidy_undo')) as number;
      sayOnly(words, translate(language, 'ask.tidy.undone', { count: back }), spoken);
      return true;
    }
    const decision = quickDecision(key, words, moment.files.length, toolName);
    if (decision.act === 'tool' && decision.tool && sure >= CERTAIN) {
      // Sure enough: it runs at once, and the island stays to say how it ended.
      await runTool(words, decision.tool, spoken);
      return true;
    }
    aloud(decision.say, spoken);
    if (decision.act === 'tool' && decision.tool) {
      // A little less sure: Do it first.
      setPhase({ kind: 'confirm', words, decision, profile: null, files: moment.files.length });
      return true;
    }
    if (decision.act === 'find') {
      await showFound(words, decision);
      return true;
    }
    // A tool with no files selected: said, and its line gets a cross.
    if (decision.say) verdict.current = { end: 'failed', note: decision.say };
    setPhase({ kind: 'said', words, decision });
    return true;
  };

  /**
   * A quick tool as a step: its window does the work on the files selected,
   * or on the files the step before made, while the island stays with the
   * list. The window reports how it ended (`quick.rs`), and each file it
   * made is looked at again on the disk before the step is ticked.
   */
  const runTool = async (words: string, tool: AskTool, spoken: boolean): Promise<void> => {
    const language = languageOf(words);
    const mine = era.current;
    soloIs('tool', tool);
    const name = toolName(tool, language);
    const quick = findQuickTool(tool);
    const run = plan.current;
    const files = run && quick ? filesForTool(run.files, run.at, quick.takes) : undefined;
    let started: { ticket: number; count: number };
    try {
      started = (await act(mine, 'ask_step_tool', { tool, files })) as { ticket: number; count: number };
    } catch (error) {
      if (!String(error).includes('no files were selected')) throw error;
      wanted(mine);
      return sayOnly(words, translate(language, 'ask.quick.noFiles'), spoken, true);
    }
    if (quick?.mode === 'editor') {
      // The editor takes it from here (a signature is placed by hand): nothing is reported back.
      verdict.current = { end: 'done', note: translate(language, 'ask.check.tool.editor') };
      return sayOnly(words, translate(language, 'ask.tool.done', { tool: name }), spoken);
    }
    // A tool that asks first (which pages, what password) waits for the person in its own window.
    const waits = quick?.mode === 'ask' || (tool === 'topdf' && started.count > 1);
    const now = plan.current;
    if (waits && now && now.noted !== now.at) {
      now.limitMs = LIMIT_MS.tool + PERSON_MS;
      setPlanView(viewOf(now));
    }
    setPhase({ kind: 'tooling', words, tool, count: started.count, waits });
    const report = await new Promise<ToolDone | null>((resolve) => {
      const early = toolEarly.current;
      toolEarly.current = null;
      if (early && early.ticket === started.ticket) resolve(early);
      else toolWait.current = { ticket: started.ticket, resolve };
    });
    if (era.current !== mine) return;
    // Each file it made, looked at again: there, and whole.
    const made = (report?.made ?? []).map((file) => ({ path: file.path, name: file.name }));
    const broken: MadeFile[] = [];
    for (const file of made.slice(0, 8)) {
      const check = (await invokeHost('ask_made_check', { path: file.path }).catch(() => null)) as MadeCheck | null;
      if (!check || !check.exists || !check.opens) broken.push(file);
    }
    if (era.current !== mine) return;
    const minutes = Math.round((plan.current?.limitMs ?? LIMIT_MS.tool) / MINUTE);
    const found = toolVerdict(report ? { ...report, made } : null, language, minutes, broken);
    verdict.current = found;
    sayOnly(words, translate(language, found.end === 'done' ? 'ask.tool.done' : 'ask.tool.notDone', { tool: name }), spoken);
  };

  /** What is remembered that bears on `words`, and what the request's earlier steps did: notes for the model. */
  const notesFor = (words: string, language: 'ar' | 'en', budget: number): string[] => {
    const lines = memoryNotes(words, readJournal(), Date.now(), language, budget);
    const run = plan.current;
    if (run && run.done.length) lines.push('Already done for this message, by ZOOD itself:', ...run.done.map((line) => `- ${line}`), '');
    return lines;
  };

  /** The decision's instructions with those notes after them. */
  const withMemory = (system: string, words: string, language: 'ar' | 'en'): string => {
    const lines = notesFor(plan.current?.words ?? words, language, 1600);
    return lines.length ? `${system}\n\n${lines.join('\n')}` : system;
  };

  /**
   * The sizes of the files a question is about: those chosen, or the one
   * open in ZOOD PDF when that was in front. Read by the host or the editor
   * from the file itself; one that cannot be read is `null`, never a guess.
   */
  const sizesOf = async (moment: HostMoment): Promise<SizedFile[]> => {
    if (!moment.files.length && !moment.ours) return [];
    const found = await (moment.files.length ? invokeHost('ask_file_sizes') : invokeHost('ask_document').then((one) => [one])).catch(onlyLogged("reading a file's size"));
    // ZOOD PDF did not say: there may be a file open, whose size is not known.
    if (!found && !moment.files.length) return [{ name: '', bytes: null }];
    const read = (Array.isArray(found) ? found : []).filter((one): one is SizedFile => typeof (one as SizedFile | null)?.name === 'string');
    const sized = read.map(({ name, bytes }) => ({ name, bytes: typeof bytes === 'number' && bytes >= 0 ? bytes : null }));
    return moment.files.length && !sized.length ? moment.files.map((name) => ({ name: baseName(name), bytes: null })) : sized;
  };

  /** "Is this file under 5 MB?": answered from the file (`fileSize.ts`), no model asked. False when it asks something else. */
  const sizeLane = async (words: string, spoken: boolean, moment: HostMoment): Promise<boolean> => {
    const mine = era.current;
    const question = sizeAsked(words, moment.files.map(baseName));
    if (!question || (question.loose && !moment.files.length && !moment.ours)) return false;
    const { say, known } = sizeAnswer(question, await still(mine, sizesOf(moment)), languageOf(words));
    uiLog(`ask: a file's size, ${known ? 'read' : 'not read'}`);
    // Kept as the step's result: in a list with more to do it is read on the last card.
    if (known) verdict.current = { ...answered(), result: say };
    sayOnly(words, say, spoken, !known);
    return true;
  };

  /**
   * Lines the Library has of what a question asks of a chosen file: of that
   * file, or of any when it is only "the total" that is asked. Null when it
   * asks nothing of one (`chosenFile.ts`).
   */
  const linesOfChosen = async (words: string, moment: HostMoment): Promise<DocumentLine[] | null> => {
    const names = moment.files.map(baseName);
    const last = lastTurn.current;
    // "When does it end?" may be of the answer before; not when that was only that the file is not read.
    const alone = !plan.current?.done.length && (!stillFresh(last, Date.now()) || last.say === unreadSaid.current);
    if (!asksWhatItSays(words, names, alone)) return null;
    const lines = await lookUp('', words);
    if (!asksWhatItSays(words, names, false)) return lines;
    const chosen = new Set(names.map((name) => name.toLowerCase()));
    return lines.filter((line) => chosen.has(baseName(line.name).toLowerCase()));
  };

  /**
   * What stands under an answer: `note`, and that a chosen file was not read
   * for it. Wordings that ask what a file says will always be missed, and
   * the lighter model then says "12 months" of a warranty it never saw.
   * The same of a paper open in front: "are pets allowed?" was taken for a
   * question about the world and answered "yes" over a lease that says no (K62).
   */
  const besideAnswer = (note: string, language: 'ar' | 'en'): string => {
    const names = notRead.current;
    const unread = names.length === 0 ? '' : translate(language, names.length > 1 ? 'ask.unread.notFromMany' : 'ask.unread.notFrom', { name: names[0]!, count: names.length });
    const away = names.length === 0 && notLooked.current ? translate(language, 'ask.unread.screen') : '';
    return [note, unread, away].filter(Boolean).join(' ');
  };

  /** "What is this contract about?" of a file that is only chosen: said that nobody has read it, no model asked. False when it asks something else. */
  const unreadLane = async (words: string, spoken: boolean, moment: HostMoment): Promise<boolean> => {
    const lines = await still(era.current, linesOfChosen(words, moment));
    if (!lines || lines.length > 0) return false;
    uiLog('ask: asked what a chosen file says, which was not read');
    const name = baseName(moment.files[0]!);
    const pdf = moment.files.every((file) => /\.pdf$/i.test(file));
    const many = moment.files.length > 1;
    const say = translate(languageOf(words), many ? (pdf ? 'ask.unread.many' : 'ask.unread.manyOther') : pdf ? 'ask.unread.one' : 'ask.unread.other', { name, count: moment.files.length });
    unreadSaid.current = say;
    sayOnly(words, say, spoken, true);
    return true;
  };

  /**
   * An answer in plain words, shown as it is written (`answer.ts`). `question`
   * is what to answer; `whole` the whole message when the rest of it was
   * other steps'. A general question is answered without the window or a
   * picture of the screen; anything else with them.
   *
   * The answer is ticked only when it holds (`checks.ts`): something was
   * written, to its end, within its time. One that does not hold is written
   * once more when the step has the time for it; what is shown in the end is
   * the better of the two, with a cross that says what is wrong when
   * something still is. `unsearched`: a search of the web was asked for and
   * web search is off, which the step's line says.
   */
  const answerNow = async (
    question: string,
    spoken: boolean,
    moment: HostMoment,
    how: { general: boolean; whole?: string; history?: { role: 'user' | 'assistant'; content: string }[]; unsearched?: boolean },
  ): Promise<void> => {
    const whole = how.whole ?? question;
    const language = languageOf(whole);
    const mine = era.current;
    // A step of a list that asks a file's size, or a question the planner read first ("is Contract.pdf under 5 MB?").
    if (await still(mine, sizeLane(question, spoken, moment))) return;
    if (await still(mine, unreadLane(question, spoken, moment))) return;
    // Asked about size in other words: the model is told the sizes, or it makes one up.
    const sized = aboutSize(question) && (moment.files.length > 0 || moment.ours) ? withSizes(await still(mine, sizesOf(moment)), question) : null;
    soloIs('answer');
    const prefs = readAskPreferences();
    const memory = await still(mine, machineMemoryGiB());
    const model = await still(mine, still(mine, readyBrain(chosenBrain(prefs, memory), memory)).then((brain) => writerFor(brain, memory)));
    const screen = moment.screen && Boolean(model.sees) && !how.general;
    setPhase({ kind: 'thinking', words: whole, screen });
    const text = how.general ? '' : await still(mine, wordsOfWindow(moment, model));
    const tapped = !how.general && (moment.app !== '' || moment.title !== '' || text !== '');
    // Of a paper, and there is none to read: said, before a model says "no" to a clause it never looked for.
    const ofPaper = !moment.files.length && !how.general && asksOfAPaper(question);
    const told = how.history?.length || plan.current?.done.length || readJournal().facts.length;
    const ofChosen = (await still(mine, linesOfChosen(question, moment))) ?? [];
    notRead.current = ofChosen.length || onlyAFeeling(whole) ? [] : moment.files.map(baseName);
    notLooked.current = how.general && inFront(moment) && asksAGeneralQuestion(question) && !asksForText(question) && !asksOfTheWorld(question) && !onlyAFeeling(whole);
    const documents = ofChosen.length ? ofChosen : await still(mine, lookUp(how.general ? '' : moment.title, `${text}\n${question}`));
    if (ofPaper && !text && !screen && !told && !documents.length && !sized) return sayOnly(whole, translate(language, 'ask.unread.nothing'), spoken, true);
    // One window size for every answer on this computer: the kept instructions go back into it.
    const context = Math.min(contextTokensFor(memory, false), LARGE_CONTEXT);
    const roomy = context >= LARGE_CONTEXT;
    const turn = (notes: boolean, extra: string) =>
      [
        answerTurn(question, how.whole ?? null, {
          now: new Date(),
          language,
          notes: notes ? notesFor(whole, language, roomy ? 2400 : 1000) : [],
          about: notes ? readStyle().about : '',
          files: sized ?? (how.general ? [] : moment.files.map(baseName)),
          window: tapped ? { app: moment.app, title: moment.title, text } : null,
          documents,
          windowBudget: roomy ? 2400 : 1200,
        }),
        extra,
      ]
        .filter(Boolean)
        .join('\n');
    /**
     * One writing of the answer, each word shown as it comes: the first is on
     * the island in a second or two, not after the last. Stopped or out of
     * time with words already written, they are what it wrote: an answer
     * that was not finished.
     */
    const write = async (notes: boolean, extra = '', plain: { system: string; words: string } | null = null): Promise<Required<Thought>> => {
      asked += 1;
      const id = `ask-${Date.now()}-${asked}-answer`;
      let written = '';
      const stop = onHostEvent<{ id: string; text: string }>('warraq://ai-token', (token) => {
        if (token.id !== id || request.current !== id) return;
        written += token.text;
        const shown = cleanAnswer(written);
        if (shown) setPhase({ kind: 'answering', words: whole, text: shown });
      });
      try {
        const done = await think(
          id,
          {
            model: model.id,
            messages: plain
              ? [
                  { role: 'system', content: plain.system },
                  { role: 'user', content: plain.words },
                ]
              : [
                  { role: 'system', content: ANSWER_PROMPT },
                  ...(notes ? (how.history ?? []) : []),
                  { role: 'user', content: turn(notes, extra) },
                ],
            grammar: null,
            maxTokens: roomy ? 700 : 500,
            contextTokens: context,
            keepInstructions: plain === null,
            screen,
          },
          ANSWER_MS,
        );
        return { text: done.text || written, cutOff: done.cutOff === true, timedOut: done.timedOut === true };
      } catch (error) {
        if (!/E_CANCELLED|E_TIMEOUT/.test(String(error)) || !cleanAnswer(written)) throw error;
        return { text: written, cutOff: true, timedOut: true };
      } finally {
        stop();
      }
    };
    // How someone feels is all they said: the lighter model is told only what to do with that (`FEELING_PROMPT`).
    const feeling = { system: FEELING_PROMPT, words: `${whole}\n\n${language === 'ar' ? 'Reply in Arabic.' : 'Reply in English.'}` };
    const felt = isLighter(model) && onlyAFeeling(whole);
    let got: Required<Thought>;
    try {
      got = await write(true, '', felt ? feeling : null);
    } catch (error) {
      // More notes than this computer's window holds: the question alone still gets its answer.
      if (era.current !== mine || !String(error).includes('E_TOO_LONG')) throw error;
      got = await write(false);
    }
    if (era.current !== mine) return;
    const last = lastTurn.current;
    const before = stillFresh(last, Date.now()) ? `${last.words} ${last.say}` : '';
    let fault = answerFault(cleanAnswer(got.text), whole, language, { ...got, before });
    // The language it is to be in: the one asked for by name ("translate to Arabic"), or the person's own.
    const named = languageAsked(whole);
    const wanting = named ?? language;
    // An answer that does not hold is written once more: an empty one without the notes, a cut one
    // shorter, one in the wrong language told its language again.
    // Some are asked with a few lines of their own: with the whole instructions the lighter model strays again.
    const plainTry = (how: typeof again) => {
      if (how === 'off' && saysAFeeling(whole)) return felt ? null : feeling;
      const translation = translationAsked(whole);
      const source = translation && (translation.text || fitWindowText(text, roomy ? 2400 : 1200));
      return translation && source && (how === 'language' || how === 'off') ? { system: translatorPrompt(translation.into), words: source } : null;
    };
    // Told how someone feels, the lighter model read today's date and the time out, or said the feeling back.
    if (fault === null && saysAFeeling(whole) && (tellsTheDate(got.text) || opensWithTheRequest(got.text, whole))) fault = 'example';
    const again = secondTry(fault, got.timedOut);
    if (again && !skipping.current && timeLeft(stepClock(), Date.now()) > RETRY_NEEDS_MS) {
      uiLog(`ask: the answer did not hold (${fault ?? ''}): writing it once more`);
      try {
        const next = await write(again !== 'plain', retryLine(again, wanting), plainTry(again));
        if (era.current !== mine) return;
        const nextFault = answerFault(cleanAnswer(next.text), whole, language, { ...next, before });
        const closer = wanting === 'ar' ? arabicShare(next.text) > arabicShare(got.text) : arabicShare(next.text) < arabicShare(got.text);
        if ((nextFault === null && !(felt && tellsTheDate(next.text))) || (fault === 'empty' && nextFault !== 'empty') || (fault === 'example' && nextFault !== 'empty' && withoutExamples(cleanAnswer(next.text), whole, before)) || (fault === 'language' && nextFault === 'language' && closer)) {
          got = next;
          fault = nextFault;
        }
      } catch (error) {
        if (era.current !== mine) return;
        uiLog(`ask: the second writing failed: ${String(error)}`);
      }
    }
    if (fault === 'example') {
      // Still an example of its instructions in it: what else it says is the answer, when it says anything else.
      const rest = withoutExamples(cleanAnswer(got.text), whole, before);
      if (rest) {
        got = { ...got, text: rest };
        fault = null;
      }
    }
    const decision = answerDecision(got.text);
    const minutes = Math.max(1, Math.round((stepClock()?.limitMs ?? LIMIT_MS.answer) / MINUTE));
    if (!decision.say && !decision.text) {
      uiLog('ask: the model wrote nothing');
      verdict.current = answerVerdict('empty', language, minutes);
      return sayOnly(whole, translate(language, 'ask.answer.nothing'), spoken);
    }
    if (fault === 'example') {
      // Twice an example instead of an answer: said so, and not read out as if it were one.
      verdict.current = answerVerdict(fault, language, minutes);
      return sayOnly(whole, translate(language, 'ask.check.answer.off'), spoken);
    }
    const all = [decision.say, decision.text].filter(Boolean).join('\n');
    if (answeredOnly(whole, decision, spoken)) return;
    // The wrong language alone is never a cross: the answer is there to read. Asked for by name and not given, it is said.
    const held =
      fault === 'language'
        ? answered(named ? translate(language, named === 'ar' ? 'ask.check.answer.notArabic' : 'ask.check.answer.notEnglish') : '')
        : answerVerdict(fault, language, minutes);
    // A summary of a file made from the window alone says so: it is of what was showing, not of every page.
    const screenOnly = held.end === 'answered' && summaryOfScreenOnly(whole, tapped ? { app: moment.app, title: moment.title, text } : null, roomy ? 2400 : 1200);
    verdict.current = {
      ...(how.unsearched && held.end === 'answered'
        ? { end: 'failed' as const, note: translate(language, 'ask.check.web.off') }
        : screenOnly
          ? { ...held, note: translate(language, 'ask.check.answer.screenOnly') }
          : ofPaper && held.end === 'answered' && !held.note && (text || screen)
            ? { ...held, note: translate(language, 'ask.check.answer.shown') }
          : held),
      result: all,
    };
    const unread = besideAnswer('', language);
    verdict.current.note = besideAnswer(verdict.current.note, language);
    // With more of the list to do, only its first line is said: the whole answer is on the last card.
    if (shouldTalk(prefs.talkBack, spoken)) void utter([(moreToDo() ? decision.say || all.slice(0, 300) : all).slice(0, SPOKEN_MOST), unread].filter(Boolean).join('\n'));
    setPhase({ kind: 'said', words: whole, decision });
  };

  /**
   * The steps of what was said, by the planner (`agent.ts`), in the order
   * they are done; null when there is no model here that plans, or it gave
   * nothing to go on (the request then goes on as one).
   */
  const planOf = async (words: string, files: number): Promise<PlanStep[] | null> => {
    const mine = era.current;
    const memory = await still(mine, machineMemoryGiB());
    const model = await still(mine, still(mine, readyBrain(chosenBrain(readAskPreferences(), memory), memory)).then((brain) => writerFor(brain, memory)));
    if (!model.plans) return null;
    setPhase({ kind: 'thinking', words, screen: false });
    asked += 1;
    const id = `ask-${Date.now()}-${asked}-plan`;
    try {
      const done = await think(
        id,
        {
          model: model.id,
          messages: [
            { role: 'system', content: PLANNER_PROMPT },
            { role: 'user', content: plannerTurn(words) },
          ],
          grammar: planGrammar(words),
          maxTokens: 320,
          // Always the same window: the engine keeps the read instructions for it.
          contextTokens: SMALL_CONTEXT,
          keepInstructions: true,
          screen: false,
        },
        PLAN_MS,
      );
      // A plan cut at its time limit is no plan: the request goes on as one thing.
      const read = done.timedOut ? null : readPlan(done.text, words);
      const steps = read ? arrange(settle(read), files) : null;
      uiLog(`ask: planned ${steps ? steps.map((step) => step.tool ?? step.file ?? step.kind).join(', ') : 'nothing'}`);
      return steps && steps.length ? steps : null;
    } catch (error) {
      if (era.current !== mine || String(error).includes('E_CANCELLED')) throw error;
      uiLog(`ask: planning failed: ${String(error)}`);
      return null;
    }
  };

  /** A new list: the request's steps, none done yet. */
  const beginRun = (words: string, steps: PlanStep[], spoken: boolean, moment: HostMoment, solo: boolean) => {
    const run: PlanRun = {
      words,
      steps: [...steps],
      at: 0,
      spoken,
      done: [],
      results: [],
      ends: [],
      notes: [],
      files: [],
      noted: -1,
      moment,
      solo,
      reading: solo,
      stepAt: Date.now(),
      limitMs: LIMIT_MS[steps[0]?.kind ?? 'do'],
      waits: '',
      stopAt: 0,
      keptAt: 0,
    };
    plan.current = run;
    lastRun.current = null;
    planEnd.current = null;
    verdict.current = null;
    acted.current = false;
    skipping.current = null;
    setStopping(false);
    setShownAt(null);
    setGoneFile(null);
    setNow(run.stepAt);
    setPlanView(viewOf(run));
  };

  /** Starts a list of several steps: the first now, the others each when the one before has ended. */
  const runPlan = async (words: string, steps: PlanStep[], spoken: boolean, moment: HostMoment) => {
    beginRun(words, steps, spoken, moment, false);
    await runStep();
  };

  /**
   * A file made from what the steps before found or answered (`run.ts`). A
   * file asked for with its own subject, before anything was found or
   * answered, is asked as it was said.
   */
  const fileStep = async (step: PlanStep, run: PlanRun) => {
    const from = materialFor(step.file, run.results);
    if (!from) {
      const fed = run.steps.slice(0, run.at).some((one) => one.kind === 'answer' || one.kind === 'web');
      if (!fed) return respond(step.words, run.spoken, undefined, false, true);
      return sayOnly(step.words, translate(languageOf(run.words), 'ask.check.file.nothing'), run.spoken, true);
    }
    const about = from.words || run.words;
    if (step.file === 'powerpoint') {
      return makeDeck({
        kind: 'deck',
        words: about,
        topic: answerTitle(about, ''),
        notes: '',
        size: 5,
        look: 'zood',
        working: false,
        source: from.text,
      });
    }
    return keepAs(step.file === 'word' ? 'docx' : step.file === 'excel' ? 'xlsx' : 'pdf', about, from.text);
  };

  /** Does the list's current step, with the lane made for it and the person's own words for it. */
  const runStep = async () => {
    const run = plan.current;
    const step = run?.steps[run.at];
    if (!run || !step) return;
    const mine = era.current;
    verdict.current = null;
    acted.current = false;
    run.waits = '';
    run.stepAt = Date.now();
    run.limitMs = LIMIT_MS[step.kind];
    setNow(run.stepAt);
    setPlanView(viewOf(run));
    const { spoken, moment } = run;
    try {
      switch (step.kind) {
        case 'tool':
          // The tool the words name (`settle`), on the files selected or on what the step before made.
          if (step.tool) return await runTool(step.words, step.tool, spoken);
          return await respond(step.words, spoken, undefined, false, true);
        case 'remember':
          return await remember(step.words, spoken);
        case 'web':
          if (readAskPreferences().web) return await research(step.words, spoken);
          return await answerNow(step.words, spoken, moment, { general: true, whole: run.words, unsearched: true });
        case 'file':
          return await fileStep(step, run);
        case 'answer':
          return await answerNow(step.words, spoken, moment, { general: !step.words.split('\n').some((line) => pointsHere(line) || asksOfAPaper(line)), whole: run.words });
        default:
          return await respond(step.words, spoken, undefined, false, true);
      }
    } catch (error) {
      failed(mine, error);
    }
  };

  /** The next step of the plan: by itself after a short result, or when the person has read this one. */
  const nextStep = () => {
    const run = plan.current;
    if (!run || run.at + 1 >= run.steps.length) return;
    stopSpeaking();
    run.at += 1;
    void runStep();
  };
  const nextStepLater = useEffectEvent(nextStep);

  /** A request, spoken or typed: decide, then do or show. */
  const respond = async (said: string, spoken: boolean, chosen?: QuickKey, past = false, part = false): Promise<void> => {
    if (!chosen && !past && !part && answersHeld(said, spoken)) return;
    const mine = era.current;
    try {
      await carryOut(mine, said, spoken, chosen, past, part);
    } catch (error) {
      failed(mine, error);
    }
  };

  /** `respond`'s own work. Each wait is `still`'s: what the person closed is not gone on with. */
  const carryOut = async (mine: number, said: string, spoken: boolean, chosen: QuickKey | undefined, past: boolean, part: boolean): Promise<void> => {
    // Taken once: whatever this request turns out to be, the next one is not "another one" by itself.
    const before = another.current;
    another.current = '';
    // The ideas a double tap offered were read out: "the second", «الأول» or an idea's own words is that
    // idea, asked as it is written. (Until 0.4.38 an idea asked itself again without end here, so
    // pressing one did nothing.)
    const ideas = !chosen && !past && phase.kind === 'ideas' ? phase.draft.ideas : [];
    const idea = pickByWords(said, ideas);
    const words = idea !== null ? ideas[idea]! : said;
    // Choices were just read out: "the second", «الأول» or a choice's name answers them.
    if (!chosen && !past && (phase.kind === 'choose' || phase.kind === 'pick')) {
      const language = languageOf(phase.words);
      if (phase.kind === 'choose') {
        const i = pickByWords(words, phase.keys.map((key) => optionLabel(key, language, toolName)));
        if (i !== null) return respond(phase.words, spoken, phase.keys[i]);
      } else {
        if (namesIt(words, translate(language, 'ask.pick.other'))) return respond(phase.words, spoken, undefined, true);
        const i = pickByWords(words, phase.offers.map((offer) => offerName(offer, language)));
        if (i !== null) return runPicked(phase.offers[i]!, phase.words, spoken);
      }
    }
    // A Sort window waiting for an answer (its Speak button, or it is in
    // front) takes the words: it says what it does itself (`sort/voice.ts`).
    if (!chosen && !past && (await still(mine, sortVoice(words)))) {
      return close();
    }
    // Words that answer the last answer back: "yes" opens the site it named, or
    // goes to the model with that answer in front of it; "no" is only heard.
    const last = lastTurn.current;
    const fresh = !chosen && !past && stillFresh(last, Date.now());
    let replying = false;
    if (fresh && last && isNo(words)) {
      lastTurn.current = null;
      return sayOnly(words, translate(languageOf(words), 'ask.followUp.no'), spoken);
    }
    if (fresh && last && isYes(words)) {
      if (last.url) {
        lastTurn.current = null;
        return await openSite(words, last.url, spoken);
      }
      replying = true;
    }
    // "Don't delete page 3", «لا تحذف الصفحة»: nothing is done. A "don't" beside
    // something to do ("save but don't print") is the model's to read whole,
    // never a lane's that would see only the command's name (`negation.ts`).
    // "Don't listen to my microphone", «لا تشوف شاشتي»: what ZOOD does by itself is turned off, or shown with what is still true.
    const habit = !chosen && !past && !replying ? habitRefused(words) : null;
    if (habit) {
      if (!part && !plan.current) beginRun(words, [{ kind: 'do', words }], spoken, NO_MOMENT, true);
      if (await settingsLane(words, spoken, false, habit.ask, habit.note)) return;
    }
    const refused = !chosen && !past && !replying ? refusal(words) : null;
    if (refused === 'all') {
      // «لا ترد بالصوت», "no dark mode": a setting named with no verb is turned off.
      const off = settingRefused(withoutReason(words), true);
      if (off && (await settingsLane(words, spoken, false, off))) return;
      return sayOnly(words, translate(languageOf(words), 'ask.negated'), spoken);
    }
    // Every request is a list, even of one line: it shows what is being done,
    // for how long, and how it ended. A step of a list (`part`) is in its own.
    if (!part && !plan.current) beginRun(words, [{ kind: 'do', words }], spoken, NO_MOMENT, true);
    // The planner reads what no word rule should take whole: never a step of a
    // plan it made (`part`), a choice, a reply, or a "don't".
    const plannable = !chosen && !past && !replying && refused === null && !part && (!plan.current || plan.current.solo);
    /** The planner's reading of a message that turned out to be one thing, kept for after the word rules. */
    let one: PlanStep | null = null;
    let planned = false;
    // Two or more things in one message ("turn on dark mode and summarise this",
    // «صغّر الملف وبعدين حوّله وورد»): planned into steps before any word rule
    // can take all of it for itself, each step then done by its own lane.
    if (plannable && mightHoldSeveral(words) && !(oneWithAReason(words) && !asksOfAnother(words))) {
      const moment = momentOf(await still(mine, invokeHost('ask_moment')));
      const steps = await still(mine, planOf(words, moment.files.length));
      planned = true;
      if (steps && steps.length > 1) return await runPlan(words, steps, spoken, moment);
      one = steps?.[0] ?? null;
    }
    // "Go to amazon dot sa", «افتح موقع نون»: opened in the browser, no model.
    const site = !chosen && !past && !replying && !refused ? siteAsked(words) : null;
    if (site) return await openSite(words, site, spoken);
    // "What is my mobile number?", «وش ايميلي؟»: read from My details on this device, no model asked.
    // An ID, a passport or a bank account is never written out here (what is said is kept in History):
    // only its ending, and that it can be typed for them.
    const myDetail = !chosen && !past && !replying && !refused ? askedDetail(words) : null;
    if (myDetail) {
      const language = languageOf(words);
      const me = (await still(mine, loadWallet(t('wallet.me')).catch(() => null)))?.profiles[0];
      const target = myDetail === 'name' ? (me && answerFor('name', me, language === 'ar') === valueOf(me, 'nameAr') ? 'nameAr' : 'nameEn') : myDetail;
      const value = me ? valueOf(me, target) : '';
      if (value) {
        const detail = targetWords(target, language);
        return sayOnly(words, keptFromModels(target) ? translate(language, 'learn.ask.secret', { detail, end: value.slice(-4) }) : translate(language, 'learn.answer', { detail, value }), spoken);
      }
    }
    const prefs = readAskPreferences();
    const memory = await still(mine, machineMemoryGiB());
    const brain = await still(mine, readyBrain(chosenBrain(prefs, memory), memory));
    asked += 1;
    const id = `ask-${Date.now()}-${asked}`;
    const moment = momentOf(await still(mine, invokeHost('ask_moment')));
    notRead.current = [];
    notLooked.current = false;
    // "Is this file under 5 MB?": from the file itself, before anything that would guess.
    if (!chosen && !past && refused === null && !replying && (await still(mine, sizeLane(words, spoken, moment)))) return;
    // "What is this contract about?" of a file nobody has opened. With a tool named beside it, the planner reads it first.
    const couldBeUnread = !chosen && !past && refused === null;
    if (couldBeUnread && toolsNamed(words).length === 0 && (await still(mine, unreadLane(words, spoken, moment)))) return;
    // A question for a general assistant ("what is the weather like in winter?", «كيف أسوي مشروع؟»):
    // answered in words by the best model, without a picture of the screen or the window's text.
    const general = !chosen && (replying || refused !== null || (asksAGeneralQuestion(words) && !asksForASetting(words)));
    setPhase({ kind: 'thinking', words, screen: moment.screen && Boolean(brain.sees) && !general });
    // Inside ZOOD PDF its own commands come first: no picture, no wait.
    // A setting named with its choice, or a page of Settings, before the menus: "keep 20 versions", "AI settings".
    const named = !chosen && !past && !general;
    // Words to write, sum up, read out or judge ("write a reply", "لخص الإيميل") are the model's, never a setting's.
    const readOut = !moment.ours && asksToReadOut(words);
    const about = readOut || asksAboutWords(words) || asksForText(words) || general;
    // "Send this file to Ahmed", «افتح آخر ملف»: nothing a setting does, whatever words they share (`elsewhere.ts`).
    // «حط اسم الشركة فوق كل صفحة» is done to the page: by a command of ZOOD's, never by a setting.
    const ofThePage = asksOfThePage(words);
    const setting = named && !about && !ofThePage && !asksSomethingElse(words) && !saidInPassing(words) && !asksOfAnother(words);
    // "Ping me in ten minutes", «حط منبه»: kept as a note, and said that it is only that; never left for a model to write as if it were done.
    if (!chosen && !past && (startsAsAReminder(words) || (named && !about && asksToBeReminded(words)))) return await remember(words, spoken);
    // Another app's everyday command ("print", «اطبع», "new tab"): its own shortcut, no picture.
    const shortcut = named && !moment.ours ? shortcutAsked(words) : null;
    if (shortcut) return await shortcutLane(words, shortcut, spoken);
    // "Search the internet for…": looked up on the web, read and written here.
    if (!chosen && !past && !refused && prefs.web && researchAsked(words)) return await research(words, spoken);
    // "Make me a presentation": a few questions, then ZOOD writes the file itself.
    if (!chosen && !past && !refused && deckAsked(words)) return startDeck(words, spoken);
    // Another app's button by its name ("archive", "click Insert", «أرشف»), before ZOOD's own settings:
    // there, "new message" is the app's button, not ZOOD's greeting.
    if (named && !moment.ours && (await still(mine, controlsLane(words, spoken, 'bare')))) return;
    if (named && !moment.ours && (await still(mine, controlsLane(words, spoken, 'named')))) return;
    if (setting && settingFirst(withoutReason(words), true) && (await still(mine, settingsLane(words, spoken)))) return;
    if (named && moment.ours && (await still(mine, bookLane(words, spoken)))) return;
    // "How do I add a signature?" in ZOOD PDF is still shown on the screen, when a command is
    // named outright; a general "how do I …" is never guessed into one of ZOOD's commands.
    if (general && !refused && moment.ours && intentOf(words) === 'show' && (await still(mine, bookLane(words, spoken, false)))) return;
    // A setting, by its name, from anywhere: Settings opens at it.
    if (setting && (await still(mine, settingsLane(words, spoken)))) return;
    // Named by its words, not as a phrase: done when one is clearly meant, offered when a few could be.
    // «صغر حجم الملف» is Compress, and was offered the ring's size: a quick tool said of the file is no setting.
    const ofTheFile = /\b(?:files?|pdfs?|documents?|word|excel|powerpoint)\b|(?:ملف|مستند|بي دي [اإأ]?ف|وورد|[اإأ]كسل|بوربوينت|صور)/.test(words.toLowerCase()) && toolCommand(words) !== null;
    if ((setting || (ofThePage && named && !about && moment.ours && aCommandMayDoIt(words))) && !ofTheFile && (await still(mine, fuzzyLane(words, spoken, moment.ours, setting)))) return;
    // "Change the …" that names no setting we know: Settings, said plainly, never a tool guessed instead.
    if (setting && unknownSetting(words)) {
      uiLog(`ask: no setting matched "${words}"`);
      await settingsLane(words, spoken, true);
      return;
    }
    // Not a tool either: "extract the dates from this" is not Extract pages.
    if ((chosen || !about) && (await still(mine, quickLane(words, spoken, moment, chosen)))) return;
    // Another app: its buttons by their names, before any picture is read.
    if (!chosen && !past && !general && !moment.ours && (await still(mine, controlsLane(words, spoken)))) return;
    // No word rule took it. A question is answered in plain words, shown as
    // they are written (`answer.ts`), with the answer before it when it is a reply.
    const history = plainHistory(fresh ? last : null, Date.now());
    // "How much is the rent?" with the contract open in front is asked of it: then the window is read.
    const ofPaper = !replying && asksOfAPaper(words);
    if (!chosen && refused === null && (replying || asksAGeneralQuestion(words) || onlyAFeeling(words)))
      return await answerNow(words, spoken, moment, { general: !ofPaper, history });
    // Anything else is read by the planner, when it has not been already: what
    // it finds to be a question is answered the same way, a quick tool the
    // words name runs, a fact is kept, and only what is to be done in an app
    // (written, filled, clicked, shown) goes on to the decision below.
    if (plannable && !planned) {
      const steps = await still(mine, planOf(words, moment.files.length));
      if (steps && steps.length > 1) return await runPlan(words, steps, spoken, moment);
      one = steps?.[0] ?? null;
    }
    if (one?.kind === 'answer') return await answerNow(words, spoken, moment, { general: !pointsHere(words) && !ofPaper, history });
    if (one?.kind === 'tool' && one.tool) return await runTool(words, one.tool, spoken);
    if (one?.kind === 'remember') return await remember(words, spoken);
    if (one?.kind === 'web')
      return prefs.web
        ? await research(words, spoken)
        : await answerNow(words, spoken, moment, { general: true, history, unsearched: true });
    setPhase({ kind: 'thinking', words, screen: moment.screen && Boolean(brain.sees) && !general });
    // Words to be read or heard, and Show me or Do it for me, come from the best model there is (`writerFor`).
    const model = about || intentOf(words) || shouldTalk(prefs.talkBack, spoken) ? await still(mine, writerFor(brain, memory)) : brain;
    const screen = moment.screen && Boolean(model.sees) && !general;
    const wallet = await still(mine, loadWallet(t('wallet.me')).catch(() => null));
    const text = general ? '' : await still(mine, wordsOfWindow(moment, model));
    const tapped = !general && (moment.app !== '' || moment.title !== '' || text !== '');
    const documents = await still(mine, lookUp(general ? '' : moment.title, `${text}\n${words}`));
    const sized = aboutSize(words) && (moment.files.length > 0 || moment.ours) ? withSizes(await still(mine, sizesOf(moment)), words) : null;
    notRead.current = (await still(mine, linesOfChosen(words, moment)))?.length ? [] : moment.files.map(baseName);
    const context: Moment = {
      // With nothing chosen they stay none: a quick tool needs a file chosen (`plan.ts`).
      files: moment.files.length ? (sized ?? moment.files) : moment.files,
      screen,
      profiles: wallet?.profiles ?? [],
      window: tapped ? { app: moment.app, title: moment.title, text } : null,
      style: readStyle(),
      documents,
      language: languageOf(words),
    };
    const decide = async (call: string, extra = ''): Promise<Decision | null> => {
      const done = await think(
        call,
        {
          model: model.id,
          messages: [
            { role: 'system', content: withMemory(systemPrompt(context), words, context.language ?? 'en') },
            // A reply or another general question sees the answer before it.
            ...(replying || general ? historyMessages(fresh ? last : null, Date.now()) : []),
            { role: 'user', content: [words, before ? anotherDraft(before) : '', extra].filter(Boolean).join('\n\n') },
          ],
          grammar: decisionGrammar(context),
          maxTokens: 700,
          contextTokens: 8192,
          screen: context.screen,
        },
        DECISION_MS,
      );
      wanted(mine);
      return done.timedOut ? null : readDecision(done.text, context);
    };
    let decision = await decide(`${id}-think`);
    // A reply that is no decision is no reason to say "I didn't catch that": the request is answered in plain words.
    if (!decision) return await answerNow(words, spoken, moment, { general, history });
    if (couldBeUnread && /^(?:answer|write|explain)$/.test(decision.act) && (await still(mine, unreadLane(words, spoken, moment)))) return;
    // Written in another language than it was asked for in: asked once more, and never pasted as if it were right (`tongue.ts`).
    const wrongIn = async (one: Decision): Promise<'ar' | 'en' | null> => {
      const language = languageOf(words);
      if (one.act === 'answer') return wrongLanguage(`${one.say}\n${one.text}`, words, language);
      if (one.act !== 'write') return null;
      const wrong = writtenInAnother(one.text, words, language, text);
      if (!wrong || text || !screen || !moment.readable) return wrong;
      // The model saw the window as a picture: its words say which language a reply there is in.
      windowText.current ??= readWindow().catch(() => '');
      return writtenInAnother(one.text, words, language, await still(mine, windowText.current));
    };
    const needsTheScreen = (text !== '' || screen) && (asksForReply(words) || pointsHere(words));
    /** The letter alone, asked for in a few lines of their own (`letterPrompt`). */
    const letter = async (call: string, into: 'ar' | 'en'): Promise<Decision | null> => {
      const done = await think(
        call,
        {
          model: model.id,
          messages: [
            { role: 'system', content: letterPrompt(into) },
            { role: 'user', content: words },
          ],
          grammar: null,
          maxTokens: 500,
          contextTokens: 4096,
          screen: false,
        },
        DECISION_MS,
      );
      wanted(mine);
      const written = cleanAnswer(done.text);
      // Should it answer in the shape of the first try all the same, its text is the letter.
      const letterOf = written.startsWith('{') ? readDecision(written, context)?.text ?? '' : written;
      return done.timedOut || done.cutOff || !letterOf ? null : { ...decision!, say: '', text: letterOf };
    };
    // Nothing in the draft to read: asked once more, and never pasted as if it were one.
    if (decision.act === 'write' && nothingWritten(decision.text, words)) {
      uiLog('ask: the draft had no words in it: asking once more');
      const again =
        skipping.current || timeLeft(stepClock(), Date.now()) <= RETRY_NEEDS_MS
          ? null
          : await (needsTheScreen ? decide(`${id}-blank-think`, retryLine('blank', languageOf(words))) : letter(`${id}-blank-think`, languageAsked(words) ?? languageOf(words))).catch((error: unknown) => {
              if (era.current !== mine || skipping.current) throw error;
              uiLog(`ask: the second writing failed: ${String(error)}`);
              return null;
            });
      if (!again || again.act !== 'write' || nothingWritten(again.text, words)) {
        verdict.current = answerVerdict('empty', languageOf(words));
        return sayOnly(words, translate(languageOf(words), 'ask.answer.nothing'), spoken);
      }
      decision = again;
    }
    let wrong = await wrongIn(decision);
    if (wrong && !skipping.current && timeLeft(stepClock(), Date.now()) > RETRY_NEEDS_MS) {
      uiLog('ask: written in another language than it was asked for in: asking once more');
      // A letter of its own is asked for in a few lines (`letterPrompt`): told the language again, the lighter model stayed in English.
      const again = await (decision.act === 'write' && !needsTheScreen ? letter(`${id}-again-think`, wrong) : decide(`${id}-again-think`, retryLine('language', wrong))).catch((error: unknown) => {
        if (era.current !== mine || skipping.current) throw error;
        uiLog(`ask: the second writing failed: ${String(error)}`);
        return null;
      });
      const left = again?.act === decision.act ? await wrongIn(again) : wrong;
      if (again && !left) {
        decision = again;
        wrong = null;
      }
    }
    if (decision.act === 'write') decision.text = withoutStrayDash(decision.text, words);
    if (decision.act === 'show' || decision.act === 'do' || decision.act === 'explain')
      return await guide(decision.act, words, decision, moment.ours, spoken, model.id);
    // What it writes beside something that is done or shown never says more than was done (`checks.ts`).
    if (decision.act !== 'answer' && saysItDid(decision.say)) decision.say = '';
    // A quick tool picked for something no tool does («احذف الملفات القديمة» got Compress) is not offered.
    if (decision.act === 'tool' && decision.tool && notForATool(words, decision.tool)) {
      uiLog(`ask: the model picked ${decision.tool} for something else`);
      answeredOnly(words, { ...decision, act: 'answer', tool: null }, spoken, true, 'claim');
      return;
    }
    // And one that is offered is told in the words of what its button does, never in the model's.
    const offer = decision.act === 'tool' && decision.tool ? translate(languageOf(words), 'ask.quick.tool', { tool: toolName(decision.tool, languageOf(words)), count: moment.files.length }) : '';
    if (offer) decision.say = '';
    if (decision.act === 'answer' && answeredOnly(words, decision, spoken, one?.kind === 'do' || (part && plan.current?.steps[plan.current.at]?.kind === 'do'))) return;
    const unread = decision.act === 'answer' ? besideAnswer('', languageOf(words)) : '';
    if (unread) verdict.current = answered(unread);
    // A summary or an answer is said whole, not only its first line; "read this to me" always is.
    const whole = offer || (decision.act === 'answer' && decision.text ? `${decision.say}\n${decision.text}` : decision.say);
    if (readOut && decision.text) void utter(decision.text.slice(0, SPOKEN_MOST));
    else if (shouldTalk(prefs.talkBack, spoken)) void utter([whole.slice(0, SPOKEN_MOST), unread].filter(Boolean).join('\n'));
    if (decision.act === 'write') {
      const unsure = await still(mine, unsureParts(decision.text, [words, text, ...documents.map((line) => line.text)], moment, screen));
      return await place(mine, words, decision.say, decision.text, moment.app, documents.length > 0, unsure, true, wrong, asksForReply(words) ? detailLeftOut(decision.text, text)?.question : '');
    }
    if (decision.act === 'tool')
      return setPhase({
        kind: 'confirm',
        words,
        decision,
        profile: null,
        files: moment.files.length,
      });
    if (decision.act === 'fill') {
      const profile =
        context.profiles.find((one) => one.name === decision.profile) ??
        context.profiles[0] ??
        null;
      return setPhase({ kind: 'confirm', words, decision, profile, files: 0 });
    }
    if (decision.act === 'find') return await showFound(words, decision);
    if (decision.act === 'point')
      await still(
        mine,
        invokeHost('ask_point', { x: decision.x, y: decision.y, label: decision.say }).catch((e: unknown) => {
          onlyLogged('pointing at the screen')(e);
          verdict.current = { end: 'failed', note: translate(languageOf(words), 'ask.check.point.lost') };
        }),
      );
    setPhase({ kind: 'said', words, decision });
  };

  /** One more question to the model about the screen as it is now. */
  const askScreen = async (model: string, system: string, user: string, grammar: string) => {
    asked += 1;
    const id = `ask-${Date.now()}-${asked}-guide`;
    const done = await think(
      id,
      {
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        grammar,
        maxTokens: 600,
        contextTokens: 8192,
        screen: true,
      },
      DECISION_MS,
    );
    return done.text;
  };

  /** ZOOD's pointer to a step, staying there; the island moves aside when it is under it. */
  const pointAt = async (step: Step) => {
    const placed = (await invokeHost('ask_point', {
      x: step.x,
      y: step.y,
      label: step.say,
      guide: true,
    })) as { x: number; y: number };
    if (!guiding.current) return; // Closed while the pointer flew there.
    target.current = placed;
    // A step under the island: the island moves to the bottom, out of its way.
    const box = card.current?.getBoundingClientRect();
    const width = globalThis.screen?.width ?? 0;
    const height = globalThis.screen?.height ?? 0;
    if (box && width && height) {
      const under =
        Math.abs(placed.x - 0.5) * width < box.width / 2 + 40 &&
        placed.y * height < box.height + 60;
      setAside(under);
      await invokeHost('ask_island_aside', { aside: under }).catch(() => undefined);
    }
  };

  /** The step a part names that no words matched, by the small decider, when it is sure. */
  const decided = async (
    part: string,
    question: string,
    options: Record<string, string>,
  ): Promise<string | null> => {
    const model = await quickReady();
    if (!model) return null;
    const ranked = await decide(model, part, question, options).catch(() => null);
    const top = ranked?.[0];
    return top && top.key !== 'none' && top.p >= SURE ? top.key : null;
  };

  /**
   * ZOOD's command book (`book.ts`): inside ZOOD PDF, what was asked is
   * matched to the app's own commands and run in the editor
   * (`shell/askBridge.ts`) — no picture, no model reading the screen. False
   * when a part of the request is not a command, for the models to answer.
   */
  const bookLane = async (words: string, spoken: boolean, guess = true): Promise<boolean> => {
    const mine = era.current;
    const said = intentOf(words);
    // A question about a command ("what does Print do?") is answered, not done.
    if (!said && /[?؟]|^(?:what|why|which|who|is|are|does|ما |ماذا|وش |ايش|ليش|لماذا|هل )/i.test(words.trim()))
      return false;
    const book = (await still(mine, invokeHost('ask_book').catch(() => null))) as { entries?: BookEntry[] } | null;
    const entries = book?.entries ?? [];
    if (entries.length === 0) return false;
    const parts = partsOf(words);
    if (parts.length === 0) return false;
    const steps: BookStep[] = [];
    for (const part of parts) {
      let step = stepOf(part, entries);
      // Only an outright "do it" or "show me" is worth the decider's guess.
      if (!step && said && guess) {
        const id = await still(mine, decided(part, 'Which ZOOD PDF command does the person want?', bookOptions(entries)));
        const entry = id ? entries.find((one) => one.id === id) : undefined;
        if (entry) step = stepFor(entry, part);
      }
      if (!step) return false;
      steps.push(step);
    }
    await runBook(said ?? 'do', words, steps, spoken);
    return true;
  };

  /**
   * Settings by their names (`settingsBook.ts`): "turn on dark mode",
   * "غيّر اللغة للإنجليزي", "make the icons bigger", "change the settings".
   * ZOOD PDF's window comes forward with Settings open at the setting, its
   * row lit, and the change made — or, for Show me, left to the person.
   * False when no setting and no Settings page is named.
   */
  const settingsLane = async (words: string, spoken: boolean, unknown = false, forced?: SettingAsk, note?: TKey): Promise<boolean> => {
    const said = intentOf(words);
    // "What does night reading do?" is answered, not done.
    if (!unknown && !forced && !said && /[?؟]/.test(words)) return false;
    const language = languageOf(words);
    // Looked for in what is asked, not in why: "turn off the glow, it distracts me" (`reason.ts`).
    const asked = forced ?? (unknown ? null : settingAsked(withoutReason(words), true));
    let step: BookStep;
    let named = { name: '', choice: '' };
    if (asked) {
      named = settingWords(asked.entry, asked.value, language);
      step = { id: 'setting', setting: asked.entry.id, value: asked.value, label: named.choice ? `${named.name}: ${named.choice}` : named.name };
    } else {
      const page = unknown ? null : settingsPageAsked(withoutReason(words));
      if (page === undefined) return false;
      step = { id: 'setting', setting: `page:${page ?? 'general'}`, value: null, label: translate(language, 'settings.title') };
    }
    const mine = era.current;
    const live = beginGuide();
    const mode: Intent = said === 'show' ? 'show' : 'do';
    const talks = shouldTalk(readAskPreferences().talkBack, spoken);
    // A choice that keeps less than now loses the rest: said, and done after a yes.
    const away = mode === 'do' ? awayWords(step, language) : '';
    if (away) {
      setPhase({ kind: 'guide', mode, words, say: step.label, step: 1, of: 1, wait: 'confirm', onlyPoints: false, away });
      aloud(`${step.label}. ${away} ${translate(language, 'ask.guide.confirmAway')}`, spoken);
      if ((await waitFor()) === 'stop' || !live()) return true;
    }
    setPhase({ kind: 'guide', mode, words, say: step.label, step: 1, of: 1, wait: mode === 'show' ? 'click' : 'busy', onlyPoints: false });
    if (talks && mode === 'show') void utter(step.label);
    try {
      // From the tray or another app, ZOOD PDF's window comes first.
      wanted(mine);
      if (await invokeHost('ask_open_editor').catch(() => false)) await sleep(2500);
      if (!live()) return true;
      let done: { ran: boolean; reason?: string };
      if (mode === 'show') {
        const clicked = invokeHost('ask_command', { step, mode: 'show' }).then(
          (answer) => answer as { ran: boolean; reason?: string },
          () => ({ ran: false, reason: 'stopped' }),
        );
        done = await Promise.race([clicked, waitFor().then((choice) => ({ ran: choice === 'next', reason: 'said' }))]);
        void invokeHost('ask_command_stop').catch(() => undefined);
      } else {
        done = (await act(mine, 'ask_command', { step, mode: 'do' })) as { ran: boolean; reason?: string };
      }
      if (!live()) return true;
      endGuide();
      if (done.reason === 'said' && !done.ran) return true;
      const vars = { name: named.name, choice: named.choice };
      // A button that resets, deletes or clears is only shown: what it does is said, and nothing is ticked.
      const empties = asked && done.ran && mode === 'do' ? leftToThePerson(asked.entry.id) : null;
      if (empties) {
        verdict.current = answered(translate(language, 'ask.setting.yoursNote'));
        return (sayOnly(words, translate(language, 'ask.setting.yours', { name: named.name, what: translate(language, empties) }), spoken), true);
      }
      // "Fewer undo steps" names no number: the setting is shown, nothing is changed, and no tick says it was.
      if (asked && done.ran && mode === 'do' && asked.value === null && !asksToSee(words)) {
        verdict.current = answered('');
        return (sayOnly(words, translate(language, note ?? 'ask.setting.choose', vars), spoken), true);
      }
      const say = unknown
        ? translate(language, 'ask.setting.unknown')
        : !asked
          ? translate(language, 'ask.setting.page')
        : !done.ran
          ? translate(language, done.reason === 'hidden' ? 'ask.setting.hidden' : 'ask.setting.failed', vars)
          : mode === 'show' || asked.value === null
            ? translate(language, 'ask.setting.here', vars)
            : translate(language, done.reason === 'same' ? 'ask.setting.same' : 'ask.setting.done', vars);
      // No setting by that name, or one that could not be changed: said, with a cross on its line.
      sayOnly(words, note && done.ran ? `${say} ${translate(language, note)}` : say, spoken, unknown || (Boolean(asked) && !done.ran));
    } catch (error) {
      if (!live()) return true;
      endGuide();
      setPhase(problemOf(error));
    }
    return true;
  };

  /** The book's entries now, inside ZOOD PDF; none from another app. */
  const bookNow = async (ours: boolean): Promise<BookEntry[]> =>
    ours ? (((await invokeHost('ask_book').catch(() => null)) as { entries?: BookEntry[] } | null)?.entries ?? []) : [];

  /** Runs what was picked, by its words or by the person's choice. */
  const runPicked = async (picked: Picked, words: string, spoken: boolean) => {
    if (picked.kind === 'book') await runBook(intentOf(words) ?? 'do', words, [picked.step], spoken);
    else await settingsLane(words, spoken, false, picked.ask);
  };

  /**
   * Commands and settings by their words one by one (`fuzzy.ts`): "lock it
   * with a password" is Protect. Done when one is clearly meant; when a few
   * could be, they are offered, and nothing is done until one is chosen.
   * False when none comes close, for the models. `settings` false: the commands alone.
   */
  const fuzzyLane = async (words: string, spoken: boolean, ours: boolean, settings = true): Promise<boolean> => {
    if (!intentOf(words) && /[?؟]|^(?:what|why|which|who|is|are|does|ما |ماذا|وش |ايش|ليش|لماذا|هل )/i.test(words.trim())) return false;
    // A question about the world ("how many days until Ramadan", «متى العيد») is the model's.
    if (asksTheWorld(words)) return false;
    const entries = await still(era.current, bookNow(ours));
    const sure = fuzzyPick(withoutReason(words), entries, true, settings);
    if (sure) {
      await runPicked(sure, words, spoken);
      return true;
    }
    const offers = fuzzyOffers(withoutReason(words), entries, true, settings);
    if (offers.length === 0) return false;
    const language = languageOf(words);
    aloud(
      sayChoices(
        translate(language, 'ask.pick.title'),
        offers.map((offer) => offerName(offer, language)),
        language,
        translate(language, 'ask.pick.other'),
      ),
      spoken,
    );
    setPhase({ kind: 'pick', words, offers, spoken });
    return true;
  };

  /** What an offer is called on its button, in the language of the request. */
  const offerName = (picked: Picked, language: 'ar' | 'en') => {
    if (picked.kind === 'book') return stepWords(picked.step);
    const { name, choice } = settingWords(picked.ask.entry, picked.ask.value, language);
    return choice ? `${name}: ${choice}` : name;
  };

  /** What a step takes away, in the language of the request; '' when nothing (`losing.ts`). */
  const awayWords = (step: BookStep, language: 'ar' | 'en'): string => {
    const away = takesAway(step, getSettings());
    return away ? translate(language, away.key, away.vars) : '';
  };

  /** Runs the book's steps in the editor: one by one, lit; Show me waits for each click. */
  const runBook = async (mode: Intent, words: string, steps: BookStep[], spoken: boolean) => {
    const mine = era.current;
    const live = beginGuide();
    const language = languageOf(words);
    const talks = shouldTalk(readAskPreferences().talkBack, spoken);
    const show = (say: string, step: number, wait: GuideWait) =>
      live() && setPhase({ kind: 'guide', mode, words, say, step, of: steps.length, wait, onlyPoints: false });
    const finish = (say: string, failed = false) => {
      if (!live()) return;
      endGuide();
      // Every step was clicked, by the person or for them.
      acted.current = true;
      sayOnly(words, say, spoken, failed);
    };
    try {
      for (const [index, step] of steps.entries()) {
        const say = stepWords(step);
        if (mode === 'do') {
          const away = awayWords(step, language);
          if (away || asksFirst(step)) {
            if (live()) setPhase({ kind: 'guide', mode, words, say, step: index + 1, of: steps.length, wait: 'confirm', onlyPoints: false, ...(away ? { away } : {}) });
            if (away) aloud(`${say}. ${away} ${translate(language, 'ask.guide.confirmAway')}`, spoken);
            if ((await waitFor()) === 'stop' || !live()) return;
          }
          show(say, index + 1, 'busy');
          if (talks) void utter(say);
          const done = (await act(mine, 'ask_command', { step, mode: 'do' })) as { ran: boolean; reason?: string };
          if (!live()) return;
          if (!done.ran)
            return finish(bookEnding(done.reason === 'page' || done.reason === 'missing' || done.reason === 'failed' || done.reason === 'going' ? done.reason : 'disabled', language, { name: say }), true);
          continue;
        }
        show(say, index + 1, 'click');
        if (talks) void utter(say);
        const clicked = invokeHost('ask_command', { step, mode: 'show' }).then(
          (done) => done as { ran: boolean; reason?: string; menu?: string },
          () => ({ ran: false, reason: 'stopped' }),
        );
        const choice = await Promise.race([clicked, waitFor().then((said) => ({ ran: said === 'next', reason: 'said' }))]);
        void invokeHost('ask_command_stop').catch(() => undefined);
        if (!live()) return;
        if (choice.reason === 'said' && !choice.ran) return;
        if (!choice.ran && choice.reason === 'hidden') {
          // No button on the screen for it (a Mac's menus are the system's): where it is, in words.
          const entry = ((await invokeHost('ask_book').catch(() => null)) as { entries?: BookEntry[] } | null)?.entries?.find(
            (one) => one.id === step.id,
          );
          show(bookEnding('menu', language, { name: say, menu: entry?.menu ?? '' }), index + 1, 'click');
          if ((await waitFor(CLICK_WAITS_MS)) === 'stop' || !live()) return;
        } else if (!choice.ran && choice.reason !== 'said') return finish(bookEnding('missing', language, { name: say }), true);
        await sleep(300);
      }
      finish(ending('done', language));
    } catch (error) {
      if (!live()) return;
      endGuide();
      setPhase(problemOf(error));
    }
  };

  /**
   * Another app's everyday command by its own shortcut (`shortcuts.ts`):
   * pressed in the app that was in front, with Do it for me on; told, as
   * the keys to press, with it off. Closing a tab asks first.
   */
  const shortcutLane = async (words: string, shortcut: Shortcut, spoken: boolean) => {
    const mine = era.current;
    const language = languageOf(words);
    const mac = /mac/i.test(navigator.platform || navigator.userAgent);
    const keys = keysOf(shortcut, mac);
    const name = translate(language, `ask.shortcut.${shortcut}` as TKey);
    if (!readAskPreferences().doForMe) {
      sayOnly(words, translate(language, 'ask.shortcut.tell', { name, keys }), spoken);
      return;
    }
    if (ASKS_FIRST.has(shortcut)) {
      const live = beginGuide();
      setPhase({ kind: 'guide', mode: 'do', words, say: name, step: 1, of: 1, wait: 'confirm', onlyPoints: false });
      if ((await waitFor()) === 'stop' || !live()) return;
      endGuide();
    }
    await act(mine, 'ask_shortcut', { name: shortcut });
    sayOnly(words, translate(language, 'ask.shortcut.done', { name, keys }), spoken);
  };

  /**
   * Other apps, by their buttons' names (`ask/controls.rs`): "click Print",
   * "show me where Share is", "اضغط حفظ ثم إرسال". Each part of the request
   * is matched to a button the window lists, and ZOOD's pointer goes there;
   * Do it for me clicks it, after one Do it for the whole request. False
   * when the first part names no button, for the picture to be read instead.
   */
  const controlsLane = async (words: string, spoken: boolean, how: 'bare' | 'named' | 'guess' = 'guess'): Promise<boolean> => {
    // Bare: a button's name said alone, with no "click" or "show me": only that name, exactly, counts.
    // Named: "click Insert": the first button by its name only. Guess: the decider may pick it.
    const mine = era.current;
    const bare = how === 'bare';
    const said = bare ? (intentOf(words) || asksAboutWords(words) ? null : 'do') : intentOf(words);
    if (!said) return false;
    const parts = partsOf(words);
    if (parts.length === 0 || (bare && (parts.length > 1 || parts[0]!.split(' ').length > 4))) return false;
    const read = async () => {
      // Read once a request: the lanes before the guess ask for the same window's buttons.
      if (controlsRead.current && controlsRead.current.asked === asked && Date.now() - controlsRead.current.at < 3000)
        return controlsRead.current.list;
      const list = await readFresh();
      controlsRead.current = { asked, at: Date.now(), list };
      return list;
    };
    const readFresh = async () => {
      // A window that takes too long to list its buttons is looked at instead; a browser that has
      // only begun to list them (its page comes after its first answer) is asked once more.
      const once = () =>
        Promise.race([
          invokeHost('ask_controls').then((found) => (found as Control[] | null) ?? [], () => [] as Control[]),
          sleep(CONTROLS_WAIT_MS).then(() => [] as Control[]),
        ]);
      const first = await still(mine, once());
      if (first.length >= FEW_CONTROLS) return first;
      await still(mine, sleep(400));
      const again = await once();
      return again.length > first.length ? again : first;
    };
    const pick = async (part: string, controls: Control[]) => {
      const named = controlNamed(part, controls);
      if (named) return named;
      const key = await decided(part, 'Which button should be clicked?', controlOptions(controls));
      return key === null ? null : (controls[Number(key)] ?? null);
    };
    const controls = await still(mine, read());
    if (controls.length === 0) return false;
    const first =
      how === 'bare'
        ? controlNamedAlone(parts[0] ?? '', controls)
        : how === 'named'
          ? controlNamed(parts[0] ?? '', controls)
          : await still(mine, pick(parts[0] ?? '', controls));
    if (!first) return false;
    await runControls(said, words, parts, first, readFresh, pick, spoken);
    return true;
  };

  /** Points at (or clicks) each part's button in turn: see `controlsLane`. */
  const runControls = async (
    said: Intent,
    words: string,
    parts: string[],
    first: Control,
    read: () => Promise<Control[]>,
    pick: (part: string, controls: Control[]) => Promise<Control | null>,
    spoken: boolean,
  ) => {
    const mine = era.current;
    const live = beginGuide();
    const language = languageOf(words);
    const prefs = readAskPreferences();
    const talks = shouldTalk(prefs.talkBack, spoken);
    const acting = said === 'do' && prefs.doForMe;
    const mode: GuideMode = acting ? 'do' : 'show';
    const show = (say: string, step: number, wait: GuideWait) =>
      live() &&
      setPhase({ kind: 'guide', mode, words, say, step, of: parts.length, wait, onlyPoints: said === 'do' && !acting });
    const finish = (say: string, failed = false) => {
      if (!live()) return;
      endGuide();
      // Every step was clicked, by the person or for them.
      acted.current = true;
      sayOnly(words, say, spoken, failed);
    };
    try {
      let control: Control | null = first;
      for (const [index, part] of parts.entries()) {
        if (index > 0) {
          await sleep(600);
          control = await pick(part, await read());
        }
        if (!live()) return;
        if (!control) return finish(bookEnding('notFound', language, { name: part }), true);
        const step = { say: control.name, x: control.x, y: control.y };
        await pointAt(step);
        if (!live()) return;
        if (acting) {
          // Another app: every click asks first. A button's name there is the app's (or a web page's) to choose,
          // so "Continue" may pay or send: no name is trusted to be harmless.
          show(bookEnding('pressIn', language, { name: control.name }), index + 1, 'confirm');
          if ((await waitFor()) === 'stop' || !live()) return;
          show(control.name, index + 1, 'busy');
          if (talks) void utter(control.name);
          await sleep(500);
          let resume = false;
          for (;;) {
            if (!live()) return;
            try {
              await act(mine, 'ask_click', { x: control.x, y: control.y, resume, control: true });
              break;
            } catch (error) {
              if (!String(error).includes('E_MOVED')) throw error;
              show(control.name, index + 1, 'paused');
              if ((await waitFor()) === 'stop' || !live()) return;
              resume = true;
            }
          }
          continue;
        }
        show(control.name, index + 1, 'click');
        if (talks) void utter(control.name);
        void invokeHost('ask_watch_clicks', { on: true }).catch(() => undefined);
        const choice = await waitFor(CLICK_WAITS_MS);
        void invokeHost('ask_watch_clicks', { on: false }).catch(() => undefined);
        if (choice === 'stop' || !live()) return choice === 'stop' && live() ? waitedOut() : undefined;
      }
      finish(ending('done', language));
    } catch (error) {
      if (!live()) return;
      endGuide();
      setPhase(problemOf(error));
    }
  };

  /**
   * Show me, Do it for me and Explain this (`guide.ts`): ZOOD's pointer goes
   * to each step, says it, and waits for the person's click (Show me) or
   * clicks itself — inside ZOOD PDF only, asking first before a step that
   * sends, deletes, pays or signs, and stopping when the person moves the
   * mouse — then looks again for the next step. Explain this walks the
   * parts of the screen in one look. Stop, a tap of the key or closing the
   * island ends it at once.
   */
  const guide = async (
    mode: GuideMode,
    words: string,
    first: Decision,
    ours: boolean,
    spoken: boolean,
    model: string,
  ) => {
    const mine = era.current;
    const live = beginGuide();
    const prefs = readAskPreferences();
    const talks = shouldTalk(prefs.talkBack, spoken);
    const language = languageOf(words);
    const acting = mode === 'do' && ours && prefs.doForMe;
    const onlyPoints = mode === 'do' && !acting;
    const show = (say: string, step: number, of: number, wait: GuideWait) =>
      live() && setPhase({ kind: 'guide', mode, words, say, step, of, wait, onlyPoints });
    const finish = (say: string, failed = false) => {
      if (!live()) return;
      endGuide();
      // The way was lost, or it took too many steps: said, with a cross on its line.
      if (failed) verdict.current = { end: 'failed', note: say };
      // Every step was clicked. What an explanation says is words.
      else if (mode !== 'explain') acted.current = true;
      if (talks) void utter(say);
      setPhase({
        kind: 'said',
        words,
        decision: { ...first, act: 'answer', say, text: '', x: -1, y: -1 },
      });
    };
    const point = pointAt;
    try {
      if (mode === 'explain') {
        show(first.say, 0, 0, 'looking');
        const read = readParts(
          await askScreen(model, explainPrompt(words, language), words, partsGrammar()),
        );
        if (!live()) return;
        if (!read || read.parts.length === 0)
          return finish(read?.say || first.say || ending('lost', language), !read?.say && !first.say);
        const intro = read.say || first.say;
        for (const [index, part] of read.parts.entries()) {
          await point(part);
          if (!live()) return;
          show(
            index === 0 && intro ? `${intro} ${part.say}` : part.say,
            index + 1,
            read.parts.length,
            'telling',
          );
          const heard = Promise.all([
            talks
              ? utter(index === 0 && intro ? `${intro} ${part.say}` : part.say)
              : sleep(readingTime(part.say)),
            sleep(1400),
          ]).then(() => 'next' as const);
          const choice = await Promise.race([heard, waitFor()]);
          if (choice === 'stop' || !live()) return;
          stopSpeaking();
        }
        return finish(intro || ending('explained', language));
      }

      // A goal that itself sends, deletes, pays or signs is asked about once, first.
      if (acting && risky(words)) {
        show(first.say, 1, 0, 'confirm');
        if ((await waitFor()) === 'stop' || !live()) return;
      }
      const taken: string[] = [];
      let step: Step | null = { say: first.say, x: first.x, y: first.y };
      for (let index = 1; step && index <= MAX_STEPS; index += 1) {
        await point(step);
        if (!live()) return;
        if (acting) {
          if (risky(step.say)) {
            show(step.say, index, 0, 'confirm');
            if ((await waitFor()) === 'stop' || !live()) return;
          }
          show(step.say, index, 0, 'busy');
          // The pointer lands and the step is said before the click.
          await Promise.all([
            talks ? Promise.race([utter(step.say), sleep(2600)]) : undefined,
            sleep(1100),
          ]);
          let resume = false;
          for (;;) {
            if (!live()) return;
            try {
              await act(mine, 'ask_click', { x: step.x, y: step.y, resume });
              break;
            } catch (error) {
              if (!String(error).includes('E_MOVED')) throw error;
              show(step.say, index, 0, 'paused');
              if ((await waitFor()) === 'stop' || !live()) return;
              resume = true;
              show(step.say, index, 0, 'busy');
            }
          }
          await sleep(900);
        } else {
          show(step.say, index, 0, 'click');
          if (talks) void utter(step.say);
          void invokeHost('ask_watch_clicks', { on: true }).catch(() => undefined);
          const choice = await waitFor(CLICK_WAITS_MS);
          void invokeHost('ask_watch_clicks', { on: false }).catch(() => undefined);
          if (choice === 'stop' || !live())
            return choice === 'stop' && live() ? waitedOut() : undefined;
          // What the click opened has time to show.
          await sleep(700);
        }
        // Stopped in that time: what opened is not looked at.
        if (!live()) return;
        taken.push(step.say);
        show(step.say, index, 0, 'looking');
        await invokeHost('ask_look_again');
        if (!live()) return;
        const next = readNextStep(
          await askScreen(
            model,
            nextStepPrompt(words, taken, acting ? 'do' : 'show', language),
            'What is the next step?',
            stepGrammar(),
          ),
        );
        if (!live()) return;
        if (!next) return finish(ending('lost', language), true);
        if (next.done) return finish(next.say || ending('done', language));
        step = next.step;
      }
      finish(ending('tooMany', language), true);
    } catch (error) {
      if (!live()) return;
      endGuide();
      request.current = null;
      setPhase(problemOf(error));
    }
  };

  /** The tap's draft, from the host's event. */
  const onDraft = useEffectEvent(() => void draft());

  /** A quick tool's report: it ends the wait of the step that started it, or is kept for a step about to wait. */
  const onToolDone = useEffectEvent((report: ToolDone) => {
    const waiting = toolWait.current;
    if (waiting && waiting.ticket === report.ticket) {
      toolWait.current = null;
      waiting.resolve(report);
    } else toolEarly.current = report;
  });

  /** Speaking: the recording as words, then the request. */
  const hear = useEffectEvent(async (seconds: number) => {
    const mine = era.current;
    asked += 1;
    const id = `ask-${Date.now()}-${asked}-ear`;
    try {
      setPhase({ kind: 'hearing' });
      const memory = await still(mine, machineMemoryGiB());
      const ear = await still(mine, readyEar(memory).catch(() => undefined));
      if (!ear) return setPhase({ kind: 'problem', message: 'ask.problem.models' });
      request.current = id;
      const langs = answerLanguages(heldTurn() ?? lastTurn.current, seconds, Date.now());
      const hear = async (as: string[] | null) =>
        ((await still(mine, invokeHost('ask_transcribe', { id, model: ear.id, words: readAskPreferences().words, ...(as ? { langs: as } : {}) }))) as string).trim();
      let words = await hear(langs);
      const again = readAgainAs(langs, words);
      if (again) words = settledAnswer(words, await hear(again));
      request.current = null;
      if (!words) return setPhase({ kind: 'problem', message: 'ask.problem.notHeard' });
      await respond(words, true);
    } catch (error) {
      failed(mine, error);
    }
  });

  useEffect(() => {
    const restart = (answers = false) => {
      // A question on the card waits for what is said or typed next: it may be its answer.
      if (!answers || !holdNow()) {
        endGuideNow();
        // A new request: the one before, its list and its card, are let go of.
        dropRunNow();
        stopActingNow(false);
      }
      setCalled((count) => count + 1);
      shut.current = false;
      // Said once, with the first request after it happened: the lighter model has taken over here.
      setStruckNotice(struckToTell().length > 0);
      window.clearTimeout(leaveTimer.current);
      setLeaving(false);
      void invokeHost('ask_notch').then(
        (found) => setNotch(keepNotch((found as Notch | null) ?? null)),
        () => setNotch(keepNotch(null)),
      );
      stopSpeaking();
      if (request.current)
        void invokeHost('ai_cancel', { id: request.current }).catch(() => undefined);
      request.current = null;
      windowText.current = null;
      setCopied(false);
      setReadingOut(false);
    };
    const stops = [
      onHostEvent<{ screen: boolean; tapped?: boolean }>('ask://listen', (payload) => {
        restart(true);
        listening.current = true;
        setLevel(0);
        setBars([]);
        const tapped = payload.tapped === true;
        quiet.current = tapped ? watchQuiet(performance.now()) : null;
        lastTapped.current = tapped;
        setPhase({ kind: 'listening', screen: payload.screen, tapped });
        warmQuick();
      }),
      onHostEvent<number>('ask://level', (value) => {
        setLevel((before) => before * 0.4 + value * 0.6);
        setBars((before) => pushLevel(before, value));
        if (quiet.current && quietEnough(quiet.current, performance.now(), value)) {
          quiet.current = null;
          void invokeHost('ask_stop').catch(() => undefined);
        }
      }),
      onHostEvent<{ seconds: number; short: boolean; problem?: string }>('ask://heard', (heard) => {
        const tapped = quiet.current !== null || lastTapped.current;
        // Ended by the quiet after the words: that wait was not speaking.
        const waited = quiet.current === null && tapped ? QUIET_AFTER_START_MS / 1000 : 0;
        quiet.current = null;
        // Closed, or typing instead, while the microphone was closing: what it heard is not taken.
        const wanted = listening.current;
        listening.current = false;
        if (!wanted && !heard.problem) return;
        if (heard.problem) {
          uiLog(`ask: the microphone: ${heard.problem.slice(0, 300)}`);
          return setPhase({ kind: 'problem', ...problemWords(`E_MIC: ${heard.problem}`) });
        }
        if (heard.short) return setPhase({ kind: 'short', tapped });
        void hear(heard.seconds - waited);
      }),
      onHostEvent<{ x: number; y: number }>('ask://clicked', onClicked),
      // A quick tool run as a step of a list says how it ended (`quick.rs`).
      onHostEvent<ToolDone>('ask://tool-done', onToolDone),
      // The keys again while it waits for typing, from another window.
      onHostEvent('ask://hide', () => closeLater()),
      onHostEvent('ask://esc', () => closeLater()),
      onHostEvent<{ kind: 'draft' | 'type'; screen: boolean }>('ask://tap', (tap) => {
        restart(tap.kind === 'type');
        if (tap.kind === 'type') {
          setTyped('');
          setPhase({ kind: 'typing' });
          warmQuick();
          // The recogniser starts while the person types.
          if (tap.screen) warmUp();
          return;
        }
        onDraft();
      }),
      // Last: anything said while this page loaded comes now, to the listeners above.
      announceReady(),
    ];
    return () => stops.forEach((stop) => stop());
  }, []);

  // Which models this computer could not carry (`ai_health.rs`): they are not
  // chosen here any more, and the first request after says so, once. Read
  // again when one is chosen again in Settings, so it answers from then on.
  useEffect(() => (isTauriHost() ? followStruck() : undefined), []);

  // A minute after the app starts, a computer set up with an older brain gets
  // its newer one in the background; the older one answers until it is here.
  useEffect(() => {
    if (!isTauriHost()) return;
    const timer = window.setTimeout(() => {
      void machineMemoryGiB()
        .then(async (memory) => {
          if (!(await upgradeBrain(memory))) return;
          uiLog('ask: newer brain downloaded');
          // Tell the host again, so the keys and the microphone use it now.
          await configureAsk(readAskPreferences(), memory);
        })
        .catch(() => undefined);
    }, 60_000);
    return () => window.clearTimeout(timer);
  }, []);

  /** For what a press on the card begins: its error, said on that card and on no later one. */
  const orSay = () => {
    const mine = era.current;
    return (error: unknown) => failed(mine, error);
  };

  /** While listening: the person would rather type. */
  const typeInstead = () => {
    quiet.current = null;
    listening.current = false;
    setTyped('');
    setPhase({ kind: 'typing' });
    void invokeHost('ask_type_instead').catch(() => undefined);
  };

  const doIt = (decision: Decision, profile: WalletProfile | null) => {
    stopSpeaking();
    const run = plan.current;
    const words = run ? (run.steps[run.at]?.words ?? run.words) : '';
    if (decision.act === 'tool' && decision.tool) {
      // The tool runs as a step: the island stays to say how it ended.
      void runTool(words, decision.tool, false).catch(orSay());
    } else if (decision.act === 'fill' && profile) {
      const parts = decision.fields.map((field) => valueOf(profile, field));
      void act(era.current, 'ask_type', { parts }).then(() => {
        const now = plan.current;
        // Typed where the cursor is. A list goes on to its next step; asked alone, the island gets out of the way.
        if (now && !now.solo) return sayOnly(words, decision.say, false);
        if (now) {
          now.noted = now.at;
          now.ends[now.at] = 'done';
          now.notes[now.at] = '';
          now.files[now.at] = [];
          finishRun(now, { kind: 'said', words, decision: { ...decision, act: 'answer', text: '' } });
        }
        leave();
      }, orSay());
    }
  };

  /** The presentation's questions, with the topic already said filled in. */
  const startDeck = (words: string, spoken: boolean) => {
    aloud(translate(languageOf(words), 'ask.deck.ask'), spoken);
    setPhase({ kind: 'deck', words, topic: deckTopic(words), notes: '', size: 8, look: 'zood', working: false });
    // The island takes the keyboard, as it does for typing.
    void invokeHost('ask_type_instead').catch(() => undefined);
  };

  /**
   * Writes the slides with the best model there is, builds the file and
   * saves it. The saved file is looked at again on the disk before it is
   * said to be ready (`ask/made.rs`). Asked for alone, it is opened too; in
   * a list it is kept, with Open on the card, and the list goes on.
   */
  const makeDeck = async (asked: Extract<Phase, { kind: 'deck' }>) => {
    stopSpeaking();
    // Pressed on a card already closing: nothing is begun.
    if (shut.current) return;
    const mine = era.current;
    soloIs('file', undefined, 'powerpoint');
    setPhase({ ...asked, working: true });
    const language = languageOf(`${asked.topic} ${asked.notes}`.trim() || asked.words);
    const id = `ask-deck-${Date.now()}`;
    try {
      const prefs = readAskPreferences();
      const memory = await still(mine, machineMemoryGiB());
      const model = await still(mine, writerFor(chosenBrain(prefs, memory), memory));
      const done = await think(
        id,
        {
          model: model.id,
          messages: [
            { role: 'system', content: deckPrompt(asked.size, language) },
            { role: 'user', content: deckRequest(asked.topic, asked.notes, asked.source) },
          ],
          grammar: deckGrammar(asked.size),
          maxTokens: 300 + asked.size * 180,
          contextTokens: 8192,
          screen: false,
        },
        SLIDES_MS,
      );
      if (era.current !== mine) return;
      const deck = done.timedOut ? null : readDeck(done.text, asked.size);
      if (!deck) return setPhase({ kind: 'problem', message: done.timedOut ? 'ask.problem.timeout' : 'ask.deck.failed' });
      const rtl = language === 'ar';
      const [cover, page] = await still(mine, Promise.all([drawBackground(asked.look, 'cover', rtl), drawBackground(asked.look, 'page', rtl)]));
      const file = deckFile(deck, asked.look, rtl, (kind) => (kind === 'cover' ? cover : page), canvasMeasure());
      wanted(mine);
      const listed = plan.current !== null && !plan.current.solo;
      // Saved and opened only while it is still wanted: Esc while the file was being made used to open it all the same.
      const path = await saveDeck(file, deck.title, 'pptx', !listed);
      const made = await madeVerdict(path, language);
      if (era.current !== mine) return;
      const good = made.found.end === 'done';
      const say = good
        ? translate(language, listed ? 'ask.deck.saved' : 'ask.deck.done', { title: deck.title, count: deck.slides.length + 1 })
        : made.found.note;
      if (plan.current) verdict.current = made.found;
      else if (good) addMade(made.file);
      aloud(say, false);
      setPhase({ kind: 'decked', words: asked.words, say, ...(made.found.files?.length ? { file: made.file } : {}) });
    } catch (error) {
      failed(mine, error);
    }
  };

  /**
   * An answer kept as a PDF, a Word file or an Excel sheet, saved in
   * Documents › ZOOD PDF. The saved file is looked at again on the disk
   * before it is said to be there (`ask/made.rs`). Asked for alone, it is
   * opened too; in a list it is kept, with Open on the card.
   */
  const keepAs = async (kind: AnswerFileKind, words: string, answer: string) => {
    stopSpeaking();
    // Pressed on a card already closing: nothing is begun.
    if (shut.current) return;
    const mine = era.current;
    soloIs('file', undefined, kind === 'docx' ? 'word' : kind === 'xlsx' ? 'excel' : 'pdf');
    setMaking(kind);
    const language = languageOf(words || answer);
    try {
      const title = answerTitle(words, translate(language, 'ask.file.untitled'));
      const bytes = await still(mine, answerFile(kind, title, answer, getSharedCoreClient()));
      const listed = plan.current !== null && !plan.current.solo;
      // Saved and opened only while it is still wanted: Esc while the file was being made used to open it all the same.
      const path = await saveDeck(bytes, title, kind, !listed);
      const made = await madeVerdict(path, language);
      if (era.current !== mine) return;
      const good = made.found.end === 'done';
      const done: TKey = listed
        ? kind === 'pdf'
          ? 'ask.file.savedPdf'
          : kind === 'xlsx'
            ? 'ask.file.savedExcel'
            : 'ask.file.savedWord'
        : kind === 'pdf'
          ? 'ask.file.donePdf'
          : kind === 'xlsx'
            ? 'ask.file.doneExcel'
            : 'ask.file.doneWord';
      const say = good ? translate(language, done, { title }) : made.found.note;
      if (plan.current) verdict.current = made.found;
      else if (good) addMade(made.file);
      aloud(say, false);
      setPhase({ kind: 'decked', words, say, ...(made.found.files?.length ? { file: made.file } : {}) });
    } catch (error) {
      failed(mine, error);
    } finally {
      setMaking(null);
    }
  };

  /** An answer made a presentation: the deck's questions, with the answer to build it from. */
  const deckFromAnswer = (words: string, answer: string) => {
    stopSpeaking();
    setPhase({
      kind: 'deck',
      words,
      topic: answerTitle(words, ''),
      notes: '',
      size: 5,
      look: 'zood',
      working: false,
      source: answer,
    });
    void invokeHost('ask_type_instead').catch(() => undefined);
  };

  /** "Keep it as": PDF, Word or PowerPoint, under an answer. */
  const fileButtons = (words: string, answer: string) => (
    <div className="ask-keep">
      <span className="ask-detail">{t('ask.file.keepAs')}</span>
      <button type="button" className="ask-cancel" disabled={making !== null} onClick={() => void keepAs('pdf', words, answer)}>
        {making === 'pdf' ? <Loader className="spin" /> : <FileText />} PDF
      </button>
      <button type="button" className="ask-cancel" disabled={making !== null} onClick={() => void keepAs('docx', words, answer)}>
        {making === 'docx' ? <Loader className="spin" /> : <FileType />} Word
      </button>
      <button type="button" className="ask-cancel" disabled={making !== null} onClick={() => void keepAs('xlsx', words, answer)}>
        {making === 'xlsx' ? <Loader className="spin" /> : <FileSpreadsheet />} Excel
      </button>
      <button type="button" className="ask-cancel" disabled={making !== null} onClick={() => deckFromAnswer(words, answer)}>
        <Presentation /> PowerPoint
      </button>
    </div>
  );

  const tidyNow = (words: string, preview: TidyPreview) => {
    stopSpeaking();
    setPhase({ kind: 'tidy', words, preview, working: true });
    const language = languageOf(words);
    void act(era.current, 'ask_tidy_apply').then(
      (count) =>
        setPhase({
          kind: 'tidied',
          words,
          say: translate(language, 'ask.tidy.done', {
            count: count as number,
            folder: preview.folderName,
          }),
          undo: (count as number) > 0,
        }),
      orSay(),
    );
  };

  const untidy = (words: string) => {
    const language = languageOf(words);
    void act(era.current, 'ask_tidy_undo').then(
      (count) =>
        setPhase({
          kind: 'tidied',
          words,
          say: translate(language, 'ask.tidy.undone', { count: count as number }),
          undo: false,
        }),
      orSay(),
    );
  };

  const copy = (text: string) => {
    void invokeHost('ask_copy', { text }).then(() => setCopied(true), orSay());
  };

  /** Reads an answer out, whatever the talk-back setting; pressed again, stops. */
  const readOut = (text: string) => {
    if (readingOut) {
      stopSpeaking();
      setReadingOut(false);
      return;
    }
    setReadingOut(true);
    void utter(text).finally(() => setReadingOut(false));
  };

  /** Copy and Read, under every answer that has words to keep or hear. */
  const answerButtons = (text: string) => (
    <>
      <button type="button" className="ask-cancel" onClick={() => copy(text)}>
        {copied ? <Check /> : <Copy />} {t(copied ? 'ask.copied' : 'ask.copy')}
      </button>
      <button type="button" className="ask-cancel" aria-pressed={readingOut} onClick={() => readOut(text)}>
        {readingOut ? <VolumeX /> : <Volume2 />} {t(readingOut ? 'ask.stopReading' : 'ask.read')}
      </button>
    </>
  );

  const submit = () => {
    const words = typed.trim();
    if (!words) return;
    setTyped('');
    void respond(words, false);
  };

  const words =
    phase.kind === 'confirm' ||
    phase.kind === 'found' ||
    phase.kind === 'said' ||
    phase.kind === 'choose' ||
    phase.kind === 'pick' ||
    phase.kind === 'tidy' ||
    phase.kind === 'tidied' ||
    phase.kind === 'thinking' ||
    phase.kind === 'answering' ||
    phase.kind === 'researching' ||
    phase.kind === 'tooling' ||
    phase.kind === 'placed' ||
    phase.kind === 'deck' ||
    phase.kind === 'decked'
      ? phase.words
      : '';
  const lang = words ? languageOf(words) : null;
  // What was asked, quoted once on the card. A list of several steps shows each step's own words
  // instead; a request that is one thing keeps its words when it ends in a problem.
  const quoted =
    planView && !planView.solo ? '' : words || (planView && phase.kind === 'problem' ? planView.words : '');
  const busy =
    phase.kind === 'hearing' ||
    phase.kind === 'thinking' ||
    phase.kind === 'answering' ||
    phase.kind === 'researching' ||
    phase.kind === 'tooling' ||
    (phase.kind === 'tidy' && phase.working) ||
    phase.kind === 'reading' ||
    phase.kind === 'drafting';
  const guideTitle = (guiding: Extract<Phase, { kind: 'guide' }>) => {
    const name = t(
      guiding.mode === 'explain'
        ? 'ask.guide.explainTitle'
        : guiding.mode === 'do' && !guiding.onlyPoints
          ? 'ask.guide.doTitle'
          : 'ask.guide.showTitle',
    );
    if (guiding.mode === 'explain')
      return guiding.of
        ? `${name} · ${t('ask.guide.partOf', { n: guiding.step, of: guiding.of })}`
        : name;
    return guiding.step ? `${name} · ${t('ask.guide.stepN', { n: guiding.step })}` : name;
  };
  // The list as the card shows it, in the language of the request.
  const listLang = planView ? languageOf(planView.words) : 'en';
  const listDir = listLang === 'ar' ? 'rtl' : 'ltr';
  /** Every step has ended: this is the request's last card. */
  const over = planView !== null && planView.at >= planView.steps.length;
  /** A step is being done. */
  const active = planView !== null && !over && planView.ends[planView.at] === undefined;
  const madeFiles = planView ? [...new Map(planView.files.flat().map((file) => [file.path, file])).values()] : [];
  const deckedFile = phase.kind === 'decked' ? phase.file : undefined;
  // The result the last card shows again under the list: the one picked, or the newest one
  // when the card's own last line is not that result already.
  const phaseShows = phase.kind === 'said';
  const newest = planView?.results[planView.results.length - 1] ?? null;
  const shown =
    !planView || !over || planView.solo || shownAt === -1
      ? null
      : shownAt !== null
        ? (planView.results.find((one) => one.at === shownAt) ?? null)
        : newest && !(phaseShows && newest.at === planView.steps.length - 1)
          ? newest
          : null;
  /** Open and Show in folder, for a file Ask ZOOD made. */
  const madeButtons = (file: MadeFile, language: 'ar' | 'en') => (
    <>
      <button type="button" className="ask-cancel" onClick={() => openMade(file, false)}>
        <FileText /> {translate(language, 'ask.made.open')}
      </button>
      <button type="button" className="ask-cancel" onClick={() => openMade(file, true)}>
        <FolderOpen /> {translate(language, 'ask.made.show')}
      </button>
    </>
  );
  /** Said beside a made file that could not be opened: it is not there any more. */
  const goneNote = (file: MadeFile, language: 'ar' | 'en') =>
    goneFile === file.path && (
      <span className="ask-detail" role="alert">
        {translate(language, 'ask.made.gone')}
      </span>
    );
  const mac = onMac();
  const tapKey = isolate(
    tapKeyLabel(readAskPreferences().tapKey, mac, uiLang === 'ar' ? 'ar' : 'en'),
  );

  return (
    <div
      className={[
        'ask-island',
        `ask-${phase.kind}`,
        notch && !aside ? 'has-notch' : '',
        aside ? 'is-aside' : '',
        leaving ? 'is-leaving' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={
        (notch
          ? { '--notch-w': `${notch.width}px`, '--notch-h': `${notch.height}px` }
          : undefined) as unknown as React.CSSProperties
      }
      ref={card}
      role="status"
      aria-live="polite"
      hidden={phase.kind === 'idle'}
    >
      <div className="ask-head">
        <span
          className="ask-orb"
          style={{ '--level': phase.kind === 'listening' ? level : 0 } as React.CSSProperties}
          aria-hidden="true"
        >
          {busy ? (
            <Loader className="spin" />
          ) : phase.kind === 'typing' ? (
            <Keyboard />
          ) : phase.kind === 'placed' ? (
            <PenLine />
          ) : phase.kind === 'ideas' ? (
            <Sparkles />
          ) : phase.kind === 'guide' ? (
            phase.wait === 'looking' ? (
              <Loader className="spin" />
            ) : (
              <MousePointerClick />
            )
          ) : (
            <Mic />
          )}
        </span>
        <span className="ask-title">
          {phase.kind === 'listening'
            ? t(phase.screen ? 'ask.listeningScreen' : 'ask.listening')
            : phase.kind === 'short'
              ? phase.tapped
                ? t('ask.tapToTalk', { tap: tapKey })
                : t('ask.holdToTalk')
              : phase.kind === 'hearing'
                ? t('ask.hearing')
                : phase.kind === 'thinking'
                  ? t(phase.screen ? 'ask.lookingAndThinking' : 'ask.thinking')
                  : phase.kind === 'answering'
                  ? t('ask.answering')
                  : phase.kind === 'researching'
                  ? t(`ask.web.${phase.step}`, { count: phase.count })
                  : phase.kind === 'tooling'
                  ? t(phase.waits ? 'ask.tool.waiting' : 'ask.tool.working', { tool: t(TOOL_NAME[phase.tool]), count: phase.count })
                  : phase.kind === 'reading'
                    ? t('ask.reading')
                    : phase.kind === 'drafting'
                      ? phase.app
                        ? t('ask.draftingIn', { app: phase.app })
                        : t('ask.drafting')
                      : phase.kind === 'placed'
                        ? phase.held
                          ? t('ask.heldTitle')
                          : phase.app
                          ? t('ask.placedIn', { app: phase.app })
                          : t('ask.placed')
                        : phase.kind === 'typing'
                          ? t('ask.typeTitle')
                          : phase.kind === 'guide'
                            ? guideTitle(phase)
                            : phase.kind === 'problem'
                              ? t(phase.message)
                              : t('ask.settings.title')}
        </span>
        <button
          type="button"
          className="ask-close"
          aria-label={t('ask.close')}
          onClick={() => close()}
        >
          <X />
        </button>
      </div>
      {phase.kind === 'listening' && (
        <div className="ask-listen">
          <span className="ask-wave" dir="ltr" aria-hidden="true">
            {Array.from({ length: 24 }, (_, index) => {
              const value = bars[bars.length - 24 + index] ?? 0;
              return <i key={index} style={{ '--h': value.toFixed(3) } as React.CSSProperties} />;
            })}
          </span>
          <p className="ask-detail">
            {phase.tapped ? t('ask.tapAgain', { tap: tapKey }) : t('ask.letGo')}
          </p>
          {phase.tapped && (
            <div className="ask-actions">
              <button
                type="button"
                className="ask-do"
                onClick={() => {
                  quiet.current = null;
                  void invokeHost('ask_stop').catch(() => undefined);
                }}
              >
                <Square /> {t('ask.done')}
              </button>
              <button type="button" className="ask-cancel" onClick={typeInstead}>
                <Keyboard /> {t('ask.typeInstead')}
              </button>
            </div>
          )}
        </div>
      )}
      {struckNotice && phase.kind !== 'listening' && (
        <p className="ask-notice" role="note">
          {t('ask.struck.notice')}
        </p>
      )}
      {phase.kind === 'problem' && phase.hint && <p className="ask-detail">{t(phase.hint)}</p>}
      {phase.kind === 'problem' && IN_SETTINGS.has(phase.message) && (
        <div className="ask-actions">
          <button type="button" className="ask-do" onClick={() => openSettingsAt('page:ai', t('settings.title'), () => setPhase({ kind: 'problem', message: 'ask.problem.editor' }))}>
            {t('ask.openSettings')}
          </button>
        </div>
      )}
      {phase.kind === 'guide' && (
        <div className="ask-plan ask-guide-card">
          <p className="ask-words" dir="auto">
            {languageOf(phase.words) === 'ar' ? `«${phase.words}»` : `“${phase.words}”`}
          </p>
          {phase.say && (
            <p className="ask-say" dir="auto">
              {phase.say}
            </p>
          )}
          {phase.away && (
            <p className="ask-say" dir="auto">
              {phase.away}
            </p>
          )}
          <p className="ask-detail">
            {phase.wait === 'click'
              ? t(phase.onlyPoints ? 'ask.guide.onlyPoints' : 'ask.guide.clickThere')
              : phase.wait === 'looking'
                ? t('ask.guide.looking')
                : phase.wait === 'busy'
                  ? t('ask.guide.clicking')
                  : phase.wait === 'confirm'
                    ? t(phase.away || !(risky(phase.say) || risky(phase.words)) ? 'ask.guide.confirmAway' : 'ask.guide.confirm')
                    : phase.wait === 'paused'
                      ? t('ask.guide.paused')
                      : t('ask.guide.telling')}
          </p>
          <div className="ask-actions">
            {phase.wait === 'confirm' && (
              <button type="button" className="ask-do" onClick={() => answer('next')}>
                <Check /> {t('ask.guide.doStep')}
              </button>
            )}
            {phase.wait === 'paused' && (
              <button type="button" className="ask-do" onClick={() => answer('next')}>
                <Play /> {t('ask.guide.goOn')}
              </button>
            )}
            {(phase.wait === 'click' || phase.wait === 'telling') && (
              <button type="button" className="ask-do" onClick={() => answer('next')}>
                <SkipForward className="ask-flip" />{' '}
                {t(phase.wait === 'click' ? 'ask.guide.didIt' : 'ask.guide.next')}
              </button>
            )}
            <button type="button" className="ask-cancel" onClick={() => close()}>
              <Square /> {t('ask.guide.stop')}
            </button>
          </div>
        </div>
      )}
      {phase.kind === 'typing' && (
        <form noValidate
          className="ask-type"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <textarea
            ref={field}
            dir="auto"
            rows={2}
            value={typed}
            placeholder={t('ask.typePlaceholder')}
            aria-label={t('ask.typeTitle')}
            onChange={(event) => setTyped(event.target.value.slice(0, 2000))}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                submit();
              }
            }}
          />
          <button
            type="submit"
            className="ask-send"
            aria-label={t('ask.send')}
            disabled={!typed.trim()}
          >
            <Send />
          </button>
        </form>
      )}
      {planView && (
        <ol
          className="ask-steps"
          dir={listDir}
          aria-label={translate(listLang, planView.solo ? 'ask.plan.one' : 'ask.plan.title', { count: planView.steps.length })}
        >
          {planView.steps.map((step, i) => {
            const end = planView.ends[i];
            const isNow = end === undefined && i === planView.at;
            // A result this step left, when the card's own last line is not that result already.
            const result =
              over && !planView.solo && !(phaseShows && i === planView.steps.length - 1)
                ? planView.results.find((one) => one.at === i)
                : undefined;
            return (
              <li
                key={`${i}-${step.kind}`}
                className={end === 'done' ? 'is-done' : end === 'answered' ? 'is-answered' : end ? 'is-failed' : isNow ? 'is-now' : over ? 'is-missed' : undefined}
              >
                <span className="ask-step-mark" aria-hidden="true">
                  {end === 'done' ? <Check /> : end === 'answered' ? <MessageSquareText /> : end === 'failed' ? <X /> : end === 'stopped' ? <Square /> : isNow ? <Loader className="spin" /> : i + 1}
                </span>
                <span className="ask-step-body">
                  <span className="ask-step-line">
                    <span className="ask-step-kind">
                      {planView.reading && isNow ? translate(listLang, 'ask.step.reading') : stepName(step, listLang)}
                    </span>
                    {!planView.solo && step.words && (
                      <>
                        <span className="ask-step-dot" aria-hidden="true">
                          ·
                        </span>
                        <span className="ask-step-detail" dir="auto">
                          {step.words.replace(/\s*\n\s*/g, ' · ')}
                        </span>
                      </>
                    )}
                    {end && <span className="ask-sr">{translate(listLang, `ask.plan.end.${end}` as TKey)}</span>}
                    {isNow && !(planView.solo && planView.waits) && (
                      <span className="ask-step-clock" dir="auto">
                        {clock(Math.max(0, now - planView.stepAt))} · {translate(listLang, 'ask.plan.limit', { limit: clock(planView.limitMs) })}
                      </span>
                    )}
                  </span>
                  {planView.notes[i] && (
                    <span className="ask-step-note" dir="auto">
                      {planView.notes[i]}
                    </span>
                  )}
                  {result && (
                    <button type="button" className="ask-step-show" onClick={() => setShownAt(shown?.at === i ? -1 : i)}>
                      {translate(listLang, shown?.at === i ? 'ask.plan.hide' : 'ask.plan.show')}
                    </button>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      {planView && !planView.solo && over && (
        <p className="ask-tally" dir={listDir}>
          {tallyWords(planView.ends, planView.steps.length, listLang)}
        </p>
      )}
      {planView && active && (!planView.solo || !planView.waits) && (
        <div className="ask-actions">
          <button type="button" className="ask-cancel" disabled={stopping} onClick={() => stopStep('person')}>
            {stopping ? <Loader className="spin" /> : planView.solo ? <Square /> : <SkipForward className="ask-flip" />}{' '}
            {translate(listLang, stopping ? 'ask.plan.stopping' : planView.solo ? 'ask.plan.stop' : 'ask.plan.skip')}
          </button>
        </div>
      )}
      {madeFiles.length > 0 && (
        <div className="ask-made" dir={listDir}>
          <p className="ask-detail">{translate(listLang, 'ask.plan.files')}</p>
          <ul>
            {madeFiles.map((file) => (
              <li key={file.path}>
                <span className="ask-made-name" dir="auto" title={file.path}>
                  {file.name}
                </span>
                <span className="ask-made-actions">{madeButtons(file, listLang)}</span>
                {goneNote(file, listLang)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {quoted && (
        <p className="ask-words" dir="auto">
          {languageOf(quoted) === 'ar' ? `«${quoted}»` : `“${quoted}”`}
        </p>
      )}
      {(phase.kind === 'confirm' || phase.kind === 'found' || phase.kind === 'said') &&
        phase.decision.say && (
          <p className="ask-say" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
            {phase.kind === 'said' && phase.decision.act === 'point' && (
              <MousePointerClick className="ask-inline-icon" />
            )}
            {phase.decision.say}
          </p>
        )}
      {phase.kind === 'said' && phase.wrote && (
        <div className="ask-wrote">
          <button type="button" className="ask-step-show" aria-expanded={wroteShown === phase.wrote} onClick={() => setWroteShown(wroteShown === phase.wrote ? null : phase.wrote!)}>
            {t(wroteShown === phase.wrote ? 'ask.wrote.hide' : 'ask.wrote.show')}
          </button>
          {wroteShown === phase.wrote && <AnswerText text={phase.wrote} />}
        </div>
      )}
      {phase.kind === 'answering' && (
        <div className="ask-plan" aria-live="off">
          <AnswerText text={phase.text} />
        </div>
      )}
      {phase.kind === 'said' && phase.decision.text && (
        <div className="ask-plan">
          <AnswerText text={phase.decision.text} />
          <div className="ask-actions">
            <button
              type="button"
              className="ask-do"
              onClick={() =>
                void place(era.current, phase.words, phase.decision.say, phase.decision.text, '').catch(orSay())
              }
            >
              <ClipboardPaste /> {t('ask.putAtCursor')}
            </button>
            {answerButtons(phase.decision.text)}
          </div>
          {phase.decision.act === 'answer' && fileButtons(phase.words, phase.decision.text)}
        </div>
      )}
      {phase.kind === 'said' && !phase.decision.text && phase.decision.act === 'answer' && phase.decision.say && (
        <div className="ask-actions">{answerButtons(phase.decision.say)}</div>
      )}
      {phase.kind === 'said' && phase.decision.act === 'answer' && asksBack(phase.decision.say) && (
        <div className="ask-actions">
          {offeredSite(phase.words, phase.decision) && (
            <button
              type="button"
              className="ask-do"
              onClick={() => void openSite(phase.words, offeredSite(phase.words, phase.decision)!, false).catch(orSay())}
            >
              <Globe /> {t('ask.site.yes', { site: siteName(offeredSite(phase.words, phase.decision)!) })}
            </button>
          )}
          <button type="button" className="ask-cancel" onClick={() => void invokeHost('ask_listen_again').catch(orSay())}>
            <Mic /> {t('ask.reply')}
          </button>
        </div>
      )}
      {phase.kind === 'placed' && (
        <div className="ask-plan">
          {phase.say && (
            <p className="ask-say" dir="auto">
              {phase.say}
            </p>
          )}
          {phase.held ? (
            <>
              <p className="ask-say ask-held" dir="auto">
                {phase.text}
              </p>
              <p className="ask-detail">
                {phase.held === 'figures'
                  ? t('ask.heldFigures', { figures: phase.unsure ?? '' })
                  : phase.held === 'details'
                  ? t('ask.heldDetails', { details: phase.unsure ?? '' })
                  : t(HELD_WORDS[phase.held])}
              </p>
            </>
          ) : (
            <p className="ask-detail">{t(mac ? 'ask.placedHintMac' : 'ask.placedHint')}</p>
          )}
          {phase.missing && (
            <p className="ask-detail ask-missing" dir="auto">
              {t('ask.draftMissing', { question: phase.missing })}
            </p>
          )}
          <div className="ask-actions">
            {phase.held && phase.held !== 'terminal' && (
              <button
                type="button"
                className="ask-do"
                onClick={() => {
                  const { held: _held, unsure: _unsure, ...shown } = phase;
                  void act(era.current, 'ask_paste', { text: phase.text }).then(() => setPhase(shown), orSay());
                }}
              >
                <PenLine /> {t('ask.heldPaste')}
              </button>
            )}
            <button
              type="button"
              className="ask-cancel"
              onClick={() => {
                // The draft just pasted is undone first, in the app it went to.
                // Another one: asked for the same way, the model writes the same draft word for word.
                void (phase.held ? Promise.resolve() : act(era.current, 'ask_undo')).then(() => {
                  if (!phase.words) return draft(phase.text);
                  another.current = phase.text;
                  return respond(phase.words, false);
                }, orSay());
              }}
            >
              <RotateCcw /> {t('ask.again')}
            </button>
            {answerButtons(phase.text)}
          </div>
        </div>
      )}
      {phase.kind === 'ideas' && (
        <div className="ask-plan">
          {phase.draft.say && (
            <p className="ask-say" dir="auto">
              {phase.draft.say}
            </p>
          )}
          {phase.draft.ideas.length > 0 && (
            <ul className="ask-idea-list">
              {phase.draft.ideas.map((idea) => (
                <li key={idea}>
                  <button type="button" dir="auto" onClick={() => void respond(idea, false)}>
                    <Sparkles /> {idea}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {phase.kind === 'confirm' && phase.decision.act === 'tool' && phase.decision.tool && (
        <div className="ask-plan">
          <p>
            {t('ask.planTool', { tool: t(TOOL_NAME[phase.decision.tool]), count: phase.files })}
          </p>
          <div className="ask-actions">
            <button type="button" className="ask-do" onClick={() => doIt(phase.decision, null)}>
              <Check /> {t('ask.doIt')}
            </button>
            <button type="button" className="ask-cancel" onClick={() => close()}>
              {t('ask.cancel')}
            </button>
          </div>
        </div>
      )}
      {phase.kind === 'confirm' && phase.decision.act === 'fill' && phase.profile && (
        <div className="ask-plan">
          <p>{t('ask.planFill')}</p>
          <ol className="ask-fields">
            {phase.decision.fields.map((field: Target) => (
              <li key={field}>
                <span>{targetWords(field, lang === 'ar' ? 'ar' : 'en')}</span>
                <bdi dir="auto">{valueOf(phase.profile!, field)}</bdi>
              </li>
            ))}
          </ol>
          <div className="ask-actions">
            <button
              type="button"
              className="ask-do"
              onClick={() => doIt(phase.decision, phase.profile)}
            >
              <Check /> {t('ask.typeIt')}
            </button>
            <button type="button" className="ask-cancel" onClick={() => close()}>
              {t('ask.cancel')}
            </button>
          </div>
        </div>
      )}
      {phase.kind === 'choose' && (
        <div className="ask-plan">
          <p dir={lang === 'ar' ? 'rtl' : 'ltr'}>{translate(lang ?? 'en', 'ask.quick.choose')}</p>
          <div className="ask-actions">
            {phase.keys.map((key) => (
              <button
                key={key}
                type="button"
                className="ask-do"
                onClick={() => void respond(phase.words, phase.spoken, key)}
              >
                {optionLabel(key, lang ?? 'en', toolName)}
              </button>
            ))}
          </div>
        </div>
      )}
      {phase.kind === 'pick' && (
        <div className="ask-plan">
          <p dir={lang === 'ar' ? 'rtl' : 'ltr'}>{translate(lang ?? 'en', 'ask.pick.title')}</p>
          <div className="ask-actions">
            {phase.offers.map((picked) => (
              <button
                key={picked.kind === 'book' ? picked.step.id : picked.ask.entry.id}
                type="button"
                className="ask-do"
                onClick={() => void runPicked(picked, phase.words, phase.spoken).catch(orSay())}
              >
                {offerName(picked, lang ?? 'en')}
              </button>
            ))}
            <button type="button" className="ask-cancel" onClick={() => void respond(phase.words, phase.spoken, undefined, true)}>
              {translate(lang ?? 'en', 'ask.pick.other')}
            </button>
          </div>
        </div>
      )}
      {phase.kind === 'tidy' && (
        <div className="ask-plan">
          <p dir={lang === 'ar' ? 'rtl' : 'ltr'}>
            <FolderInput className="ask-inline-icon" />{' '}
            {translate(lang ?? 'en', `ask.tidy.plan.${phase.preview.how}` as TKey, {
              count: phase.preview.count,
              folder: phase.preview.folderName,
            })}
          </p>
          <ul className="ask-tidy-moves">
            {phase.preview.moves.slice(0, 5).map(([from, to]) => (
              <li key={from}>
                <bdi dir="auto">{from}</bdi>
                <span aria-hidden="true">{lang === 'ar' ? '←' : '→'}</span>
                <bdi dir="auto">{to}</bdi>
              </li>
            ))}
            {phase.preview.count > 5 && (
              <li className="ask-tidy-more">
                {translate(lang ?? 'en', 'ask.tidy.more', { count: phase.preview.count - 5 })}
              </li>
            )}
          </ul>
          <p className="ask-detail">{translate(lang ?? 'en', 'ask.tidy.note')}</p>
          <div className="ask-actions">
            <button
              type="button"
              className="ask-do"
              disabled={phase.working}
              onClick={() => tidyNow(phase.words, phase.preview)}
            >
              {phase.working ? <Loader className="spin" /> : <Check />}{' '}
              {translate(lang ?? 'en', phase.working ? 'ask.tidy.working' : 'ask.tidy.go')}
            </button>
            <button
              type="button"
              className="ask-cancel"
              disabled={phase.working}
              onClick={() => close()}
            >
              {t('ask.cancel')}
            </button>
          </div>
        </div>
      )}
      {phase.kind === 'deck' && (
        <form noValidate
          className="ask-plan ask-deck"
          dir={lang === 'ar' ? 'rtl' : 'ltr'}
          onSubmit={(event) => {
            event.preventDefault();
            if (!phase.working && phase.topic.trim()) void makeDeck(phase);
          }}
        >
          <p className="ask-say">
            <Presentation className="ask-inline-icon" /> {translate(lang ?? 'en', 'ask.deck.ask')}
          </p>
          <label>
            <span>{translate(lang ?? 'en', 'ask.deck.topic')}</span>
            <input
              dir="auto"
              value={phase.topic}
              disabled={phase.working}
              autoFocus
              onChange={(event) => setPhase({ ...phase, topic: event.target.value.slice(0, 200) })}
            />
          </label>
          <label>
            <span>{translate(lang ?? 'en', 'ask.deck.notes')}</span>
            <textarea
              dir="auto"
              rows={2}
              value={phase.notes}
              disabled={phase.working}
              onChange={(event) => setPhase({ ...phase, notes: event.target.value.slice(0, 600) })}
            />
          </label>
          <div className="ask-deck-choices">
            <span>{translate(lang ?? 'en', 'ask.deck.size')}</span>
            {DECK_SIZES.map((size) => (
              <button
                key={size}
                type="button"
                aria-pressed={phase.size === size}
                disabled={phase.working}
                onClick={() => setPhase({ ...phase, size })}
              >
                {size}
              </button>
            ))}
          </div>
          <div className="ask-deck-choices">
            <span>{translate(lang ?? 'en', 'ask.deck.look')}</span>
            {DECK_LOOKS.map((look) => (
              <button
                key={look}
                type="button"
                aria-pressed={phase.look === look}
                disabled={phase.working}
                onClick={() => setPhase({ ...phase, look })}
              >
                {translate(lang ?? 'en', `ask.deck.look.${look}` as TKey)}
              </button>
            ))}
          </div>
          {phase.working && <p className="ask-detail">{translate(lang ?? 'en', 'ask.deck.working')}</p>}
          <div className="ask-actions">
            <button type="submit" className="ask-do" disabled={phase.working || !phase.topic.trim()}>
              {phase.working ? <Loader className="spin" /> : <Check />} {translate(lang ?? 'en', 'ask.deck.make')}
            </button>
            <button type="button" className="ask-cancel" onClick={() => close()}>
              {t('ask.cancel')}
            </button>
          </div>
        </form>
      )}
      {phase.kind === 'decked' && (
        <div className="ask-plan">
          <p className="ask-say" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
            {phase.say}
          </p>
          {deckedFile && !madeFiles.some((file) => file.path === deckedFile.path) && (
            <div className="ask-actions">
              {madeButtons(deckedFile, lang ?? 'en')}
              {goneNote(deckedFile, lang ?? 'en')}
            </div>
          )}
        </div>
      )}
      {phase.kind === 'tidied' && (
        <div className="ask-plan">
          <p className="ask-say" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
            {phase.say}
          </p>
          {phase.undo && (
            <div className="ask-actions">
              <button type="button" className="ask-cancel" onClick={() => untidy(phase.words)}>
                <RotateCcw /> {translate(lang ?? 'en', 'ask.tidy.undo')}
              </button>
            </div>
          )}
        </div>
      )}
      {phase.kind === 'found' && (
        <div className="ask-plan">
          {phase.hits.length === 0 ? (
            <p>
              <Search className="ask-inline-icon" />{' '}
              {t('ask.foundNone', { query: phase.decision.query })}
            </p>
          ) : (
            <ul className="ask-hits">
              {phase.hits.map((hit) => (
                <li key={hit.key}>
                  <button
                    type="button"
                    onClick={() =>
                      void act(era.current, 'ask_open', { path: hit.key }).then(
                        () => leave(),
                        orSay(),
                      )
                    }
                  >
                    <FileText />
                    <span className="ask-hit-name" dir="auto">
                      {hit.name}
                    </span>
                    <span className="ask-hit-line" dir="auto">
                      {hit.text}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {shown && (
        <div className="ask-plan ask-shown" dir={listDir}>
          <p className="ask-words" dir="auto">
            {listLang === 'ar' ? `«${shown.words}»` : `“${shown.words}”`}
          </p>
          <AnswerText text={shown.text} />
          <div className="ask-actions">{answerButtons(shown.text)}</div>
          {fileButtons(shown.words, shown.text)}
        </div>
      )}
      {planView && over && (!planView.solo || madeFiles.length > 0) && (
        <div className="ask-actions">
          <button type="button" className="ask-cancel" onClick={openHistory}>
            <History /> {translate(listLang, 'ask.plan.history')}
          </button>
          {historyFailed && (
            <span className="ask-detail" role="alert">
              {translate(listLang, 'failure.historyInline')}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** The island's window; the desktop host mounts it instead of `App` there. */
export function AskApp() {
  return (
    <I18nProvider>
      <Island />
    </I18nProvider>
  );
}
