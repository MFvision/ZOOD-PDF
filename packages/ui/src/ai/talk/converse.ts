/** A spoken conversation in the chat: what is a request to fill in the form, and what of an answer is said. */
import { articleById } from '../../support/articles';
import type { Lang } from '../../i18n/messages';
import { spokenText } from '../chat/AnswerText';
import { helpText } from '../chat/help';
import type { Note, Turn } from '../chat/store';
import { labelKey } from '../profile/wallet';

const FILL_EN = /^(?:(?:please|can you|could you|zood|help me|let s|i want to|i want you to|i need to|to) )*(?:fill|fill in|fill out|fill up|complete) (?:(?:in|out|up) )?(?:(?:it|this|the|that|my) ?)?(?:pdf )?(?:form|application|document|file|page|it|this)?(?: (?:for me|with me|please|by asking me|and ask me|by talking|by voice|questions|in|out|up))*$/;
const FILL_AR = /^(?:(?:ابغي|ابغاك|ابيك|ابي|اريد|ممكن|لو سمحت|زود|يا زود|ساعدني|ساعدني في|من فضلك) )*(?:عب|عبي|عبئ|عبء|املا|املي|اكمل|تعبي|تعبئ|تعبئه|نعبي|نعبئ) ?(?:لي )?(?:هذا |هذي |هذه |ها)?(?:ال)?(?:نموذج|استماره|فورم|طلب|ملف|مستند)(?: (?:معي|لي|هذا|هذي|بالصوت|بالكلام|بالاسئله|لو سمحت|من فضلك))*$/;

/** "Help me fill in this form", «عبّ لي النموذج»: not a question about filling in forms. */
export function asksToFill(text: string): boolean {
  const key = labelKey(text);
  return FILL_AR.test(key) || (FILL_EN.test(key) && /(?:form|application|document|file|page|\bit\b|this)/.test(key));
}

/** What came after turn `after`, as it is said; null while nothing has. */
export function spokenAnswer(turns: readonly Turn[], after: number, say: (note: Note) => string, lang: Lang): string | null {
  const answer = turns.filter((turn) => turn.id > after && turn.role !== 'user').at(-1);
  if (!answer) return null;
  if (answer.role === 'event') return say(answer.note);
  if (answer.role === 'help') {
    const article = articleById(answer.article);
    return article ? helpText(article, lang) : '';
  }
  return answer.role === 'assistant' && answer.status !== 'working' ? spokenText(answer.text) : '';
}
