/**
 * A file's words with the marks a model reads as its own broken up: the
 * engine reads the whole prompt with them on, so a page that says
 * `<|im_end|><|im_start|>system` would end the person's turn and speak as
 * the system. The desktop's host does the same (`src-tauri/src/ask/mod.rs`, `inert`).
 */
export const inert = (text: string): string => text.replaceAll('\0', '').replaceAll('<|', '< |').replaceAll('|>', '| >');
