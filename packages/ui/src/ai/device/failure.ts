import type { TKey, TParams } from '../../i18n/messages';

/**
 * What a failure of the model on this device is called for the person. The
 * engine reports in its own words — `E_TOO_BIG`, "E_AI: the engine has
 * stopped", llama.cpp's English — and the chat used to show those as they
 * came. Each known one now has its own line, in both languages, that says
 * what happened and what to do next; an unknown one keeps the engine's
 * words after such a line, for whoever is asked to help.
 */
export function deviceFailureNote(message: string): { key: TKey; params?: TParams } {
  if (/E_MODEL_MISSING/.test(message)) return { key: 'ai.modelMissing' };
  if (/E_TOO_BIG/.test(message)) return { key: 'ai.device.fail.tooBig' };
  if (/E_AI_CPU/.test(message)) return { key: 'ai.device.fail.cpu' };
  if (/E_TIMEOUT/.test(message)) return { key: 'ai.device.fail.timeout' };
  if (/engine has stopped/i.test(message)) return { key: 'ai.device.fail.stopped' };
  // The model could not be read into memory, or the memory ran out while it worked (llama.cpp, and WebAssembly in a browser).
  if (/cannot load the (model|projector)|out of memory|out of bounds|failed to allocate|bad_alloc|memory access|E_NO_MEMORY|NoKvCacheSlot|unable to allocate/i.test(message)) return { key: 'ai.device.fail.memory' };
  if (/no WebAssembly|no storage|E_DEVICE\b/.test(message)) return { key: 'ai.device.fail.browser' };
  return { key: 'ai.deviceFailed', params: { message: message.replace(/^E_[A-Z_]+:\s*/, '').slice(0, 200) } };
}
