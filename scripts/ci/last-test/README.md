# The last test

One build's own installers, tried on fresh Windows and Mac machines before a
person gets them. Version 1.0 goes out only after this passes **twice in a row
on the same files** (the owner was told so, 2026-12-31). It builds no app,
publishes nothing, touches no update channel and no store.

## Starting it

By hand, `.github/workflows/reopen-check.yml` ("last test (installers)"):

| Input | |
| --- | --- |
| `run` | the number of a CI run: its installers are tested |
| `version` | or a pre-release, like `1.0.0`: the files people will download |
| `parts` | `all`, or some of `engine clicks plain scaled update mac fresh-apple renewed-apple` |
| `specs` | with `clicks` alone: only these specs. With `mac` alone: only the things with this word |
| `old` | the version people have now (0.4.45) |

One more part, `build`, is never in `all`: it builds the Windows app of the
commit given as `run` with `trial.patch` over it, and `clicks` then tries that
app. So a repair that waits for its judge is proven in the real app first.

The job `verdict` ends every run with one list and one line: `NOT PASSED`,
`PASSED once`, or `PASSED, for the second time in a row on the same files`. It
compares the files by sha256, and it also asks for the whole result of CI, of
the iPhone and iPad run and of the Store package at exactly the tested commit.

## The parts

| Part | On | What it does |
| --- | --- | --- |
| `clicks` | 6 Windows machines | our browser specs (`specs.txt`) inside the **installed app**: its own engine, several PDFs chosen together (one window, and the right page under each tab, whenever the second one comes), Windows' real Open and Save windows, saved files read back from the disk; print, through Windows' printer to sheets that are read; which engine draws |
| `plain` | Windows | as a person, nothing reaching into the app: version, 45 seconds open, double-click and a save, coming back where it was left, the ring, right-click tools, Quick View, Ask ZOOD's key, screenshots, memory and processor at rest, uninstalling |
| `scaled` | Windows | the same app on a screen at 175 %, the most GitHub offers: the ring and its drop panel, right-click tools, Quick View, and six of the specs |
| `update` | Windows | 0.4.45 used (tabs, My details, a look, a signature, a Library file, models and voices), then the new installer as the updater runs it, and all of it looked for again; then uninstalled, and the person's own file is still there |
| `mac` | Mac | the main things with the system's own mouse and keyboard, by the names VoiceOver reads: correct a bold, a red and an Arabic word, redact, search in Arabic, PDF to Word, fill and sign a form, print, which engine draws |
| `fresh-apple` | Mac | as `plain`: version, the seal, 45 seconds, Finder and a save, coming back where it was left |
| `renewed-apple` | Mac | the update from 0.4.45 on a Mac |
| (with `version`) | Linux | the update file: this version, the same files people download, and the signature every installed ZOOD asks for |

## How a test reaches the installed app

- **Windows.** WebView2 opens its DevTools port when the machine's own policy
  says so (`HKLM\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments`,
  `install.ps1 -Reach`). The environment variable does nothing, because the app
  sets its own arguments. Windows' windows are answered with window messages
  (`apps/web/e2e/installed.ps1`). A name set in one piece shows in the box and
  is not used: it is typed letter by letter.
- **Mac.** Accessibility, as VoiceOver (`mac-hands.swift`). GitHub's Macs allow it.
- Both empty the app's data, so they refuse to run anywhere but on GitHub.
- `on-build.patch` brings the specs' half (`installed.ts` and its friends) to a
  build that does not hold it yet. Once it is in the tree the patch is not used.

- What the installed app cannot be asked is in `apps/web/installed.config.ts`
  (`NOT_HERE`), each with its reason: a stand-in of the desktop or of a model,
  a touch screen. All of it runs in the browser, in CI.
- Ending ZOOD in every way a person or Windows does, one second after
  something was saved, is `e2e/installed-ended.spec.ts`. Ask for it by name: it
  fails today for a setting and a recent file with Task Manager (a row of the
  bug list), and passes for My details and signatures.

## What no test covers

For the owner's own PC, or a real device:

- a real screen at 200 % (a real one at 175 % is tried, and the specs "at 200%" draw the installed app that fine), two screens, and a window dragged between them;
- Windows' own "unknown publisher" question, and an antivirus;
- the update started from the app's own button: the update file is checked by
  its signature, and the installer is run with the updater's own switches, but
  the two have not been run together against a live channel;
- Ask ZOOD's answers, voice and hearing with the real models: gigabytes, a
  microphone and a loudspeaker;
- a paper printer, and a printer's own settings;
- the phone remote over a real network; cloud drives with a real account;
- Outlook and Teams handing ZOOD a file; files on a network drive or in OneDrive;
- macOS's own check of a downloaded app (notarization, which waits on Apple);
- a real iPhone, iPad or Android phone: simulators only.
