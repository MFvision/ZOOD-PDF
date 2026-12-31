#!/usr/bin/env python3
"""Puts an App Store version of ZOOD PDF together through the App Store
Connect API, so nobody has to drag 40 pictures into a browser:

  1. makes (or finds) the iOS version, e.g. 0.2.0,
  2. attaches the uploaded build once Apple has processed it,
  3. writes "What's new" (and fills an English page if there is none),
  4. gives the English store page its English name and subtitle, and adds
     the search words in EXTRA_KEYWORDS (so "zood" in Latin letters finds
     the app, whose Arabic store name is «محرر زود PDF»),
  5. with --pictures, uploads the framed pictures into the iPhone 6.9",
     iPad 13" and iPhone Duo slots of each language (only those slots: other
     sizes are left as they are; without --pictures the new version keeps
     the pictures of the one before),
  6. with --submit, sends the version to App Review.

The key comes from App Store Connect → Users and Access → Integrations →
App Store Connect API (App Manager role): pass its .p8 file, Key ID and
Issuer ID. Nothing is stored. Only Python 3 and the openssl command are needed.

  python3 scripts/ios/asc-release.py --key ~/Downloads/AuthKey_XXXX.p8 \
      --key-id XXXX --issuer xxxxxxxx-... --version 0.3.0 --build 202611151005 \
      [--pictures ~/Desktop/zood-app-store-pictures-0.2.0] [--submit]

--probe lists the versions, the store names, the search words, the picture
slots and the slot names Apple accepts, and changes nothing.
"""
import argparse
import base64
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

API = "https://api.appstoreconnect.apple.com/v1"
APP_ID = "6816571917"

# Picture folder name -> the App Store's slot. The Duo's name is found at
# run time (see duo_slot), since Apple added it after this was written.
SLOTS = {
    "iPhone-17-Pro-Max": "APP_IPHONE_67",
    "iPad-Pro-13-inch-M5": "APP_IPAD_PRO_3GEN_129",
}

# "What's new" per version. A version that is not here is refused, so that an
# old text never goes out under a new number.
WHATS_NEW = {
    "0.2.0": {
        "ar": "• الصفحة الرئيسية تجمع كل الأدوات، في شكل التبويبات والشكل الكلاسيكي.\n"
              "• OneDrive وGoogle Drive على الرئيسية، مع اختيار حساب العمل أو الحساب الشخصي.\n"
              "• «أضف إلى مستنداتي» لأي ملف فتحته من خارج التطبيق.\n"
              "• صفحتان متجاورتان على الآيباد وعلى iPhone Duo المفتوح.\n"
              "• مساعد ZOOD يعمل على جهازك، وتحسينات في الثبات والسرعة.",
        "en": "• Home shows every tool, in both the Tabs and the Classic menu style.\n"
              "• OneDrive and Google Drive on Home, with a choice of work or personal account.\n"
              "• Add to My documents for any file you open from outside the app.\n"
              "• Two pages side by side on iPad and on an unfolded iPhone Duo.\n"
              "• Ask ZOOD runs on your device, plus steadier and faster everywhere.",
    },
    "0.3.0": {
        "ar": "• رتّب ملفاتك: في «مستنداتي» مجلدات الآن. أعد التسمية وانقل وشارك ورتّب، أو حدّد عدة ملفات معًا.\n"
              "• احذف مطمئنًا: الملفات تبقى في «المحذوفة مؤخرًا» 30 يومًا، وزر «تراجع» يعيدها.\n"
              "• على الآيباد، مكتبتك تبقى بجانب المستند المفتوح. والمسح الضوئي يفتح الكاميرا فورًا.",
        "en": "• Keep your files in order: My documents now has folders. Rename, move, share and sort files, "
              "or pick several at once.\n"
              "• Delete without worry: files wait in Recently deleted for 30 days, and Undo brings them back.\n"
              "• On iPad, your library stays beside the open document. Scan opens the camera straight away.",
    },
}

# The store's own name and subtitle, per language. Arabic is absent on purpose:
# the owner chose «محرر زود PDF» for the Arabic store page (2026-10-20), and
# the English page had been left carrying that Arabic name, so typing "ZOOD
# PDF" found nothing. Each name is tried in turn, in case Apple says one is
# taken. 30 characters at most, each.
STORE_NAMES = {
    "en": {"locale": "en-US", "names": ["ZOOD PDF: Arabic PDF Editor", "ZOOD PDF"],
           "subtitle": "Edit and sign PDFs in Arabic"},
}

# Search words added to a language's keywords when there is room (100
# characters in all). "zood" in Latin letters is in neither the Arabic name
# nor the Arabic keywords otherwise.
EXTRA_KEYWORDS = {"ar": ["zood"], "en": ["zood"]}

EN_PAGE = {
    "description": (
        "A PDF editor built for Arabic from the first line. Text stays joined and right to left, "
        "and search finds a word with or without its tashkeel.\n\n"
        "Read: two pages side by side on iPad and on an unfolded iPhone Duo, night mode, and read aloud.\n"
        "Sign and fill: draw your signature once, and fill forms from your saved details after you check them.\n"
        "Scan: photograph paper, ID cards and whiteboards, and the Arabic text becomes searchable and copyable.\n"
        "Edit and organise: mark up and highlight, reorder pages, combine files, add a password, "
        "or redact what nobody should see.\n"
        "Ask ZOOD: summaries, answers and translation on the device itself. No account, no key, no uploads.\n"
        "Remote: present and control ZOOD PDF on your computer from your phone, and send files between them."
    ),
    "keywords": "pdf,sign,scanner,scan,merge,convert,word,arabic,reader,editor,forms,ipad,ocr,annotate",
    "promotionalText": "Ask ZOOD runs on your iPhone, with no internet. Summarise a file, ask about it, "
                       "sign it and send it. Your files never leave your phone.",
    "supportUrl": "https://pdf.zoodrealty.com/help/",
    "marketingUrl": "https://pdf.zoodrealty.com/",
}


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def der_to_raw(der):
    # ECDSA-Sig-Value ::= SEQUENCE { r INTEGER, s INTEGER } -> r||s, 32 bytes each.
    i = 2 if der[1] < 0x80 else 2 + (der[1] & 0x7F)
    out = b""
    for _ in range(2):
        assert der[i] == 0x02
        n = der[i + 1]
        v = der[i + 2:i + 2 + n].lstrip(b"\0")
        out += v.rjust(32, b"\0")
        i += 2 + n
    return out


class ASC:
    def __init__(self, key, key_id, issuer):
        self.key, self.key_id, self.issuer = key, key_id, issuer
        self.token, self.exp = None, 0

    def jwt(self):
        if self.token and time.time() < self.exp - 60:
            return self.token
        now = int(time.time())
        self.exp = now + 15 * 60
        head = b64url(json.dumps({"alg": "ES256", "kid": self.key_id, "typ": "JWT"}).encode())
        body = b64url(json.dumps({"iss": self.issuer, "iat": now, "exp": self.exp, "aud": "appstoreconnect-v1"}).encode())
        signing = f"{head}.{body}".encode()
        der = subprocess.run(["openssl", "dgst", "-sha256", "-sign", self.key], input=signing,
                             capture_output=True, check=True).stdout
        self.token = f"{head}.{body}.{b64url(der_to_raw(der))}"
        return self.token

    def call(self, method, path, body=None, ok_missing=False):
        url = path if path.startswith("http") else API + path
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method=method, headers={
            "Authorization": f"Bearer {self.jwt()}", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                raw = r.read()
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as e:
            text = e.read().decode(errors="replace")
            if ok_missing and e.code == 404:
                return None
            raise SystemExit(f"{method} {path} -> {e.code}\n{text}")

    def all(self, path):
        out, url = [], path
        while url:
            page = self.call("GET", url)
            out += page.get("data", [])
            url = page.get("links", {}).get("next")
        return out


def lang_of(locale):
    return locale.split("-")[0].lower()


def find_version(asc, version):
    versions = asc.all(f"/apps/{APP_ID}/appStoreVersions?filter[platform]=IOS&limit=50")
    for v in versions:
        if v["attributes"]["versionString"] == version:
            return v
    print(f"creating version {version}")
    return asc.call("POST", "/appStoreVersions", {"data": {
        "type": "appStoreVersions",
        "attributes": {"platform": "IOS", "versionString": version, "releaseType": "AFTER_APPROVAL"},
        "relationships": {"app": {"data": {"type": "apps", "id": APP_ID}}}}})["data"]


def attach_build(asc, version_id, build_number):
    for attempt in range(60):
        builds = asc.all(f"/builds?filter[app]={APP_ID}&filter[version]={build_number}&limit=5")
        if builds and builds[0]["attributes"]["processingState"] == "VALID":
            asc.call("PATCH", f"/appStoreVersions/{version_id}/relationships/build",
                     {"data": {"type": "builds", "id": builds[0]["id"]}})
            print(f"build {build_number} attached")
            return
        state = builds[0]["attributes"]["processingState"] if builds else "not there yet"
        print(f"build {build_number}: {state}; waiting")
        time.sleep(60)
    raise SystemExit("the build was not processed within an hour")


def localizations(asc, version_id):
    return asc.all(f"/appStoreVersions/{version_id}/appStoreVersionLocalizations")


def with_extra_keywords(current, extra):
    """The keywords with each missing extra word added, while they fit in 100."""
    words = [w.strip() for w in (current or "").split(",") if w.strip()]
    for word in extra:
        if word.lower() in (w.lower() for w in words):
            continue
        if len(",".join(words + [word])) > 100:
            print(f"no room left for the search word {word!r}")
            continue
        words.append(word)
    return ",".join(words)


def write_texts(asc, version_id, locs, whats_new):
    langs = {lang_of(l["attributes"]["locale"]) for l in locs}
    if "en" not in langs:
        print("adding the English page")
        asc.call("POST", "/appStoreVersionLocalizations", {"data": {
            "type": "appStoreVersionLocalizations",
            "attributes": {"locale": "en-US", "whatsNew": whats_new["en"], **EN_PAGE},
            "relationships": {"appStoreVersion": {"data": {"type": "appStoreVersions", "id": version_id}}}}})
        locs = localizations(asc, version_id)
    for l in locs:
        locale = l["attributes"]["locale"]
        lang = lang_of(locale)
        text = whats_new.get(lang, whats_new["en"])
        try:
            asc.call("PATCH", f"/appStoreVersionLocalizations/{l['id']}", {"data": {
                "type": "appStoreVersionLocalizations", "id": l["id"], "attributes": {"whatsNew": text}}})
            print(f"what's new written for {locale}")
        except SystemExit as e:
            # The first version of an app has no "What's new" field.
            print(f"what's new not taken for {locale}: {str(e)[:200]}")
        before = l["attributes"].get("keywords") or ""
        after = with_extra_keywords(before, EXTRA_KEYWORDS.get(lang, []))
        if after != before:
            try:
                asc.call("PATCH", f"/appStoreVersionLocalizations/{l['id']}", {"data": {
                    "type": "appStoreVersionLocalizations", "id": l["id"], "attributes": {"keywords": after}}})
                print(f"search words for {locale}: {after}")
            except SystemExit as e:
                print(f"search words not taken for {locale}: {str(e)[:300]}")
    return locs


# The states in which Apple lets the store name and subtitle be edited.
EDITABLE_INFO = {"PREPARE_FOR_SUBMISSION", "READY_FOR_REVIEW", "DEVELOPER_REJECTED", "REJECTED",
                 "METADATA_REJECTED", "INVALID_BINARY"}


def info_state(info):
    return info["attributes"].get("state") or info["attributes"].get("appStoreState")


def write_names(asc):
    """The store name and subtitle of each language in STORE_NAMES. They sit on
    the app's information, not on the version, and Apple reviews them with the
    version. A refusal is said and does not stop the release."""
    infos = asc.all(f"/apps/{APP_ID}/appInfos")
    info = next((i for i in infos if info_state(i) in EDITABLE_INFO), None)
    if info is None:
        print("store names left as they are: no editable app information",
              [info_state(i) for i in infos])
        return
    for lang, want in STORE_NAMES.items():
        if not any(set_name(asc, info["id"], lang, want, name) for name in want["names"]):
            print(f"the {lang} store page keeps the name it had")


def set_name(asc, info_id, lang, want, name):
    """Writes one name (and the subtitle) for a language; False when Apple
    refuses it. The language's entry is made when the editable information
    has none yet, with the privacy links of the entry that is there. If
    making it fails because Apple made one meanwhile, that one is changed."""
    attributes = {"name": name, "subtitle": want["subtitle"]}
    made = False
    while True:
        locs = asc.all(f"/appInfos/{info_id}/appInfoLocalizations")
        mine = next((l for l in locs if lang_of(l["attributes"]["locale"]) == lang), None)
        try:
            if mine is None:
                first = locs[0]["attributes"] if locs else {}
                links = {k: first[k] for k in ("privacyPolicyUrl", "privacyChoicesUrl", "privacyPolicyText")
                         if first.get(k)}
                made = True
                asc.call("POST", "/appInfoLocalizations", {"data": {
                    "type": "appInfoLocalizations",
                    "attributes": {"locale": want["locale"], **attributes, **links},
                    "relationships": {"appInfo": {"data": {"type": "appInfos", "id": info_id}}}}})
            elif (mine["attributes"].get("name"), mine["attributes"].get("subtitle")) != (name, want["subtitle"]):
                asc.call("PATCH", f"/appInfoLocalizations/{mine['id']}", {"data": {
                    "type": "appInfoLocalizations", "id": mine["id"], "attributes": attributes}})
        except SystemExit as e:
            if mine is None and made:
                again = asc.all(f"/appInfos/{info_id}/appInfoLocalizations")
                if any(lang_of(l["attributes"]["locale"]) == lang for l in again):
                    continue
            print(f"store name {name!r} not taken for {want['locale']}: {str(e)[:400]}")
            return False
        print(f"store name for {want['locale']}: {name} | {want['subtitle']}")
        return True


def duo_slot(asc, loc_id):
    """Asks Apple for the slot names it accepts and picks the Duo's."""
    req_body = {"data": {"type": "appScreenshotSets", "attributes": {"screenshotDisplayType": "NOT_A_SLOT"},
                         "relationships": {"appStoreVersionLocalization": {"data": {"type": "appStoreVersionLocalizations", "id": loc_id}}}}}
    try:
        asc.call("POST", "/appScreenshotSets", req_body)
    except SystemExit as e:
        text = str(e)
        names = [w.strip("[]\",. ") for w in text.replace(",", " ").split() if w.strip("[]\",. ").startswith("APP_")]
        duo = [n for n in names if "DUO" in n or "FOLD" in n]
        print("slots Apple accepts:", ", ".join(sorted(set(names))) or text[:400])
        return duo[0] if duo else None
    return None


def upload_set(asc, loc_id, slot, files):
    sets = asc.all(f"/appStoreVersionLocalizations/{loc_id}/appScreenshotSets")
    target = next((s for s in sets if s["attributes"]["screenshotDisplayType"] == slot), None)
    if target is None:
        target = asc.call("POST", "/appScreenshotSets", {"data": {
            "type": "appScreenshotSets", "attributes": {"screenshotDisplayType": slot},
            "relationships": {"appStoreVersionLocalization": {"data": {"type": "appStoreVersionLocalizations", "id": loc_id}}}}})["data"]
    else:
        for shot in asc.all(f"/appScreenshotSets/{target['id']}/appScreenshots"):
            asc.call("DELETE", f"/appScreenshots/{shot['id']}")
    for path in files[:10]:
        data = open(path, "rb").read()
        made = asc.call("POST", "/appScreenshots", {"data": {
            "type": "appScreenshots", "attributes": {"fileName": os.path.basename(path), "fileSize": len(data)},
            "relationships": {"appScreenshotSet": {"data": {"type": "appScreenshotSets", "id": target["id"]}}}}})["data"]
        for op in made["attributes"]["uploadOperations"]:
            part = data[op["offset"]:op["offset"] + op["length"]]
            req = urllib.request.Request(op["url"], data=part, method=op["method"],
                                         headers={h["name"]: h["value"] for h in op["requestHeaders"]})
            urllib.request.urlopen(req, timeout=300).read()
        asc.call("PATCH", f"/appScreenshots/{made['id']}", {"data": {
            "type": "appScreenshots", "id": made["id"],
            "attributes": {"uploaded": True, "sourceFileChecksum": hashlib.md5(data).hexdigest()}}})
        print(f"  {slot} {os.path.basename(path)}")


def submit(asc, version_id):
    sub = asc.call("POST", "/reviewSubmissions", {"data": {
        "type": "reviewSubmissions", "attributes": {"platform": "IOS"},
        "relationships": {"app": {"data": {"type": "apps", "id": APP_ID}}}}})["data"]
    asc.call("POST", "/reviewSubmissionItems", {"data": {
        "type": "reviewSubmissionItems",
        "relationships": {"reviewSubmission": {"data": {"type": "reviewSubmissions", "id": sub["id"]}},
                          "appStoreVersion": {"data": {"type": "appStoreVersions", "id": version_id}}}}})
    asc.call("PATCH", f"/reviewSubmissions/{sub['id']}", {"data": {
        "type": "reviewSubmissions", "id": sub["id"], "attributes": {"submitted": True}}})
    print("sent to App Review")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--key", required=True)
    p.add_argument("--key-id", required=True)
    p.add_argument("--issuer", required=True)
    p.add_argument("--version", default="0.3.0")
    p.add_argument("--build")
    p.add_argument("--pictures")
    p.add_argument("--probe", action="store_true")
    p.add_argument("--submit", action="store_true")
    a = p.parse_args()
    asc = ASC(os.path.expanduser(a.key), a.key_id, a.issuer)

    if a.probe:
        for v in asc.all(f"/apps/{APP_ID}/appStoreVersions?filter[platform]=IOS&limit=10"):
            print("version", v["attributes"]["versionString"], v["attributes"]["appStoreState"])
        v = asc.all(f"/apps/{APP_ID}/appStoreVersions?filter[platform]=IOS&limit=1")[0]
        locs = localizations(asc, v["id"])
        for l in locs:
            sets = asc.all(f"/appStoreVersionLocalizations/{l['id']}/appScreenshotSets")
            print(l["attributes"]["locale"], [s["attributes"]["screenshotDisplayType"] for s in sets])
            print(l["attributes"]["locale"], "search words:", l["attributes"].get("keywords"))
        for info in asc.all(f"/apps/{APP_ID}/appInfos"):
            for l in asc.all(f"/appInfos/{info['id']}/appInfoLocalizations"):
                print("store name", info_state(info), l["attributes"]["locale"],
                      repr(l["attributes"].get("name")), repr(l["attributes"].get("subtitle")))
        duo_slot(asc, locs[0]["id"])
        return

    whats_new = WHATS_NEW.get(a.version)
    if whats_new is None:
        raise SystemExit(f"write the \"What's new\" text for {a.version} in WHATS_NEW first")

    version = find_version(asc, a.version)
    vid = version["id"]
    print("version", a.version, version["attributes"].get("appStoreState"))
    if a.build:
        attach_build(asc, vid, a.build)
    locs = write_texts(asc, vid, localizations(asc, vid), whats_new)
    write_names(asc)
    if a.pictures:
        root = os.path.expanduser(a.pictures)
        duo = duo_slot(asc, locs[0]["id"])
        slots = dict(SLOTS)
        if duo:
            slots["iPhone-Duo"] = duo
        else:
            print("no iPhone Duo slot offered; its pictures are skipped")
        for l in locs:
            lang = lang_of(l["attributes"]["locale"])
            for folder, slot in slots.items():
                d = os.path.join(root, folder, lang if os.path.isdir(os.path.join(root, folder, lang)) else "en")
                if not os.path.isdir(d):
                    continue
                files = sorted(os.path.join(d, f) for f in os.listdir(d) if f.endswith(".png"))
                print(f"{l['attributes']['locale']}: {len(files)} pictures for {slot}")
                upload_set(asc, l["id"], slot, files)
    if a.submit:
        submit(asc, vid)


if __name__ == "__main__":
    sys.exit(main())
