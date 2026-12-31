/**
 * Catches in the interface that do nothing, and why each may: the list that
 * `silentCatches.test.ts` checks. A file is listed with how many it has and
 * the reason they are harmless (nothing the person did, asked for or kept is
 * lost without a word).
 *
 * To add one: first ask whether the person should be told (`reportFailure`,
 * `orReport`), or the work tried again (`quietly`), or the failure at least
 * logged (`onlyLogged`) — see `failures.ts`. Only when none applies does the
 * count go up here, with the reason. Lower a count when one is removed, so
 * the room is not reused for something else.
 */
export const ALLOWED_SILENT_CATCHES: Readonly<Record<string, { count: number; why: string }>> = {
  "ai/AiPanel.tsx": {
    count: 3,
    why: "A missing answer is handled right there: `null` means \"not available\", and the code below takes the other route or shows its own message.",
  },
  "ai/chat/library.ts": {
    count: 2,
    why: "A Library handle closed after use, and its tags read for display: without them the answer is given from the open document only.",
  },
  "ai/chat/store.ts": {
    count: 4,
    why: "Learning a document's layout and reading other open documents or the Library for an answer are extras: without them the question is still answered from the open document. Kept chats are NOT here: they go through `orReport`.",
  },
  "ai/device/retrieval.ts": {
    count: 1,
    why: "Closing or freeing a handle, a recogniser or an engine that is no longer needed: nothing the person did or kept depends on it.",
  },
  "ai/device/tauriEngine.ts": {
    count: 2,
    why: "Cancelling or stopping work that is already ending (a download, a model answer, a sign-in, an upload session): there is nothing to tell.",
  },
  "ai/device/wllamaEngine.ts": {
    count: 2,
    why: "Closing or freeing a handle, a recogniser or an engine that is no longer needed: nothing the person did or kept depends on it.",
  },
  "ai/profile/WalletEditor.tsx": {
    count: 1,
    why: "The \"Try again\" button of the unreadable-details notice: `loadWallet` itself says the failure (`failure.detailsRead`).",
  },
  "ai/profile/walletState.ts": {
    count: 3,
    why: "`loadWallet` reports a failed read itself before rejecting; these callers only stop the rejection from being reported twice. The chat's read of the Memory gives the model no Memory when it fails and writes nothing.",
  },
  "ask/Bubble.tsx": {
    count: 2,
    why: "Telling the desktop host about a window's state (move, hide, warm a model, pause, watch clicks): the next call says it again, and nothing is kept.",
  },
  "ask/Island.tsx": {
    count: 33,
    why: "Ask ZOOD's island: stopping or cancelling a request that is ending, telling the host where the island is, and questions whose missing answer is handled on the next line (the command book, a decision model that is not ready, a made file's check). Saving to My details and opening History are NOT here: they say their failure.",
  },
  "ask/TodayCard.tsx": {
    count: 1,
    why: "A missing answer is handled right there: `null` means \"not available\", and the code below takes the other route or shows its own message.",
  },
  "ask/memory.ts": {
    count: 1,
    why: "Closing or freeing a handle, a recogniser or an engine that is no longer needed: nothing the person did or kept depends on it.",
  },
  "ask/presence.ts": {
    count: 1,
    why: "Reading the bubble's settings: `null` is shown as \"not available on this system\" by the settings page.",
  },
  "ask/quick.ts": {
    count: 1,
    why: "Telling the desktop host about a window's state (move, hide, warm a model, pause, watch clicks): the next call says it again, and nothing is kept.",
  },
  "ask/read.ts": {
    count: 3,
    why: "Reading the screen for a question: without a picture or text of the window the answer says it could not see it.",
  },
  "ask/settingsBook.ts": {
    count: 4,
    why: "Reading the ring's and the menu's present state to word an answer: without it the answer names the setting without its value.",
  },
  "ask/voice.ts": {
    count: 2,
    why: "No speech engine, or a voice that will not start: the answer is shown as text, which it always is.",
  },
  "batch/BatchPanel.tsx": {
    count: 1,
    why: "Closing or freeing a handle, a recogniser or an engine that is no longer needed: nothing the person did or kept depends on it.",
  },
  "batch/pdfium.ts": {
    count: 3,
    why: "Closing or freeing a handle, a recogniser or an engine that is no longer needed: nothing the person did or kept depends on it.",
  },
  "cloud/CloudContext.tsx": {
    count: 1,
    why: "Only a picture or preview on screen (a thumbnail, a rendered page, a symbol set): without it the plain view is shown.",
  },
  "cloud/onedrive.ts": {
    count: 1,
    why: "Cancelling or stopping work that is already ending (a download, a model answer, a sign-in, an upload session): there is nothing to tell.",
  },
  "cloud/service.ts": {
    count: 1,
    why: "Cancelling or stopping work that is already ending (a download, a model answer, a sign-in, an upload session): there is nothing to tell.",
  },
  "cloud/signin.ts": {
    count: 1,
    why: "Cancelling or stopping work that is already ending (a download, a model answer, a sign-in, an upload session): there is nothing to tell.",
  },
  "compare/ComparePanel.tsx": {
    count: 1,
    why: "The picture comparison beside the text one: when it cannot be made the text differences are still shown.",
  },
  "core/host-tauri.ts": {
    count: 7,
    why: "Unsubscribing from host events, the window-ready and log calls, the debug self-check and a recent file's folder name for display: nothing kept or asked for depends on them. Recent paths, the session and the Library's places are NOT here: they are retried and reported.",
  },
  "create/createPdf.ts": {
    count: 1,
    why: "Pictures the engine cannot read are listed to the person as unreadable on the next line.",
  },
  "create/environment.ts": {
    count: 1,
    why: "Only a picture or preview on screen (a thumbnail, a rendered page, a symbol set): without it the plain view is shown.",
  },
  "create/faces.ts": {
    count: 1,
    why: "A missing answer is handled right there: `null` means \"not available\", and the code below takes the other route or shows its own message.",
  },
  "edit/fontLibrary.ts": {
    count: 4,
    why: "A cache of something that can be fetched or made again: a miss only costs time.",
  },
  "edit/fontMatch.ts": {
    count: 1,
    why: "A missing answer is handled right there: `null` means \"not available\", and the code below takes the other route or shows its own message.",
  },
  "embed/EmbedViewer.tsx": {
    count: 1,
    why: "Closing or freeing a handle, a recogniser or an engine that is no longer needed: nothing the person did or kept depends on it.",
  },
  "embed/embedText.ts": {
    count: 2,
    why: "Closing or freeing a handle, a recogniser or an engine that is no longer needed: nothing the person did or kept depends on it.",
  },
  "embed/savedSignatures.ts": {
    count: 1,
    why: "After the signatures were written to the host's file, the older copy in the webview is cleared; left behind, it is the same signatures and is cleared at the next save.",
  },
  "export/runExport.ts": {
    count: 1,
    why: "Closing or freeing a handle, a recogniser or an engine that is no longer needed: nothing the person did or kept depends on it.",
  },
  "forms/CalculationEditor.tsx": {
    count: 1,
    why: "The live check of a formula while it is typed: the formula is checked again on Save, which says what is wrong.",
  },
  "home/FoldersView.tsx": {
    count: 2,
    why: "Only a picture or preview on screen (a thumbnail, a rendered page, a symbol set): without it the plain view is shown.",
  },
  "home/HomeSearch.tsx": {
    count: 1,
    why: "A missing answer is handled right there: `null` means \"not available\", and the code below takes the other route or shows its own message.",
  },
  "home/StarredView.tsx": {
    count: 2,
    why: "Only a picture or preview on screen (a thumbnail, a rendered page, a symbol set): without it the plain view is shown.",
  },
  "home/recentPicture.ts": {
    count: 1,
    why: "Only a picture or preview on screen (a thumbnail, a rendered page, a symbol set): without it the plain view is shown.",
  },
  "home/useLibraryIndex.ts": {
    count: 3,
    why: "The home screen only reads the Library to show it and never writes it: unread, the Library section is empty here and the Library tool itself says what is wrong.",
  },
  "library/LibraryPanel.tsx": {
    count: 7,
    why: "Thumbnails (a cache), closing the index, stopping the folder watch, and files the watch saw removed (tried again at the next change). Reading and writing the index and its tags are NOT here: an unread index is a shown failure, never an empty Library.",
  },
  "library/ingest.ts": {
    count: 1,
    why: "Closing or freeing a handle, a recogniser or an engine that is no longer needed: nothing the person did or kept depends on it.",
  },
  "library/sources.ts": {
    count: 1,
    why: "Cancelling or stopping work that is already ending (a download, a model answer, a sign-in, an upload session): there is nothing to tell.",
  },
  "marks/PageMarksPanel.tsx": {
    count: 1,
    why: "Asked again in a loop while the view loads the file; when it never comes, the panel says the file could not be read.",
  },
  "ocr/engine.ts": {
    count: 1,
    why: "A missing answer is handled right there: `null` means \"not available\", and the code below takes the other route or shows its own message.",
  },
  "ocr/selfCheck.ts": {
    count: 1,
    why: "A developer's self-check that runs only when asked for by a flag.",
  },
  "print/printPages.ts": {
    count: 1,
    why: "Only a picture or preview on screen (a thumbnail, a rendered page, a symbol set): without it the plain view is shown.",
  },
  "quick/QuickApp.tsx": {
    count: 3,
    why: "Telling the host a quick tool ended and what it made: the window has already shown the person the outcome.",
  },
  "quick/QuickPreview.tsx": {
    count: 1,
    why: "Only a picture or preview on screen (a thumbnail, a rendered page, a symbol set): without it the plain view is shown.",
  },
  "quick/QuickSettings.tsx": {
    count: 1,
    why: "Keeping the right-click menu's words in step with the language: set again at the next start.",
  },
  "quick/runQuick.ts": {
    count: 1,
    why: "Closing or freeing a handle, a recogniser or an engine that is no longer needed: nothing the person did or kept depends on it.",
  },
  "remote/PresentMode.tsx": {
    count: 1,
    why: "Telling the desktop host about a window's state (move, hide, warm a model, pause, watch clicks): the next call says it again, and nothing is kept.",
  },
  "remote/TwinCard.tsx": {
    count: 1,
    why: "The card's first read of its status: the status event that follows fills it.",
  },
  "remote/phone/Files.tsx": {
    count: 1,
    why: "The phone's own share sheet, closed without choosing: not a failure.",
  },
  "remote/useRemoteController.ts": {
    count: 2,
    why: "The remote's first status (the event that follows fills it) and a page picture for a phone that has already left.",
  },
  "settings/pages.tsx": {
    count: 2,
    why: "Reading the ring's and the menu's state to draw the page: unread, the rows show as not available.",
  },
  "shell/askBridge.ts": {
    count: 2,
    why: "A reply to Ask ZOOD's island after it has closed, and a setting's present value read only to word the answer.",
  },
  "signatures/RectPicker.tsx": {
    count: 1,
    why: "Only a picture or preview on screen (a thumbnail, a rendered page, a symbol set): without it the plain view is shown.",
  },
  "sort/SortApp.tsx": {
    count: 4,
    why: "The Sort window: a look at a file that cannot be read shows it without its details, and its spoken reply is also on screen.",
  },
  "sort/ai.ts": {
    count: 2,
    why: "A missing answer is handled right there: `null` means \"not available\", and the code below takes the other route or shows its own message.",
  },
  "sort/stowRun.ts": {
    count: 1,
    why: "A quick tool run from the shelf: every file's own state is read on the next lines and failures are counted and shown.",
  },
  "speech/engines.ts": {
    count: 1,
    why: "Telling the desktop host about a window's state (move, hide, warm a model, pause, watch clicks): the next call says it again, and nothing is kept.",
  },
  "speech/neural.ts": {
    count: 3,
    why: "Cancelling or stopping work that is already ending (a download, a model answer, a sign-in, an upload session): there is nothing to tell.",
  },
  "speech/readAloud.ts": {
    count: 2,
    why: "Speech that is stopped or replaced rejects by design; a real failure is shown by the Read aloud bar's own notice.",
  },
  "state/AppContext.tsx": {
    count: 5,
    why: "Reading a tab's bytes where the fallback (the bytes already held, or the next tab) is on the next line; the queue of files opened from outside, where each file says its own failure; and committing a form field before a save, which the save then checks.",
  },
  "state/underWay.ts": {
    count: 1,
    why: "Bookkeeping of work in flight: the work's own caller handles its failure.",
  },
  "tour/askScene.tsx": {
    count: 2,
    why: "The welcome tour's practice scene: it shows the real control when it can and a picture of it otherwise.",
  },
  "tour/reachScene.tsx": {
    count: 1,
    why: "The welcome tour's practice scene: it shows the real control when it can and a picture of it otherwise.",
  },
  "tour/sortScene.tsx": {
    count: 1,
    why: "The welcome tour's practice scene: it shows the real control when it can and a picture of it otherwise.",
  },
};
