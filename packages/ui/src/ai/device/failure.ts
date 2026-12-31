import type { TKey, TParams } from '../../i18n/messages';

export interface FailureNote {
  key: TKey;
  params?: TParams;
}

/**
 * What a failure of the model on this device is called for the person. The
 * engine reports in its own words — `E_TOO_BIG`, "E_AI: the engine has
 * stopped", llama.cpp's English — and the chat used to show those as they
 * came. Each known one now has its own line, in both languages, that says
 * what happened and what to do next; an unknown one keeps the engine's
 * words after such a line, for whoever is asked to help.
 */
export function deviceFailureNote(message: string): FailureNote {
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

/**
 * Why the model could not be brought, for the person: what happened and what
 * to do. The host's own line ("E_NET: io: failed to lookup address
 * information", a checksum, "os error 28") goes to the log.
 */
export function downloadFailureNote(message: string): FailureNote {
  // A full disk, as macOS and Linux (28), Windows (112, 39) and a browser number or name it.
  if (/os error (?:28|39|112)\b|no space left|not enough space|disk is full|quota/i.test(message)) return { key: 'ai.device.get.full' };
  if (/VERIFY/.test(message)) return { key: 'ai.device.get.damaged' };
  if (/no WebAssembly|no storage/.test(message)) return { key: 'ai.device.fail.browser' };
  if (/E_NET|fetch|network/i.test(message)) return { key: 'ai.device.get.offline' };
  if (/E_IO/.test(message)) return { key: 'ai.device.get.notSaved' };
  return { key: 'ai.device.get.failed' };
}

export function removalFailureNote(): FailureNote {
  return { key: 'ai.device.get.notRemoved' };
}

/** Why the model cannot be used here at all. */
export function unavailableNote(reason: string): FailureNote {
  return { key: /no WebAssembly|no storage/.test(reason) ? 'ai.device.fail.browser' : 'ai.deviceUnavailable' };
}
