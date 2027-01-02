import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowUp, AudioLines, BookOpen, Check, ClipboardPen, Copy, FolderOpen, Mic, ScanText, Sparkles, Square, Volume2, VolumeX } from 'lucide-react';
import { Icon } from '../../components/Icon';
import { IconButton } from '../../components/IconButton';
import { useI18n } from '../../i18n/useT';
import type { TKey } from '../../i18n/messages';
import { formatPages } from '../budget';
import type { Failure, ProviderId } from '../providers';
import { start as startReading, stop as stopReading, useReadAloud } from '../../speech/readAloud';
import { AnswerText, spokenText } from './AnswerText';
import type { Progress } from './analyze';
import type { Ask, Basis } from './answer';
import { deviceFailureNote } from '../device/failure';
import { deviceModel, shortModelName } from '../device/models';
import { chosenChips } from './chips';
import { useSettings } from '../../state/settings';
import { analyzeNow, approve, ask, askAcross, askGeneral, bindChat, conversationOf, discard, noteDone, noteHelp, setDraft, stop, useConversation } from './store';
import { GENERAL_CHAT, LIBRARY_CHAT } from './across';
import { commandOf, NO_FILE_TOOLS } from './commands';
import type { Command } from './commands';
import { findTool } from '../../tools/tools';
import { isTauriHost, systemUserName } from '../../core/host-tauri';
import { articleById } from '../../support/articles';
import { openSupportAt } from '../../support/open';
import { helpFor, helpText } from './help';
import { partOfDay } from '../../home/Greeting';
import type { FileBasis, Scope } from './across';
import { useAppDispatch, useAppState, useServices } from '../../state/AppContext';
import { answerFor, askedDetail, keptFromModels, lessonFromTalk, saidDetail, withLessons } from '../profile/learn';
import { offerLessons } from '../profile/learnQueue';
import { addFact, isTarget, rememberRequest, targetWords, valueOf } from '../profile/wallet';
import { loadWallet, saveWallet, useWallet } from '../profile/walletState';
import { fileKey } from '../../history/versions';
import type { Env, Note, Turn } from './store';
import { asksToFill } from '../talk/converse';
import { canTalk } from '../talk/host';
import { FormTalkPanel, TalkStatus } from '../talk/TalkPanel';
import { useChatTalk } from '../talk/useChatTalk';

/** What Copy and Listen take: an answer, or a guide put in the chat. */
interface Said {
  id: number;
  text: string;
}

const numbers = new Intl.NumberFormat('en-US');
/** Page buttons under an answer made from passages, at most: the line above them names every page. */
const PAGES_SHOWN = 16;
/** Pages named in the line that says which were not read, at most: the count beside them is of all. */
const UNREAD_SHOWN = 40;

export function failureNote(failure: Failure, provider: ProviderId): Note {
  switch (failure.kind) {
    case 'key':
      return { key: 'ai.keyRejected' };
    case 'rate':
      return { key: 'ai.rate' };
    case 'busy':
      return { key: 'ai.busy' };
    case 'billing':
      return { key: 'ai.billing' };
    case 'denied':
      return { key: 'ai.denied' };
    case 'model':
      return { key: provider === 'claude' ? 'ai.modelMissingClaude' : 'ai.modelMissingLocal', params: { model: failure.model } };
    case 'tooLarge':
      return { key: provider === 'device' ? 'ai.chat.tooLargeDevice' : 'ai.tooLarge' };
    case 'server':
      return { key: 'ai.server', params: { status: failure.status } };
    case 'other':
      return { key: 'ai.other', params: { status: failure.status, message: failure.message } };
    case 'offline':
      return { key: 'ai.offline', params: { host: failure.host } };
    case 'localDown':
      return { key: 'ai.localDown', params: { url: failure.url } };
    case 'blocked':
      return { key: provider === 'claude' ? 'ai.blockedClaude' : 'ai.blockedLocal', params: { url: failure.url } };
    case 'empty':
      return { key: 'ai.empty' };
    case 'cancelled':
      return { key: 'ai.cancelled' };
    case 'modelMissing':
      return { key: 'ai.modelMissing' };
    case 'device':
      return deviceFailureNote(failure.message);
  }
}

export interface ChatViewProps {
  documentId: number | null;
  /** A document is open and can be read now. */
  hasDocument: boolean;
  currentPage: number;
  /** Why nothing can be asked yet (no key, no model…), or null when it can. */
  missing: TKey | null;
  /** Whether the model is there is still being found out: a request from the home screen waits for the answer. */
  settling?: boolean;
  /** What stands in the thread while something is missing: the model's download, a way to the settings. */
  setup: ReactNode;
  env: Env;
  /** Where messages go, as the line under the input says it. */
  where: string;
  goToPage: (page: number) => void;
  openOcr: () => void;
  /** A request waiting to be sent, from the home screen: taken once it can go. */
  incoming: { kind: Ask['kind']; text: string } | null;
  onIncomingTaken: () => void;
  /** Switches to the built-in model, offered when a local server could not be reached. */
  onUseDevice?: () => void;
  /** What this question is asked about (Settings › AI › What the AI can see, changed here for now). */
  scope: Scope;
  onScope: (scope: Scope) => void;
  /** Documents open in the window, and whether the Library has an index to ask. */
  openCount: number;
  libraryReady: boolean;
  /** A citation of another file: opens it at that page. */
  onSource: (file: FileBasis, page: number, scope: Scope) => void;
}

const SCOPES: readonly { id: Scope; label: TKey }[] = [
  { id: 'chat', label: 'ai.scope.chat' },
  { id: 'document', label: 'ai.scope.document' },
  { id: 'open', label: 'ai.scope.open' },
  { id: 'library', label: 'ai.scope.library' },
];

/** The general chat's suggestions: a question for the model, or a command the chat does itself. */
const GENERAL_CHIPS: readonly { id: string; label: TKey; prompt: TKey; draft?: boolean }[] = [
  { id: 'help', label: 'ai.general.chipHelp', prompt: 'ai.general.chipHelpPrompt' },
  { id: 'open', label: 'ai.general.chipOpen', prompt: 'ai.general.chipOpenPrompt' },
  { id: 'email', label: 'ai.general.chipEmail', prompt: 'ai.general.chipEmailPrompt', draft: true },
  { id: 'library', label: 'ai.general.chipLibrary', prompt: 'ai.general.chipLibraryPrompt' },
];

/** The computer account's name, asked of the host once. */
let accountName: Promise<string> | null = null;

/** A local server that did not answer, or that the app may not reach: the built-in model needs neither. */
export function offersDevice(failure: Failure, provider: ProviderId): boolean {
  return provider === 'local' && (failure.kind === 'localDown' || failure.kind === 'blocked');
}

/**
 * The conversation about the open document: the person's messages and the
 * assistant's, newest at the bottom; the input fixed at the foot, with the
 * quick actions over it; and under the input, always, where messages go.
 */
export function ChatView(props: ChatViewProps) {
  const { hasDocument, currentPage, missing, env, incoming, onIncomingTaken, scope } = props;
  // The Library and the general chat have one conversation each; the open documents share the live document's.
  const documentId = scope === 'library' ? LIBRARY_CHAT : scope === 'chat' ? GENERAL_CHAT : props.documentId;
  const { t, dir, lang } = useI18n();
  const settings = useSettings();
  const conversation = useConversation(documentId);
  const state = useAppState();
  const { document } = state;
  // The person's name, for the general chat to call them by: theirs from Settings, or the computer account's.
  const [account, setAccount] = useState('');
  useEffect(() => {
    if (settings.userName) return;
    let alive = true;
    void (accountName ??= systemUserName().catch(() => '')).then((name) => alive && setAccount(name));
    return () => {
      alive = false;
    };
  }, [settings.userName]);
  const personName = (settings.userName || account).trim().split(/\s+/)[0] ?? '';
  const dispatch = useAppDispatch();
  const services = useServices();
  const { tabs, activeTab } = services;
  const chatFile = scope === 'library' ? 'library:' : scope === 'chat' ? 'general:' : document ? fileKey(document.name, tabs.find((tab) => tab.key === activeTab)?.path) : null;
  useEffect(() => {
    if (documentId !== null && chatFile) void bindChat(documentId, chatFile);
  }, [documentId, chatFile, settings.keepChats]);
  const reading = useReadAloud();
  const [copied, setCopied] = useState<{ id: number; state: 'yes' | 'failed' } | null>(null);
  const [heard, setHeard] = useState<number | null>(null);
  // The answer being read aloud: the one whose Listen was pressed, for as long as the voice is on it.
  const listening = reading.active && reading.scope === 'selection' ? heard : null;
  const startedReading = useRef(false);
  const [showText, setShowText] = useState(false);
  const thread = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const pinned = useRef(true);
  const inputId = useId();
  const reviewId = useId();
  const { turns, busy, progress, review, known, draft } = conversation;
  const ready = scope === 'chat' ? true : scope === 'library' ? props.libraryReady : hasDocument;
  const canSend = ready && documentId !== null && missing === null && !busy;

  // In Arabic text a range such as 1–2 reads backwards unless it is isolated as left-to-right.
  const pageList = (pages: readonly number[]) => (dir === 'rtl' ? `⁦${formatPages(pages)}⁩` : formatPages(pages));
  const range = (from: number, to: number) => (dir === 'rtl' ? `\u2066${from}–${to}\u2069` : `${from}–${to}`);
  const wallet = useWallet(t('wallet.me'));
  const say = (note: Note) => {
    // A detail asked back is read from My details as it is shown: the chat itself keeps only which one.
    if (note.key === 'learn.answer') {
      const target = String(note.params?.detail ?? '');
      const value = wallet?.profiles[0] && isTarget(target) ? valueOf(wallet.profiles[0], target) : '';
      return value && isTarget(target) ? t('learn.answer', { detail: targetWords(target, lang), value }) : t('learn.answer.gone');
    }
    return t(note.key, note.params).trim();
  };

  // Talking, in the desktop app: what is said goes the way typed words go.
  const talks = canTalk();
  const offersForm = talks && hasDocument && (scope === 'document' || scope === 'open');
  const talk = useChatTalk({
    conversationId: documentId,
    conversation,
    documentId: hasDocument ? props.documentId : null,
    client: services.client,
    registry: services.embedRegistry,
    password: services.documentPassword,
    bytes: services.currentFileBytes,
    lang,
    t,
    say,
    send: (words) => sendTyped(words),
    hush: () => {
      stopReading();
      startedReading.current = false;
    },
  });
  const { talking, voice } = talk;

  /** Does what a command says, in the app; what was done, said in the chat. */
  const perform = (command: Command): Note => {
    const pageCount = hasDocument ? (state.document?.pageCount ?? 0) : 0;
    switch (command.kind) {
      case 'tool': {
        const name = t(findTool(command.tool)?.labelKey ?? 'tool.ai');
        const needsFile = !hasDocument && !NO_FILE_TOOLS.includes(command.tool);
        dispatch({ type: 'SET_ACTIVE_TOOL', tool: command.tool });
        if (needsFile) services.requestOpenFile();
        return { key: needsFile ? 'ai.do.toolFile' : 'ai.do.tool', params: { name } };
      }
      case 'openFile':
        services.requestOpenFile();
        return { key: 'ai.do.openFile' };
      case 'home':
        if (hasDocument) dispatch({ type: 'SHOW_HOME', shown: true });
        return { key: 'ai.do.home' };
      case 'settings':
        dispatch({ type: 'DIALOG', dialog: 'settings' });
        return { key: 'ai.do.settings' };
      case 'tour':
        dispatch({ type: 'DIALOG', dialog: 'tour' });
        return { key: 'ai.do.tour' };
      case 'shortcuts':
        dispatch({ type: 'DIALOG', dialog: 'shortcuts' });
        return { key: 'ai.do.shortcuts' };
      case 'theme':
        dispatch({ type: 'SET_THEME', theme: command.theme });
        return { key: command.theme === 'dark' ? 'ai.do.dark' : 'ai.do.light' };
      case 'page':
        if (pageCount === 0) return { key: 'ai.do.needsFile' };
        if (command.page < 1 || command.page > pageCount) return { key: 'ai.do.noPage', params: { total: pageCount } };
        props.goToPage(command.page);
        return { key: 'ai.do.page', params: { page: command.page } };
      case 'find':
        if (pageCount === 0) return { key: 'ai.do.needsFile' };
        dispatch({ type: 'FIND_OPEN' });
        dispatch({ type: 'FIND_QUERY', query: command.query });
        return { key: 'ai.do.find', params: { query: command.query } };
      case 'zoom':
        if (pageCount === 0) return { key: 'ai.do.needsFile' };
        dispatch({ type: command.direction === 'in' ? 'ZOOM_IN' : 'ZOOM_OUT' });
        return { key: command.direction === 'in' ? 'ai.do.zoomIn' : 'ai.do.zoomOut' };
    }
  };

  /**
   * A short command is done at once, with no model asked. In the general
   * chat every command; about documents, not "find", which there is a question.
   */
  const commanded = (text: string): boolean => {
    // An answer being written does not hold a command up: it asks no model.
    if (documentId === null) return false;
    const command = commandOf(text);
    if (!command || (command.kind === 'find' && scope !== 'chat')) return false;
    pinned.current = true;
    noteDone(documentId, text, perform(command));
    return true;
  };

  /** A how-to question about ZOOD is answered from its own guide, with no model asked. */
  const helped = (text: string): boolean => {
    if (documentId === null) return false;
    const article = helpFor(text, lang, isTauriHost());
    if (!article) return false;
    noteHelp(documentId, text, article.id);
    return true;
  };

  const generalContext = () => ({ name: personName, now: new Date(), documentName: hasDocument ? (document?.name ?? null) : null });

  const send = (request: Ask) => {
    if (!canSend || documentId === null) return false;
    pinned.current = true;
    if (scope === 'chat') {
      if (!commanded(request.text) && !helped(request.text)) void askGeneral(documentId, request.text, env, generalContext());
      return true;
    }
    // Across files, a translation is still of the page on screen: this document's.
    if (scope === 'document' || request.kind === 'translate') void ask(props.documentId ?? documentId, request, env);
    else void askAcross(documentId, request.text, env, scope);
    return true;
  };
  const sendTyped = (words = draft) => {
    const text = words.trim();
    if (text.length === 0) return;
    // "Help me fill in this form": asked one question at a time, where it can be.
    if (offersForm && asksToFill(text)) {
      if (documentId !== null) setDraft(documentId, '');
      talk.fill();
      return;
    }
    // "What is my IBAN?", «كم رقم جوالي؟»: read from My details on this device; no model is asked, so none can misremember it.
    const asked = askedDetail(text);
    const me = wallet?.profiles[0];
    if (asked && me && documentId !== null) {
      const arabic = /[\u0600-\u06ff]/.test(text);
      const target = asked === 'name' ? (answerFor('name', me, arabic) === valueOf(me, 'nameAr') ? 'nameAr' : 'nameEn') : asked;
      if (valueOf(me, target)) {
        pinned.current = true;
        noteDone(documentId, text, { key: 'learn.answer', params: { detail: target } });
        setDraft(documentId, '');
        return;
      }
    }
    // "My mobile is 05…", «اسمي …»: a detail of My details. Asked to be remembered, it is kept there at
    // once; only said, it is offered on the card and the message goes on to the model as any other.
    const said = saidDetail(text);
    if (said && said.asked) {
      void loadWallet(t('wallet.me'))
        .then((now) => {
          const lesson = now.profiles[0] && lessonFromTalk(said, now.profiles[0], targetWords(said.target, lang));
          const kept = lesson && now.profiles[0] ? withLessons(now, now.profiles[0].id, [lesson]) : now;
          // An ID or an IBAN stays in My details only: a note in the Memory is read by the model.
          return saveWallet(keptFromModels(said.target) ? kept : addFact(kept, rememberRequest(text) ?? text, 'chat'));
        })
        .then(
          () => dispatch({ type: 'TOAST', key: 'learn.saved' }),
          () => dispatch({ type: 'TOAST', key: 'profile.failed' }),
        );
      if (documentId !== null) setDraft(documentId, '');
      return;
    }
    if (said && me && wallet?.learnOn) {
      const lesson = lessonFromTalk(said, me, targetWords(said.target, lang));
      if (lesson) offerLessons({ from: 'chat', lessons: [lesson] });
    }
    // "Remember that …" goes to the Memory, on this device, and not to a model.
    const fact = rememberRequest(text);
    if (fact) {
      void loadWallet(t('wallet.me'))
        .then((wallet) => saveWallet(addFact(wallet, fact, 'chat')).then(() => wallet.memoryOn))
        .then(
          (on) => dispatch({ type: 'TOAST', key: on ? 'memory.remembered' : 'memory.rememberedOff' }),
          () => dispatch({ type: 'TOAST', key: 'profile.failed' }),
        );
      if (documentId !== null) setDraft(documentId, '');
      return;
    }
    if (commanded(text) && documentId !== null) {
      setDraft(documentId, '');
      return;
    }
    if (send({ kind: 'question', text }) && documentId !== null) setDraft(documentId, '');
  };

  // The effect below sends with what this render knows: the person's name, the open document.
  const latestSend = useRef(send);
  useLayoutEffect(() => {
    latestSend.current = send;
  });

  // A request from the home screen goes as soon as it can; until then it waits in the input.
  useEffect(() => {
    if (!incoming) return;
    if (canSend && documentId !== null) {
      pinned.current = true;
      // Kept in the input while the model was on its way, and left as it was: it goes now, and leaves the input.
      const waiting = conversationOf(documentId).draft;
      if (waiting.trim() === incoming.text.trim()) setDraft(documentId, '');
      else if (waiting.trim().length > 0) {
        onIncomingTaken();
        return;
      }
      if (scope === 'chat') latestSend.current({ kind: 'question', text: incoming.text });
      else if (scope !== 'document' && incoming.kind !== 'translate') void askAcross(documentId, incoming.text, env, scope);
      else void ask(props.documentId ?? documentId, incoming.kind === 'translate' ? { kind: 'translate', text: incoming.text, page: currentPage } : { kind: incoming.kind, text: incoming.text }, env);
      onIncomingTaken();
    } else if (ready && documentId !== null && missing !== null && !props.settling) {
      setDraft(documentId, incoming.text);
      // The model being fetched: the request waits in the input, and goes by itself once the model is there.
      if (missing !== 'ai.needDeviceModel') onIncomingTaken();
    }
  }, [incoming, canSend, documentId, props.documentId, scope, ready, missing, props.settling, currentPage, env, onIncomingTaken]);

  // The newest words stay in view while the reader has not scrolled away from them.
  useLayoutEffect(() => {
    const node = thread.current;
    if (node && pinned.current) node.scrollTop = node.scrollHeight;
  });
  // The input grows with what is typed, up to a few lines.
  useLayoutEffect(() => {
    const node = input.current;
    if (!node) return;
    node.style.blockSize = 'auto';
    node.style.blockSize = `${Math.min(node.scrollHeight, 132)}px`;
  }, [draft]);
  useEffect(() => {
    if (copied?.state !== 'yes') return;
    const timer = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  // Leaving the panel stops the voice that was reading one of its answers.
  useEffect(
    () => () => {
      if (startedReading.current) stopReading();
    },
    [],
  );

  const copy = async (turn: Said) => {
    try {
      await navigator.clipboard.writeText(turn.text);
      setCopied({ id: turn.id, state: 'yes' });
    } catch {
      setCopied({ id: turn.id, state: 'failed' });
    }
  };

  const listen = (turn: Said) => {
    if (listening === turn.id) {
      stopReading();
      startedReading.current = false;
      return;
    }
    setHeard(turn.id);
    startedReading.current = true;
    // The answer goes to the reader as a selection does: sentence by sentence, each in the voice of its own script.
    void startReading(
      { pageCount: 0, currentPage: 1, lines: async () => [], selection: async () => spokenText(turn.text), goToPage: () => undefined, close: () => undefined },
      'selection',
    );
  };

  const progressText = (at: Progress) =>
    at.stage === 'reading'
      ? at.from === at.to
        ? t('ai.chat.progressReadingOne', { page: at.from, total: at.pageCount })
        : t('ai.chat.progressReading', { pages: range(at.from, at.to), total: at.pageCount })
      : at.stage === 'combining'
        ? t('ai.chat.progressCombining', { done: at.done + 1, total: at.total })
        : t('ai.chat.progressOutline');
  const progressShare = (at: Progress) => (at.stage === 'reading' ? (at.done / Math.max(1, at.total)) * 0.85 : at.stage === 'combining' ? 0.85 + (at.done / Math.max(1, at.total)) * 0.1 : 0.97);

  const basisText = (basis: Basis) => {
    switch (basis.kind) {
      case 'whole':
        return t('ai.chat.basisWhole', { total: basis.pageCount });
      case 'analysis':
        return t('ai.chat.basisAnalysis', { total: basis.pageCount });
      case 'passages':
        return t(basis.outline ? 'ai.chat.basisPassagesOutline' : 'ai.chat.basisPassages', { pages: pageList(basis.pages), total: basis.pageCount });
      case 'page':
        return t('ai.chat.basisPage', { page: basis.page });
    }
  };

  const renderTurn = (turn: Turn): ReactNode => {
    if (turn.role === 'user') {
      return (
        <li key={turn.id} className="ai-turn ai-turn-user">
          <span className="sr-only">{t('ai.chat.you')}</span>
          <p dir="auto">{turn.text}</p>
        </li>
      );
    }
    if (turn.role === 'event') {
      return (
        <li key={turn.id} className="ai-turn ai-turn-event">
          {say(turn.note)}
        </li>
      );
    }
    if (turn.role === 'help') {
      const article = articleById(turn.article);
      if (!article) return null;
      const said = { id: turn.id, text: helpText(article, lang) };
      return (
        <li key={turn.id} className="ai-turn ai-turn-assistant ai-turn-help" data-status="done">
          <span className="sr-only">{t('ai.chat.assistant')}</span>
          <p className="ai-help-title" dir="auto">
            {article.title[lang]}
          </p>
          <p dir="auto">{article.summary[lang]}</p>
          <ol className="ai-help-steps">
            {article.steps.map((step, k) => (
              <li key={k} dir="auto">
                {step[lang]}
              </li>
            ))}
          </ol>
          <div className="ai-turn-foot">
            <div className="ai-turn-actions">
              <button
                type="button"
                className="icon-btn icon-btn-labeled icon-btn-primary"
                onClick={() => openSupportAt('learn', () => dispatch({ type: 'DIALOG', dialog: 'support' }), { article: article.id })}
              >
                <Icon of={BookOpen} size={14} />
                {t(article.guide ? 'ai.help.openShowMe' : 'ai.help.open')}
              </button>
              <IconButton
                className="ai-turn-action"
                label={t(copied?.id === turn.id && copied.state === 'yes' ? 'ai.copied' : 'ai.copy')}
                icon={<Icon of={copied?.id === turn.id && copied.state === 'yes' ? Check : Copy} size={14} />}
                onClick={() => void copy(said)}
              />
              <IconButton
                className="ai-turn-action"
                label={t(listening === turn.id ? 'ai.chat.stopListening' : 'ai.chat.listen')}
                icon={<Icon of={listening === turn.id ? VolumeX : Volume2} size={14} />}
                pressed={listening === turn.id}
                onClick={() => listen(said)}
              />
            </div>
            <p className="ai-turn-basis">{t('ai.help.from')}</p>
          </div>
        </li>
      );
    }
    const working = turn.status === 'working';
    const failed = turn.failure ? failureNote(turn.failure, turn.provider) : null;
    return (
      <li key={turn.id} className="ai-turn ai-turn-assistant" aria-busy={working} data-status={turn.status}>
        <span className="sr-only">{t('ai.chat.assistant')}</span>
        {turn.analyzed && <p className="ai-turn-line">{t('ai.chat.analyzingFirst')}</p>}
        {turn.text.length > 0 && (
          <AnswerText
            text={turn.text}
            pageCount={turn.pageCount}
            onPage={props.goToPage}
            files={turn.files}
            onSource={(file, page) => props.onSource(file, page, turn.scope ?? 'open')}
          />
        )}
        {working && turn.text.length === 0 && !review && (
          <p className="ai-turn-wait">
            {conversation.reading !== null && !progress ? (
              t('ai.reading', { page: conversation.reading })
            ) : turn.thinking ? (
              t('ai.thinking')
            ) : (
              <>
                <span className="sr-only">{t('ai.chat.writing')}</span>
                <span className="ai-dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
              </>
            )}
          </p>
        )}
        {turn.status === 'noText' && turn.scope && turn.scope !== 'document' && (
          <p className="ai-turn-line">{t(turn.scope === 'library' ? 'ai.scope.noMatch' : 'ai.scope.noText')}</p>
        )}
        {turn.status === 'noText' && !(turn.scope && turn.scope !== 'document') && (
          <div className="ai-turn-notice">
            <p>{t(turn.noText === 'page' ? 'ai.chat.noTextPage' : turn.noText === 'garbled' ? 'ai.chat.noTextGarbled' : 'ai.chat.noTextDocument')}</p>
            <IconButton label={t('ai.chat.openOcr')} icon={<Icon of={ScanText} />} showLabel onClick={props.openOcr} />
          </div>
        )}
        {/* Pages the model was given nothing of: a summary of part of a document says so, and offers the way to the rest. */}
        {!working && turn.unread && turn.unread.pages.length > 0 && turn.text.length > 0 && (
          <div className="ai-turn-notice ai-turn-unread" role="note">
            <p>
              {t(turn.unread.garbled ? 'ai.chat.unreadGarbled' : 'ai.chat.unreadPages', {
                count: turn.unread.pages.length,
                total: turn.pageCount,
                pages: pageList(turn.unread.pages.slice(0, UNREAD_SHOWN)) + (turn.unread.pages.length > UNREAD_SHOWN ? '…' : ''),
              })}
            </p>
            <IconButton label={t('ai.chat.openOcr')} icon={<Icon of={ScanText} />} showLabel onClick={props.openOcr} />
          </div>
        )}
        {turn.status === 'stopped' && <p className="ai-turn-line">{t(turn.text.length > 0 ? 'ai.chat.stoppedPartial' : 'ai.chat.stopped')}</p>}
        {turn.status === 'done' && turn.cutOff && <p className="ai-turn-line ai-warning">{t('ai.cutOff')}</p>}
        {failed && (
          <p className="field-error" role="alert">
            {say(failed)}
          </p>
        )}
        {turn.failure && props.onUseDevice && offersDevice(turn.failure, turn.provider) && (
          <button type="button" className="icon-btn icon-btn-labeled icon-btn-primary ai-use-device" onClick={props.onUseDevice}>
            {t('ai.useDevice')}
          </button>
        )}
        {!working && turn.text.length > 0 && (
          <div className="ai-turn-foot">
            <div className="ai-turn-actions">
              <IconButton
                className="ai-turn-action"
                label={t(copied?.id === turn.id && copied.state === 'yes' ? 'ai.copied' : 'ai.copy')}
                icon={<Icon of={copied?.id === turn.id && copied.state === 'yes' ? Check : Copy} size={14} />}
                onClick={() => void copy(turn)}
              />
              <IconButton
                className="ai-turn-action"
                label={t(listening === turn.id ? 'ai.chat.stopListening' : 'ai.chat.listen')}
                icon={<Icon of={listening === turn.id ? VolumeX : Volume2} size={14} />}
                pressed={listening === turn.id}
                onClick={() => listen(turn)}
              />
            </div>
            {turn.basis && (
              <p className="ai-turn-basis">
                <bdi dir="ltr">{turn.provider === 'device' ? shortModelName(deviceModel(turn.model).name) : turn.model}</bdi> · {basisText(turn.basis)}
              </p>
            )}
            {turn.files && turn.files.length > 0 && (
              <>
                <p className="ai-turn-basis">
                  <bdi dir="ltr">{turn.provider === 'device' ? shortModelName(deviceModel(turn.model).name) : turn.model}</bdi> ·{' '}
                  {t(turn.scope === 'library' ? 'ai.scope.basisLibrary' : 'ai.scope.basisOpen', { count: turn.files.length })}
                </p>
                {/* Every file the answer was made from, each page a way there — whether or not the model cited it. */}
                <ul className="ai-turn-files" aria-label={t('ai.scope.filesRead')}>
                  {turn.files.map((file) => (
                    <li key={file.key}>
                      <span className="ai-turn-file" dir="auto">
                        {file.name}
                      </span>
                      <span className="ai-turn-pages">
                        {file.pages.slice(0, 8).map((page) => (
                          <button
                            key={page}
                            type="button"
                            className="ai-cite"
                            dir={dir}
                            title={t('ai.goToFilePage', { name: file.name, page })}
                            aria-label={t('ai.goToFilePage', { name: file.name, page })}
                            onClick={() => props.onSource(file, page, turn.scope ?? 'open')}
                          >
                            {t('ai.cite', { page })}
                          </button>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {turn.basis?.kind === 'passages' && (
              // The pages the passages came from, each a way there — whether or not the model cited them.
              <ul className="ai-turn-pages" aria-label={t('ai.chat.pagesRead')}>
                {turn.basis.pages.slice(0, PAGES_SHOWN).map((page) => (
                  <li key={page}>
                    <button type="button" className="ai-cite" dir={dir} title={t('ai.goToPage', { page })} aria-label={t('ai.goToPage', { page })} onClick={() => props.goToPage(page)}>
                      {t('ai.cite', { page })}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {copied?.id === turn.id && copied.state === 'failed' && (
          <p className="field-error" role="alert">
            {t('ai.copyFailed')}
          </p>
        )}
        {listening === turn.id && reading.notice && reading.notice !== 'done' && (
          <p className="field-error" role="alert">
            {t(reading.notice === 'unsupported' ? 'readAloud.unsupported' : reading.notice === 'speechFailed' ? 'readAloud.speechFailed' : 'readAloud.noVoices')}
          </p>
        )}
      </li>
    );
  };

  /** The line that says what is known of the document, with the one thing to do about it. */
  const documentLine = (): ReactNode => {
    if (!hasDocument || documentId === null) return null;
    if (busy && progress && scope !== 'document') {
      return (
        <div className="ai-doc" role="status">
          <span className="ai-doc-text">{progressText(progress)}</span>
          <progress className="ai-progress" max={1} value={progressShare(progress)} aria-label={t('ai.chat.progress')} />
        </div>
      );
    }
    if (scope !== 'document') return null;
    if (busy && progress) {
      return (
        <div className="ai-doc" role="status">
          <span className="ai-doc-text">{progressText(progress)}</span>
          <progress className="ai-progress" max={1} value={progressShare(progress)} aria-label={t('ai.chat.progress')} />
        </div>
      );
    }
    if (!known) return null;
    if (known.noText) {
      return (
        <div className="ai-doc">
          <span className="ai-doc-text">{t(known.garbled ? 'ai.chat.docGarbled' : 'ai.chat.docNoText')}</span>
          <IconButton label={t('ai.chat.openOcr')} icon={<Icon of={ScanText} />} showLabel onClick={props.openOcr} />
        </div>
      );
    }
    // A document the model reads whole needs nothing said about it.
    if (known.whole) return null;
    if (known.analyzed) return <div className="ai-doc ai-doc-quiet">{t('ai.chat.docAnalyzed', { total: known.pageCount })}</div>;
    return (
      <div className="ai-doc">
        <span className="ai-doc-text">{t('ai.chat.docLong', { total: known.pageCount, parts: known.parts })}</span>
        <IconButton label={t('ai.chat.analyze')} icon={<Icon of={Sparkles} />} showLabel disabled={!canSend} onClick={() => void analyzeNow(documentId, env)} />
      </div>
    );
  };

  const empty = turns.length === 0;
  return (
    <div className="ai-chat">
      {/* What this question is about: the document, every open one, or the whole Library. */}
      <div className="segmented ai-scope" role="radiogroup" aria-label={t('ai.scope.label')}>
        {SCOPES.map((one) => {
          const unavailable = one.id === 'library' ? !props.libraryReady : one.id === 'open' ? props.openCount < 1 : !hasDocument;
          return (
            <button
              key={one.id}
              type="button"
              role="radio"
              className="segmented-item"
              aria-checked={scope === one.id}
              disabled={busy || (unavailable && scope !== one.id)}
              title={unavailable ? t(one.id === 'library' ? 'ai.scope.noLibrary' : 'tool.openFirst') : t(one.label)}
              onClick={() => props.onScope(one.id)}
            >
              {t(one.label)}
            </button>
          );
        })}
      </div>
      {documentLine()}
      <div
        ref={thread}
        className="ai-thread"
        tabIndex={0}
        role="log"
        aria-live="polite"
        aria-label={t('ai.chat.conversation')}
        onScroll={(event) => {
          const node = event.currentTarget;
          pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
        }}
      >
        {missing !== null && ready ? (
          <div className="ai-chat-setup">{props.setup}</div>
        ) : !hasDocument && incoming && (scope === 'document' || scope === 'open') ? (
          // From the home screen, before its file is chosen: the request, where it will be asked.
          <ol className="ai-turns">
            <li className="ai-turn ai-turn-user">
              <p dir="auto">{incoming.text}</p>
            </li>
            <li className="ai-turn ai-turn-event">{t('ai.card.needsFile')}</li>
          </ol>
        ) : empty ? (
          <div className="ai-chat-empty">
            <span className="ai-chat-mark" aria-hidden="true">
              <Icon of={Sparkles} size={22} />
            </span>
            {scope === 'chat' ? (
              <>
                <h4>{t(personName ? 'ai.general.titleName' : 'ai.general.title', { greeting: t(`home.greeting.${partOfDay(new Date().getHours())}` as TKey), name: personName })}</h4>
                <p>{t('ai.general.text')}</p>
              </>
            ) : scope === 'library' ? (
              <>
                <h4>{t('ai.scope.libraryTitle')}</h4>
                <p>{t(props.libraryReady ? 'ai.scope.libraryText' : 'ai.scope.noLibrary')}</p>
              </>
            ) : scope === 'open' && hasDocument ? (
              <>
                <h4>{t('ai.scope.openTitle', { count: props.openCount })}</h4>
                <p>{t('ai.scope.openText')}</p>
              </>
            ) : (
              <>
                <h4>{t(hasDocument ? 'ai.chat.emptyTitle' : 'ai.chat.emptyNoFile')}</h4>
                <p>{t(hasDocument ? 'ai.chat.emptyText' : 'tool.openFirst')}</p>
                {/* Not a dead end: the file it needs is one button away. */}
                {!hasDocument && <IconButton label={t('home.card.open')} icon={<Icon of={FolderOpen} />} showLabel variant="primary" onClick={() => services.requestOpenFile()} />}
              </>
            )}
          </div>
        ) : (
          <ol className="ai-turns">{turns.map(renderTurn)}</ol>
        )}
        {conversation.notice && (
          <p className="field-error" role="alert">
            {say(conversation.notice)}
          </p>
        )}
        {conversation.failure && (
          <p className="field-error" role="alert">
            {say(failureNote(conversation.failure.failure, conversation.failure.provider))}
          </p>
        )}
        {conversation.failure && props.onUseDevice && offersDevice(conversation.failure.failure, conversation.failure.provider) && (
          <button type="button" className="icon-btn icon-btn-labeled icon-btn-primary ai-use-device" onClick={props.onUseDevice}>
            {t('ai.useDevice')}
          </button>
        )}
        {review && documentId !== null && (
          <section className="ai-preflight ai-chat-review" aria-labelledby={reviewId}>
            <h4 id={reviewId}>{t('ai.preflight')}</h4>
            <dl className="ai-facts">
              <div>
                <dt>{t('ai.sentTo')}</dt>
                <dd>{review.provider === 'claude' ? t('ai.toAnthropic', { host: review.destination }) : t('ai.toThisComputer', { url: review.destination })}</dd>
              </div>
              <div>
                <dt>{t('ai.model')}</dt>
                <dd dir="ltr">{review.model}</dd>
              </div>
              {review.files ? (
                <div>
                  <dt>{t('ai.scope.reviewFiles', { count: review.files.length })}</dt>
                  <dd>
                    <ul className="ai-review-files">
                      {review.files.map((name) => (
                        <li key={name} dir="auto">
                          {name}
                        </li>
                      ))}
                    </ul>
                  </dd>
                </div>
              ) : review.pageCount === 0 ? null : (
                <div>
                  <dt>{t('ai.chat.reviewDocument')}</dt>
                  <dd>{t(review.whole ? 'ai.chat.reviewWhole' : 'ai.chat.reviewParts', { total: review.pageCount, characters: numbers.format(review.characters) })}</dd>
                </div>
              )}
              <div>
                <dt>{t('ai.chat.reviewNow')}</dt>
                <dd>{t('ai.chat.reviewNowCount', { characters: numbers.format(review.prompt.system.length + review.prompt.user.length) })}</dd>
              </div>
            </dl>
            <p className="tool-panel-note">{t('ai.chat.reviewOnce')}</p>
            <details className="ai-exact" open={showText} onToggle={(event) => setShowText(event.currentTarget.open)}>
              <summary>{t('ai.showText')}</summary>
              {showText && <pre>{`${review.prompt.system}\n\n${review.prompt.user}`}</pre>}
            </details>
            <div className="tool-actions">
              <IconButton label={t(review.provider === 'claude' ? 'ai.sendClaude' : 'ai.sendLocal')} icon={<Icon of={ArrowUp} />} showLabel variant="primary" onClick={() => approve(documentId)} />
              <IconButton label={t('ai.discard')} icon={<Icon of={Square} />} showLabel onClick={() => discard(documentId)} />
            </div>
          </section>
        )}
      </div>

      <ul className="ai-chips" aria-label={t('ai.card.chips')}>
        {scope === 'chat' && GENERAL_CHIPS.map((chip) => (
          <li key={chip.id}>
            <button
              type="button"
              className="ai-chip"
              disabled={!canSend}
              onClick={() => {
                const text = t(chip.prompt);
                // "Write an email…" is finished by the person: it goes into the input, not to the model.
                if (chip.draft) {
                  if (documentId !== null) setDraft(documentId, text);
                } else send({ kind: 'question', text });
                input.current?.focus();
              }}
            >
              {t(chip.label)}
            </button>
          </li>
        ))}
        {scope !== 'chat' && chosenChips(settings.aiPrompts, settings.hiddenAiPrompts).map((chip) => (
          <li key={chip.id}>
            <button
              type="button"
              className="ai-chip"
              disabled={!canSend || (chip.kind === 'translate' && !hasDocument)}
              onClick={() => {
                const text = t(chip.prompt);
                send(chip.kind === 'translate' ? { kind: 'translate', text, page: currentPage } : { kind: chip.kind, text });
                input.current?.focus();
              }}
            >
              {t(chip.label)}
            </button>
          </li>
        ))}
      </ul>
      {talking === 'form' && <FormTalkPanel form={talk.form} voice={voice} registry={services.embedRegistry} silent={talk.silent} />}
      {(talking === 'converse' || talking === 'dictate') && (
        <section className="talk-chat" aria-label={t(talking === 'converse' ? 'talk.title' : 'talk.dictate')}>
          <TalkStatus voice={voice} onSpeak={() => (talking === 'converse' ? talk.converse() : void talk.dictate())}>
            <IconButton label={t('talk.end')} icon={<Icon of={Square} size={12} />} onClick={talk.end} />
          </TalkStatus>
          {talk.silent && talking === 'converse' && <p className="talk-note">{t('talk.noVoice')}</p>}
        </section>
      )}
      <form noValidate
        className="ai-composer"
        onSubmit={(event) => {
          event.preventDefault();
          sendTyped();
        }}
      >
        <label className="sr-only" htmlFor={inputId}>
          {t('ai.chat.input')}
        </label>
        <textarea
          id={inputId}
          ref={input}
          className="ai-input"
          // What is typed takes its own direction; the empty field's hint takes the interface's.
          dir={draft.length === 0 ? dir : 'auto'}
          rows={1}
          maxLength={2000}
          placeholder={t(scope === 'chat' ? 'ai.general.placeholder' : scope === 'library' ? (props.libraryReady ? 'ai.scope.placeholderLibrary' : 'ai.scope.noLibrary') : hasDocument ? (scope === 'open' ? 'ai.scope.placeholderOpen' : 'ai.chat.placeholder') : 'tool.openFirst')}
          disabled={!ready}
          value={draft}
          onChange={(event) => documentId !== null && setDraft(documentId, event.target.value)}
          onKeyDown={(event) => {
            // Enter sends; Shift+Enter is a new line; Enter that ends a composition (Arabic, CJK input) does neither.
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              sendTyped();
            }
          }}
        />
        {talks && talking === null && (
          <>
            {offersForm && <IconButton className="ai-talk" label={t('talk.fillForm')} icon={<Icon of={ClipboardPen} size={16} />} onClick={talk.fill} />}
            <IconButton className="ai-talk" label={t('talk.dictate')} icon={<Icon of={Mic} size={16} />} disabled={!ready} onClick={() => void talk.dictate()} />
            <IconButton className="ai-talk" label={t('talk.converse')} icon={<Icon of={AudioLines} size={16} />} disabled={!canSend} onClick={talk.converse} />
          </>
        )}
        {busy && documentId !== null ? (
          <IconButton
            className="ai-send ai-send-stop"
            label={t('ai.stop')}
            icon={<Icon of={Square} size={12} />}
            onClick={() => {
              stop(documentId);
              input.current?.focus();
            }}
          />
        ) : (
          <IconButton className="ai-send" label={t('ai.chat.send')} icon={<Icon of={ArrowUp} size={16} />} variant="primary" type="submit" disabled={!canSend || draft.trim().length === 0} />
        )}
      </form>
      <p className="ai-where">{missing !== null && ready ? t(missing) : props.where}</p>
    </div>
  );
}
