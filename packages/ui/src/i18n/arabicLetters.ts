const JOINED: Readonly<Record<string, string>> = {
  'و\u0654': 'ؤ',
  'ي\u0654': 'ئ',
  'ى\u0654': 'ئ',
  'ی\u0654': 'ئ',
  'ا\u0654': 'أ',
  'ا\u0655': 'إ',
  'ا\u0653': 'آ',
};

/**
 * Each letter stored as two characters made one: و and a hamza after it are
 * ؤ, the vowels between them kept. Call it before taking the marks off, which
 * would leave شوون where the person looks for شؤون. The rule is the engine's,
 * `join_two_part_letters` in `warraq-text/src/normalize.rs`; NFC does not join
 * the yaa without dots, nor the Persian one, which look the same here.
 */
export function joinTwoPartLetters(text: string): string {
  return text.replace(/([ويىیا])([\u064B-\u0652\u0656-\u065F\u0670]*)([\u0653-\u0655])/g, (all, letter: string, vowels: string, part: string) => {
    const joined = JOINED[letter + part];
    return joined ? joined + vowels : all;
  });
}
