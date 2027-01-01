/**
 * What is typed between Ctrl+F and the search field being there.
 *
 * EmbedPDF draws its search panel a moment after it is asked to, and just
 * after a file opens it is not there to ask for the better part of a second.
 * The words typed meanwhile went to the page: the first letter was lost, and
 * a space turned the page (row G20, 2027-01-01). They are kept here and typed
 * into the field once it has the cursor.
 */

/** Far more than anyone types while a panel is drawn; the rest is let go. */
const MAX_KEPT = 200;

/** Keys typed so far, or null while nothing is waited for. */
let kept: string[] | null = null;

/** A key that is the field's: a letter, or one of those that edit, search and close. */
function isTyping(event: KeyboardEvent): boolean {
  // AltGr types letters, and says it is Ctrl and Alt.
  if ((event.ctrlKey || event.metaKey || event.altKey) && !event.getModifierState('AltGraph')) return false;
  // One character, which may be two units long. An input method's keys are named, and are its own.
  return [...event.key].length === 1 || ['Backspace', 'Enter', 'Escape'].includes(event.key);
}

function hold(event: KeyboardEvent): void {
  if (!kept || event.isComposing || !isTyping(event)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (kept.length < MAX_KEPT) kept.push(event.key);
}

// Listened for from the start, since of two listeners on the window the older
// one goes first, and several others here take the space and the letters.
if (typeof window !== 'undefined') window.addEventListener('keydown', hold, true);

/** From now on what is typed is kept, until `typeInto` or `letTypingGo`. */
export function keepTyping(): void {
  kept ??= [];
}

/** What was kept is forgotten, and keys are the page's again. */
export function letTypingGo(): void {
  kept = null;
}

/** Types what was kept into the field, which has the cursor. */
export function typeInto(field: HTMLInputElement): void {
  const keys = kept ?? [];
  kept = null;
  for (let at = 0; at < keys.length; at += 1) {
    const key = keys[at]!;
    if (key === 'Backspace') document.execCommand('delete');
    else if (key === 'Enter' || key === 'Escape') {
      field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true }));
    } else {
      // As the browser types it: the field's own listeners hear it, and Undo takes it back.
      document.execCommand('insertText', false, key);
    }
  }
}
