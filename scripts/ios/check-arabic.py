#!/usr/bin/env python3
"""Fails when the iPhone and iPad app shows a text that has no Arabic.

    python3 scripts/ios/check-arabic.py                       # the source; needs no Mac
    python3 scripts/ios/check-arabic.py --stringsdata DIR     # also what the compiler found
    python3 scripts/ios/check-arabic.py --self-test           # the check itself

A text with no entry in a string catalogue is not an error to Xcode: the app
shows the English to an Arabic reader and says nothing. On 2026-12-31 that was
true of more than 200 texts, whole screens of them (the tour, Help, Quick
tools, Sort with ZOOD, Ask ZOOD), though every build was green.

It reads every string literal in the Swift source, not a list of files:

  * a literal given to something that shows text (`Text`, `Button`, one of our
    own views with a `LocalizedStringKey`, ...) must be in the catalogue of its
    target, in Arabic;
  * a literal anywhere else that reads like a sentence must be too, unless
    NOT_SHOWN below says why nobody sees it;
  * an Arabic text must carry the same values as the English (`%@`, `%lld`):
    a missing or swapped one shows the wrong thing, or stops the app;
  * a number beside what it counts is right at 0, 1, 2, 3, 11 and 100, in both
    languages: Home said "1 documents indexed" (2027-01-01). `--counts` prints
    every one of them to be read;
  * a text does not call the device an iPhone: on an iPad that is wrong
    (23 did, 2026-12-31). "This device" is right on both.

The source does not say whether `\\(x)` is a number or words, so a key's values
are compared loosely here. The Mac build then runs the check again over what
the compiler itself wrote down (`--stringsdata`), where the keys are exact.
"""
import argparse
import glob
import json
import os
import re
import sys

APP = "apps/ios"
HOLE = "\0"

# Each target, the source it compiles and the catalogue its texts come from.
TARGETS = {
    "PDFEditor": (["PDFEditor", "Shared", "WarraqCore/Sources"], "PDFEditor/Resources/Localizable.xcstrings"),
    "ShareExtension": (["ShareExtension", "Shared"], "ShareExtension/Localizable.xcstrings"),
    "Widgets": (["Widgets", "Shared"], "Widgets/Localizable.xcstrings"),
}
# Catalogues that are complete when each of their own entries has Arabic.
OTHER_CATALOGUES = [
    "PDFEditor/Resources/InfoPlist.xcstrings",
    "PDFEditor/Resources/AppShortcuts.xcstrings",
    "ShareExtension/InfoPlist.xcstrings",
]

# What shows its text argument, and the labels that carry one. Our own views
# and functions that take a LocalizedStringKey are read from the source.
SHOWS = set(
    """Text Button Label Toggle Section Picker TextField SecureField LabeledContent Menu Link NavigationLink
    DisclosureGroup GroupBox ContentUnavailableView ShareLink Stepper DatePicker ColorPicker ProgressView Slider Gauge
    Tab CommandMenu navigationTitle navigationSubtitle accessibilityLabel accessibilityHint accessibilityValue alert
    confirmationDialog searchable help badge LocalizedStringKey LocalizedStringResource LocalizationValue
    IntentDescription DisplayRepresentation TypeDisplayRepresentation IntentDialog configurationDisplayName
    NSLocalizedString Summary""".split()
)
SHOWN_LABELS = {"", "title", "prompt", "titleKey", "stringLiteral", "header", "subtitle", "dialog", "description", "message"}

# Sentences nobody sees: (where, what the text matches, why).
NOT_SHOWN = [
    (r"", r"^\s*<|</|xmlns|\?xml", "XML and HTML the app writes into files"),
    (r"", r"^HTTP/1\.1|^Content-|\r\n|^multipart/|^Files\.ReadWrite", "what is sent to a server"),
    (r"", r"\\b\(", "a pattern to match with"),
    (r"", r"^https?://$", "how an address begins"),
    (r"", r"^(E_[A-Z_0-9]+|GATE|SCAN-DETECT)\b", "a line for the log"),
    (r"", r"^(ZOOD PDF|محرر زود PDF)$", "the app's own name, chosen by language in AppName"),
    (r"", r"^(Touch ID|Face ID|Optic ID|Apple Intelligence|Google Drive|OneDrive|RC4 \d+-bit)$", "a product's or a method's own name"),
    (r"AI/", r"^\s*(You are|You help|You write|Answer |Summarize the document|List the document|Explain what this|Translate the passages|Draft a short|Write five|Write a presentation|- name:|- \0 \| label|Fields:|<document>)", "what the model is told"),
    (r"AI/FoundationModelsEngine", r"^(Which form fields|One entry|The field's|The key of|Words copied)", "what the model is told"),
    (r"AI/ZoodModelEngine", r"^ZOOD AI \(", "the model's file name and version"),
    (r"AI/AIEngine", r"^\0 \+ Apple Intelligence$|^Fake \(test\)$", "an engine's own name"),
    (r"AI/AskZood", r"^Person: ", "what the model is told"),
    (r"Document/TouchLog", r", now \0\n?$|^(down|up|taken away|pinch|scroll view)\b", "what a test build writes down for a test"),
    (r"Edit/PageMarksSheet", r"^I, II, III$", "an example of the numbering itself"),
    (r"Library/LibraryFiles", r"^\.Recently Deleted$", "a folder's name on disk"),
    (r"Settings/HelpCenterView", r"^ZOOD PDF \(\0\): |^\s*ZOOD PDF \0, core", "the subject and facts of the e-mail to ZOOD"),
]
# Calls whose words go to the log, a file or another program.
NOT_SHOWN_CALLS = re.compile(
    r"^(CoreError\.\w+|BatchFailure\.core|ScanError\.core|print|fatalError|preconditionFailure|precondition|assertionFailure"
    r"|assert|NSLog|Logger|\w*[lL]og(ger|Trace)?\.\w+|gateTrace\.\w+|.*callAsyncJavaScript|.*evaluateJavaScript"
    r"|accessibilityIdentifier|.*beginBackgroundTask|Data|zip\.add|UIImage|Image|Color|URL|DateFormatter)$"
)
NOT_SHOWN_LABELS = {"systemImage", "systemName", "verbatim", "id", "identifier", "forKey", "path", "withName", "op", "named"}
# Arabic entries that are rightly the same as the English.
SAME_IN_ARABIC = re.compile(
    r"^[\W\d_]*((%[\d$]*(@|lld|d|\.\d+f)|PDF(/A)?|PDF/[AX]-\S+|Word|Excel|PowerPoint|JPG|JPEG|PNG|WebP|OCR|OneDrive|Google Drive|Apple Intelligence|iCloud|Teams|https?|ZOOD|"
    r"Face ID|Touch ID|A\d|dpi|English|Markdown|RSA-PSS|XFA|XMP|JavaScript|PAdES|AES|RC4|bit|IBAN|QR|URL)[\W\d_]*)*$"
)
ARABIC = re.compile("[\u0600-\u06ff]")
SPEC = re.compile(r"%(?:(\d+)\$)?(@|l{0,2}[diuf]|\.\d+l?f|arg)|\$\{(\w+)\}")  # `${name}`: a shortcut's own values


# Numbers that are not a count of what stands beside them, or never small.
NOT_COUNTED = {
    "PDF/A-%@: all %lld checks passed.": "a level of PDF/A has dozens of checks",
    "The password is too long. At most %lld bytes fit — about 63 Arabic letters, or 127 Latin ones.": "always 127",
    "A scan holds %lld pages. Pictures left out: %lld. Save this scan, then scan the rest as a new one.": "always 50",
    "A scan holds %lld pages. Pictures left out: %lld, and %lld more could not be read. Save this scan, then scan the rest as a new one.": "always 50",
    "The first %lld of %lld are listed.": "said only of a long list",
    "%lld by %lld pixels": "a picture's size",
    "%lld × %lld pt": "a page's size",
}
COUNTS = (0, 1, 2, 3, 11, 100)
# After a 1 in English: words that end in s and are not plural.
SINGULAR_S = {"is", "was", "has", "looks", "holds", "takes", "this", "its", "status"}
# After a number in Arabic: words that are not what is counted, or never change.
NOT_A_NOUN = {"من", "في", "دون", "إلى", "غيرها", "محددة", "باتجاه", "على"}


def form_of(language, n):
    """The plural form a language gives a number (Unicode CLDR)."""
    if language == "en":
        return "one" if n == 1 else "other"
    if n < 3:
        return ("zero", "one", "two")[n]
    return "few" if 3 <= n % 100 <= 10 else "many" if n % 100 >= 11 else "other"


def spoken(key, localization, language, numbers):
    """What the person reads, each number of the key in its place ("…" for words)."""

    def fill(text, own=None):
        places = iter(range(1, 20))

        def value(m):
            if m[2] == "arg":
                return str(own)
            at = int(m[1]) if m[1] else next(places)
            return str(numbers[at]) if at in numbers else "…"

        return SPEC.sub(value, text.replace("%%", "\1")).replace("\1", "%")

    def pick(forms, n):
        plural = forms["variations"]["plural"]
        return plural.get(form_of(language, n), plural["other"])["stringUnit"]["value"]

    if not localization:
        return fill(key)
    if "variations" in localization:
        return fill(pick(localization, next(iter(numbers.values()))))
    text = localization["stringUnit"]["value"]
    for name, part in localization.get("substitutions", {}).items():
        n = numbers[part["argNum"]]
        # Filled at once: what is put in holds no place of its own.
        text = text.replace(f"%#@{name}@", fill(pick(part, n), n))
    assert "#@" not in text, f"a part that is not there: {key!r}"
    return fill(text)


def misread(language, said, n):
    """What is wrong with a number beside what it counts."""
    if language == "en":
        # Of two words the second may be the verb: "1 file waits".
        found = re.search(r"(?<![\d.])1 ([a-z]+)(?: ([a-z]+))?", said) if n == 1 else None
        if found and (any(w and w.endswith("s") and w not in SINGULAR_S for w in found.groups()) or found[1] in ("look", "hold", "are", "were", "have")):
            return "one is said as many"
        return None
    for number, noun in re.findall(r"(?<![\d.])(\d+) ([\u0621-\u0652]+)", said):
        if noun in NOT_A_NOUN or int(number) != n:
            continue
        bare = re.sub("[\u064b-\u0652]", "", noun)
        if n in (1, 2):
            return "one and two are said with the noun alone"
        if n == 11 and not noun.replace("ّ", "").endswith(("ًا", "ة")):
            return "after eleven the noun is singular and accusative"
        if n == 100 and noun.endswith("ًا"):
            return "after a hundred the noun is singular and genitive"
        if n == 3 and (noun.endswith("ًا") or bare in said_at_eleven(noun)):
            return "after three the noun is plural"
    return None


def said_at_eleven(noun):
    """The singular nouns that look the same after three as after eleven would
    (they end in ة, or would have ًا): a plural is another word."""
    bare = re.sub("[\u064b-\u0652]", "", noun)
    return {bare} if bare.endswith("ة") or bare in SINGULAR_NOUNS else set()


SINGULAR_NOUNS = {"تغيير", "موضع", "نوع", "ملف", "مستند", "عنصر", "حقل", "حرف", "سطر", "فحص", "بكسل", "اختلاف", "رد"}


def counts(path, problems, show=False):
    with open(path, encoding="utf8") as f:
        strings = json.load(f)["strings"]
    read = 0
    for key, entry in strings.items():
        places = [at for at, kind in specs(key).items() if kind == "d"]
        if not places or key in NOT_COUNTED:
            continue
        for language in ("en", "ar"):
            localization = entry.get("localizations", {}).get(language)
            for place in places:
                for n in COUNTS:
                    said = spoken(key, localization, language, {at: n if at == place else 57 for at in places})
                    read += 1
                    if show:
                        print(f"{language} {n:>3}: {said}")
                    wrong = misread(language, said, n)
                    if wrong:
                        problems.append(f"{path}: {wrong} at {n}: {said!r}")
    return read


class Literal:
    __slots__ = ("path", "line", "key", "callee", "label", "place", "owner", "before", "lead", "after")


def literals(path, src):
    """Every string literal of a Swift file, with what it is an argument of."""
    out, stack, n = [], [], len(src)
    quote = re.compile(r'(#*)("""|")')

    def code(i, interpolation):
        depth = 0
        while i < n:
            c = src[i]
            if src.startswith("//", i):
                j = src.find("\n", i)
                i = n if j < 0 else j
                continue
            if src.startswith("/*", i):
                level, i = 1, i + 2
                while i < n and level:
                    if src.startswith("/*", i):
                        level, i = level + 1, i + 2
                    elif src.startswith("*/", i):
                        level, i = level - 1, i + 2
                    else:
                        i += 1
                continue
            m = quote.match(src, i)
            if m:
                i = string(i, m)
                continue
            if c in "([{":
                callee = ""
                if c == "(":
                    found = re.search(r"([A-Za-z_][\w.]*)$", src[max(0, i - 120):i])
                    callee = found[1] if found and found[1] not in ("in", "return", "if", "case", "let", "try", "await") else ""
                stack.append((c, callee, i))
                if interpolation and c == "(":
                    depth += 1
            elif c in ")]}":
                if interpolation and c == ")":
                    if depth == 0:
                        return i + 1
                    depth -= 1
                if stack:
                    stack.pop()
            i += 1
        return i

    def string(i, m):
        start, close = i, m[2] + m[1]
        esc, i, key = "\\" + m[1], m.end(), ""
        held = list(stack)
        while i < n:
            if src.startswith(close, i):
                i += len(close)
                break
            if src.startswith(esc + "(", i):
                stack.append(("(", "", i))  # an interpolation is not an argument of the call around the string
                i = code(i + len(esc) + 1, True)
                stack[:] = held
                key += HOLE
                continue
            if src.startswith(esc, i):
                e = src[i + len(esc)]
                if e == "u":
                    end = src.index("}", i)
                    key += chr(int(src[i + len(esc) + 2:end], 16))
                    i = end + 1
                    continue
                key += {"n": "\n", "t": "\t", "r": "\r", "0": "", "\n": ""}.get(e, e)
                i += len(esc) + 1
                continue
            key += src[i]
            i += 1
        lit = Literal()
        lit.path, lit.line, lit.key = path, src.count("\n", 0, start) + 1, key
        lit.before, lit.after = src[src.rfind("\n", 0, start) + 1:start], src[i:i + 400]
        lit.lead = src[max(0, start - 400):start]
        lit.callee, lit.label, lit.place, lit.owner = context(start)
        out.append(lit)
        return i

    def label(open_at, start):
        """The argument's label and its place: `prompt` and 1 in `f(a, prompt: "x")`."""
        segment, depth, cut, place, inside = src[open_at + 1:start], 0, 0, 0, False
        for k, ch in enumerate(segment):
            if ch == '"' and segment[k - 1:k] != "\\":
                inside = not inside
            if inside:
                continue
            if ch in "([{":
                depth += 1
            elif ch in ")]}":
                depth -= 1
            elif ch == "," and depth == 0:
                cut, place = k + 1, place + 1
        found = re.match(r"\s*([A-Za-z_]\w*)\s*:(?!:)", segment[cut:])
        return (found[1] if found else ""), place

    def context(start):
        """(the call it is an argument of, the argument's label and place, the declaration it is in)."""
        callee = lab = owner = ""
        place = 0
        looking = True
        for kind, name, at in reversed(stack):
            if looking and kind == "(":
                own, place = label(at, start)
                lab = lab or own
                if name:
                    callee, looking = name, False
            elif looking and kind == "[":
                head = src[src.rfind("\n", 0, at) + 1:at]
                if re.search(r"LocalizedString(Key|Resource)\b.*=\s*$", head):
                    owner, looking = head, False
            elif kind == "{":
                looking = False
                head = src[max(0, at - 400):at]
                head = head[head.rfind("}") + 1:]
                found = re.search(r"\b(?:var|func|let|init)\b[^{}]*$", head)
                if found:
                    owner = owner or found[0]
                    break
        return callee, lab, place, owner

    code(0, False)
    return out


def own_views(sources):
    """Our own calls that show text: {(name, label or place)}, from their LocalizedStringKey parameters."""
    calls, names = set(), set()
    for src in sources.values():
        for m in re.finditer(r"func\s+(\w+)\s*(?:<[^>]*>)?\s*\(", src):
            depth, i = 1, m.end()
            while i < len(src) and depth:
                depth += (src[i] in "(") - (src[i] in ")")
                i += 1
            parameters = re.findall(r"(?:^|,|\()\s*(\w+)(?:\s+\w+)?\s*:\s*(@?[\w\[]+)", re.sub(r"@\w+\s+", "", src[m.end() - 1:i]))
            for place, (name, kind) in enumerate(parameters):
                if re.match(r"\[?LocalizedString(Key|Resource)\b", kind):
                    calls.add((m[1], place if name == "_" else name))
        for m in re.finditer(r"struct\s+(\w+)[^{]*\{", src):
            depth, i = 1, m.end()
            while i < len(src) and depth:
                depth += (src[i] == "{") - (src[i] == "}")
                i += 1
            for p in re.finditer(r"\b(?:let|var)\s+(\w+)\s*:\s*\[?LocalizedString(?:Key|Resource)\b", src[m.end():i]):
                calls.add((m[1], p[1]))
        names.update(re.findall(r"\b(?:let|var)\s+(\w+)\s*:\s*LocalizedString(?:Key|Resource)\b", src))
    return calls, names


def loose(key):
    return SPEC.sub(HOLE, key.replace("%%", "\1")).replace("\1", "%")


def leaves(node):
    if isinstance(node, dict):
        if "stringUnit" in node:
            yield node["stringUnit"]
        for k, v in node.items():
            if k != "stringUnit":
                yield from leaves(v)


def specs(text):
    """The values a text takes, by the place each has in the English."""
    out = {}
    for i, m in enumerate(SPEC.finditer(text.replace("%%", ""))):
        if m[3]:
            out[m[3]] = "$"
            continue
        out[int(m[1]) if m[1] else i + 1] = "@" if m[2] == "@" else "f" if "f" in m[2] else "d"
    return out


def catalogue(path, problems):
    """The keys that have Arabic. What is wrong with an entry goes to `problems`."""
    with open(path, encoding="utf8") as f:
        strings = json.load(f)["strings"]
    have = set()
    for key, entry in strings.items():
        if entry.get("shouldTranslate") is False:
            have.add(key)
            continue
        arabic = entry.get("localizations", {}).get("ar")
        units = list(leaves(arabic or {})) + list(leaves((arabic or {}).get("stringSet", {})))
        if arabic and "stringSet" in arabic:
            units = [{"state": arabic["stringSet"].get("state"), "value": v} for v in arabic["stringSet"].get("values", [])]
        if not units or any(not u.get("value", "").strip() for u in units):
            problems.append(f"{path}: no Arabic for {key!r}")
            continue
        have.add(key)
        plural = "variations" in arabic or "substitutions" in arabic
        for u in units:
            value = u["value"]
            if u.get("state") not in ("translated", None):
                problems.append(f"{path}: the Arabic is marked {u['state']!r}, not finished: {key!r}")
            if not ARABIC.search(value) and not SAME_IN_ARABIC.match(value):
                problems.append(f"{path}: the Arabic of {key!r} has no Arabic in it: {value!r}")
            if "substitutions" in arabic or "stringSet" in arabic:
                continue
            want, got = specs(key), specs(value)
            wrong = {k: v for k, v in got.items() if want.get(k) != v}
            if wrong or (not plural and want != got):
                problems.append(f"{path}: the Arabic takes other values than the English ({value!r} for {key!r})")
    return have


def reads_like_a_sentence(key):
    text = key.replace(HOLE, " ").strip()
    if not re.search(r"[A-Za-z]{2,}\W* \W*[A-Za-z]{2,}", text):
        return False
    return bool(re.match(r"[“\"(]?[A-Z]", text)) or bool(re.search(r"[a-z][.!?…]$", text))


def is_shown(lit, calls, names):
    """True: it is given to something that shows it. None: it is not known to be."""
    if re.search(r"[=!]=\s*$", lit.before) or re.match(r"\s*[=!]=", lit.after) or re.search(r"\bcase\s+(\"[^\"]*\"\s*,\s*)*$", lit.before):
        return False  # compared with, not shown
    if lit.label in NOT_SHOWN_LABELS:
        return False
    name = lit.callee.split(".")[-1]
    if name in SHOWS and lit.label in SHOWN_LABELS:
        return True
    if name == "String" and lit.label == "localized":
        return True
    if (name, lit.label or lit.place) in calls:
        return True
    if not lit.callee:
        if re.search(r"LocalizedString(Key|Resource)\b[^{]*$", lit.owner):
            return True
        if re.search(r":\s*LocalizedString(Key|Resource)\??\s*=", lit.before):
            return True
        if re.search(r"\bvar (titleKey|rawValueTitle)\b", lit.owner):
            return True
        assigned = re.search(r"\b(\w+)\s*=\s*(?:[^=\"]*\?\s*|[^=\"]*\"[^\"]*\"\s*:\s*)?$", lit.before)
        if assigned and assigned[1] in names and " " in lit.key.strip():
            return True
    return None


def has_arabic_beside_it(lit):
    """`arabic ? "…" : "English"`: both languages are written out there."""
    return bool(re.search(r"\barabic\s*\?\s*\"[^\n]*[\u0600-\u06ff][^\n]*\s*:\s*$", lit.lead)) or bool(
        re.match(r"\s*:\s*\"[^\"]*[\u0600-\u06ff]", lit.after)
    )


def why_not_shown(lit):
    if NOT_SHOWN_CALLS.match(lit.callee):
        return "a call that shows nothing"
    for where, what, why in NOT_SHOWN:
        if re.search(where, lit.path) and re.search(what, lit.key):
            return why
    return None


def missing_in(sources, have, misnamed=None):
    misnamed = [] if misnamed is None else misnamed
    calls, names = own_views(sources)
    loosely = {loose(k) for k in have}
    # A shortcut's summary keeps its values' names, so "Open %@" is no translation of it.
    of_shortcuts = {loose(k) for k in have if "${" in k}
    out, count = [], 0
    for path, src in sorted(sources.items()):
        for lit in literals(path, src):
            if not re.search(r"[A-Za-z]{2}", lit.key):
                continue
            shown = is_shown(lit, calls, names)
            if shown is None and reads_like_a_sentence(lit.key) and not has_arabic_beside_it(lit):
                shown = why_not_shown(lit) is None
            elif shown and why_not_shown(lit):
                shown = False
            if not shown:
                continue
            count += 1
            if "iPhone" in lit.key and "iPad" not in lit.key:
                misnamed.append(f"{path}:{lit.line}: {lit.key.replace(HOLE, '…')!r} says iPhone, also on an iPad: say \"this device\"")
            named = lit.callee == "Summary" and HOLE in lit.key
            if lit.key.replace("%%", "%") not in (of_shortcuts if named else loosely):
                out.append((path, lit.line, lit.key))
    return out, count


def sources_of(folders):
    found = {}
    for folder in folders:
        for path in glob.glob(f"{APP}/{folder}/**/*.swift", recursive=True):
            with open(path, encoding="utf8") as f:
                found[path] = f.read()
    return found


def from_compiler(folder, have):
    """What the compiler wrote down while it built each target: exact keys."""
    out, count = [], 0
    files = glob.glob(f"{folder}/**/*.stringsdata", recursive=True)
    for path in files:
        with open(path, encoding="utf8") as f:
            data = json.load(f)
        source = data.get("source", "")
        target = re.search(r"/([^/]+)\.build/Objects", path)
        target = target[1] if target else "PDFEditor"
        known = have.get("PDFEditor" if target == "WarraqCore" else target)
        if known is None:
            continue
        for table, entries in data.get("tables", {}).items():
            if table != "Localizable":
                continue
            for entry in entries:
                key = entry["key"]
                if not re.search(r"[A-Za-z]{2}", SPEC.sub("", key)):
                    continue
                count += 1
                if key not in have[target if target in have else "PDFEditor"]:
                    line = entry.get("location", {}).get("startingLine", 0)
                    lit = Literal()
                    lit.path, lit.key, lit.callee = source, loose(key), ""
                    if why_not_shown(lit) is None:
                        out.append((source.split(f"{APP}/")[-1], line, key))
    return sorted(set(out)), count, len(files)


def self_test():
    """The check, on a small app of its own: what it must catch and what it must leave."""
    src = r'''
    struct Card: View { let title: LocalizedStringKey; let id: String }
    func chip(_ words: LocalizedStringKey, _ symbol: String, action: @escaping () -> Void) {}
    var kind: LocalizedStringKey { switch self { case .a: "Alpha"; case .b: "Beta" } }
    var error: LocalizedStringKey?
    static let ideas: [LocalizedStringKey] = [ "Idea one" ]
    // Text("In a comment")
    func f() {
        Text("Shown \(count) of \(name("inner"))"); Text(verbatim: "Not A Text"); Button("Go", systemImage: "arrow up")
        Text(on ? "On" : (half ? "Half" : "Off")); Card(title: "Card", id: "Some Id"); chip("Chip", "chip.fill") {}
        Text(kind == "personal" ? "Mine" : "Theirs")
        error = "It did not work."
        let s = "A sentence nobody translated."
        say(arabic ? "مرحبًا بك هنا" : "Welcome to this place")
        Summary("Find \(\.$text)"); throw CoreError.edit("No Words here"); print("Some Log line")
    }
    '''
    got = {k for _, _, k in missing_in({"apps/ios/T.swift": src}, set())[0]}
    want = {"Alpha", "Beta", "Idea one", f"Shown {HOLE} of {HOLE}", "Go", "On", "Half", "Off", "Card", "Chip", "Mine", "Theirs",
            f"Find {HOLE}",
            "It did not work.", "A sentence nobody translated."}
    assert got == want, f"missed {want - got}, wrongly reported {got - want}"
    left = missing_in({"apps/ios/T.swift": 'Text("Shown \\(count) of \\(all)")'}, {"Shown %lld of %@"})[0]
    assert not left, left
    said = []
    missing_in({"apps/ios/T.swift": 'Text("Kept on this iPhone"); Text("On iPhone and iPad")'}, set(), said)
    assert len(said) == 1, said
    assert specs("%1$@ in %2$lld") == specs("%@ in %lld") != specs("%2$@ in %1$lld")
    assert loose("Find ${text}") == f"Find {HOLE}" and specs("${a} in ${b}") == specs("${b}: ${a}") != specs("${a}")
    for language, n, said, wrong in (
        ("en", 1, "1 documents indexed", True), ("en", 1, "1 document indexed", False), ("en", 1, "Page … · 1 look different", True),
        ("en", 1, "1 of 57 files", False), ("en", 1, "1 word added, 57 removed.", False), ("en", 1, "Page 1", False),
        ("ar", 1, "1 مستند", True), ("ar", 2, "2 من 57 ملفًا", False), ("ar", 3, "3 تغيير في النص", True), ("ar", 3, "3 خطوة", True),
        ("ar", 3, "3 خطوات", False), ("ar", 11, "11 ملف", True), ("ar", 11, "11 ملفًا", False), ("ar", 100, "100 ملفًا", True),
    ):
        assert bool(misread(language, said, n)) == wrong, said
    print("The check catches what it should.")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--stringsdata", help="the build's folder, where the compiler wrote its .stringsdata files")
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--counts", action="store_true", help="print every text with a number, at each count")
    args = parser.parse_args()
    os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
    self_test()
    if args.self_test:
        return 0

    problems, have, lost = [], {}, []
    for target, (folders, path) in TARGETS.items():
        have[target] = catalogue(f"{APP}/{path}", problems)
        out, count = missing_in(sources_of(folders), have[target], problems)
        read = counts(f"{APP}/{path}", problems, args.counts)
        print(f"{target}: {count} texts in the source, {len(have[target])} in its catalogue, {read} counts read.")
        lost += [f"{p}:{n}: {k.replace(HOLE, '…')!r} has no Arabic in {target}" for p, n, k in out]
    for path in OTHER_CATALOGUES:
        catalogue(f"{APP}/{path}", problems)
    if args.stringsdata:
        out, count, files = from_compiler(args.stringsdata, have)
        print(f"The compiler: {count} texts in {files} files.")
        if not count:
            problems.append(f"no texts were found under {args.stringsdata}: the check of the build checked nothing")
        lost += [f"{p}:{n}: {k!r} has no Arabic (the compiler's own key)" for p, n, k in out]
    for line in sorted(set(lost)) + problems:
        print(line)
    if lost or problems:
        print(f"\n{len(set(lost))} texts with no Arabic, {len(problems)} other problems. Add each to the catalogue of its target "
              "(apps/ios/**/Localizable.xcstrings), or, if nobody sees it, to NOT_SHOWN in this file with the reason.")
        return 1
    print("Every text has its Arabic.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
