# HQ360 for Android: the HQ website as an app, plus a native reader of bank-app notifications

Status: first draft on branch `feat/android`. Nothing is built, pushed or merged. The Kotlin code has never been compiled and
the unit tests have never run (only the plain-file checks in `check/` have). **Every notification text in this folder is
invented.** No bank's real format has been seen.

## 1. Shape (decided by Azizbek on 25 Dec: no separate app)
- ONE Android app, named **HQ360**, in this repository (`android/`). No second product, no second repository, no other name.
- It has two parts that share one icon:
  1. **The shell**: opens the existing HQ website (`https://aziz-turgunoff.github.io/hq/`) full screen as a **Trusted Web
     Activity (TWA)**. Chrome loads and shows the site, so the site, its sign-in and its data stay exactly as they are.
  2. **The reader** (native): `ReaderActivity` (consent page, which banks, access, battery steps per phone maker, what was
     caught, what was dropped, delete everything) and `CatchService` (a `NotificationListenerService`).
- **The way in needs no website.** One launcher icon (`StartActivity`): the very FIRST start opens the reader (with an "Open HQ" button
  on it), every later start opens the HQ website, and on every start it publishes the long-press shortcut **Payments** ("Read payments
  from bank apps") to the reader. The shortcut is built from the app's own class in code, so it fits any applicationId. There is no
  second icon. The row in Money (section 2) is a convenience for a LATER web release, not the way in.
- The website cannot read the reader's data and the reader cannot read the website's. The only bridge today is one link
  (below) that opens the reader screen and carries nothing.
- Any Android phone with Android 8 or newer (`minSdk 26`). All common makers get their own plain-text battery steps.
- **First build sends nothing**: no `INTERNET` permission (Chrome does the loading), no SMS, no accessibility. A CI step reads the
  MERGED manifest inside the APK and fails the build on any permission except AndroidX's own signature permission.

## 2. How the pieces meet
- **Start page** the icon opens: `https://aziz-turgunoff.github.io/hq/?app=android&pkg=<applicationId>` (built in
  `app/build.gradle.kts` from `gradle.properties`).
- **The row** (needs a new web release: the live site does not have it, and the live site is NOT part of the first go; the first test
  does not need it): `web/src/lib/androidApp.ts` reads `app=android&pkg=...` once, validates the id (reverse-domain form only), keeps it
  in `sessionStorage`. `FinanceView` ("Money > My money") then shows one row, **Read payments from bank apps**, only when that id
  exists. A browser tab or the old web icon never shows it.
- **The link**: the row opens `intent://reader#Intent;scheme=hq360;package=<id>;end`. `ReaderActivity` has a VIEW/BROWSABLE filter for
  `hq360://reader`. It takes no parameters.
- **Later, for the version that sends**: pairing by a one-time code made in HQ and typed in the reader. Not built.
- **Unverified (needs a phone)**: that the first start opens the reader and the long-press shortcut shows; that Chrome opens an `intent:` link from a TWA page; that sign-in is shared between the
  installed web icon, Chrome and the app; that the Telegram Login widget works inside a TWA. No WebView fallback exists on
  purpose: if the Telegram login does not work in the TWA, the plan changes before anything else is built.

## 3. The reader
- Package name is checked FIRST. Title and text are opened only if the package belongs to a bank that is switched ON and the
  consent page was accepted. All banks are OFF by default (`enabled_banks` empty).
- Banks are data: `assets/banks/<id>.json` (package ids confirmed on their own Google Play pages on 25 Dec 2026; format status
  "unknown": no parser yet) and `assets/rules/common.json`. `<queries>` lists one package per bank (no `QUERY_ALL_PACKAGES`).
- **Filter order**: not allowed (bank off/unknown) > empty > **hard sensitive rules** (a code, even next to an amount) > if the text
  has no amount in a currency: soft rules (login alerts) and advert rules. Rule ids (never text) show in the Dropped list.
  **Soft rule `number-without-currency`**: a text with no amount in a currency but with a separate number of 4-10 digits is no payment,
  so it drops with that id (also visible if a bank ever writes amounts without a currency). Dates, times and card tails (`*1234`) are not
  separate numbers.
- **Code rules (25 Dec)**: a phrase that means "a code for you" drops on its own, with no number needed (ru, Uzbek Latin, Uzbek
  Cyrillic, English); a bare code word drops with 4-10 digits that may be split by spaces or hyphens; "QR-code" alone is not a code
  word; terminal / merchant / receipt / order numbers are not codes. **When a payment and a code rule conflict, dropping the
  code wins.** Android regexes run on ICU while the JVM unit tests use `java.util.regex`; they can differ, so the same case files
  should run once on an emulator before trusting the rules.
- **Never-send gate** (`NotificationFilter.neverSend`): for the later version that sends, any text that matches a hard code rule must
  never be sent, whatever a parser says. It is independent of `judge()` and has its own test over every case file.
- Mask for shared examples: every Unicode digit becomes `#`; sharing goes through a preview dialog.
- **Stored on the phone only**: caught list (max 50), dropped list (max 100, no text), heartbeat times. `allowBackup=false` plus
  explicit rules for cloud backup and device transfer. "Delete everything" clears the app's preferences and returns to the consent page.
- Settings buttons just start the system screen and, if the phone has none or refuses (`ActivityNotFoundException`, `SecurityException`),
  show the manual path in words. They do not ask the package manager first (that can answer "none" on Android 11+ although the screen exists).
- Texts: English, Russian, Uzbek (Latin). The ru and uz texts were written by an AI and need a native reader.

## 4. Android traps handled in the text (no maker deep links, only steps in words)
Restricted settings for sideloaded apps (Android 13+); battery savers per maker (Samsung, Xiaomi, Huawei, Oppo, Tecno, plain
Android); notification access can be switched off by the system, so the app asks the system to rebind and shows the last-seen time.

## 5. Build and release
- GitHub Actions workflow `.github/workflows/android.yml`: runs only for pushes to `feat/android` that touch `android/` (or the
  workflow), plus a manual start that does nothing outside that branch. Read-only token, no secrets, actions pinned to full
  hashes, Gradle 9.9.4, AGP 9.5.3 (built-in Kotlin), JDK 17, compile/target SDK 36. It makes a **debug** APK.
- **Every build has a different throwaway debug key**, so a new build cannot update the one installed: he must UNINSTALL the old one and
  set it up again (consent, banks, access) each time. Fine for the first test. No key is created now; a stable upload key (kept outside
  this repository) comes with a release build.
- **`pages.yml` (the website deploy) runs on pushes to `main` and on a manual start.** A push to `feat/android` does not deploy. A
  manual start of `pages.yml` from `feat/android` WOULD deploy this branch's web code; the only difference today is the hidden row,
  but a one-line `if: github.ref == 'refs/heads/main'` on its deploy job would close that. Not changed here.
- The signing key is never in the repository. A store release needs an upload key kept outside it.

## 6. Decide before the store
- **applicationId** (`gradle.properties` key `hq360ApplicationId`, the only place it is written, now the placeholder
  `com.example.hq360.testonly`). It can never change after a store release and must be a reverse domain the seller owns.
- **Web address**: Chrome checks the app-to-site link only at `https://<origin>/.well-known/assetlinks.json` at the ROOT of the
  origin. `aziz-turgunoff.github.io` has no root site (404, no such repository), so **until that file exists an address bar shows
  on top**: fine for a first test. Later: a small root repository `aziz-turgunoff.github.io` holding that file, or his own domain
  (then `hq360WebOrigin`, `hq360StartPath` and the applicationId change together).
- The digest in `assetlinks.json` is that of the signing certificate; a debug build and a release build need different entries.

## 7. Licence check (library)
`com.google.androidbrowserhelper:androidbrowserhelper:2.8.0` (latest on Google Maven on 25 Dec 2026): Apache-2.0 in the repository
(GitHub API and the LICENSE file) and in the Maven POM `<licenses>`: they agree. Its own manifest declares no permission (it adds
`<queries>` for https browsers and two activities). Its dependencies (androidx core/appcompat/browser/annotation, guava,
kotlin-bom, coroutines-bom) are not individually checked for licence: all expected to be Apache-2.0, **not verified**. The merged
manifest is proven only by the CI permission gate, which has not run.

## 8. One icon (migration, for after the app works)
He has the web app installed as an icon today (a PWA). When the HQ360 app works and he is signed in, he removes the old icon
(long-press, remove/uninstall). Nothing is lost: money, tasks and people live in the HQ database; only device-local settings in
Chrome's storage for the site (for example the "hide money" eye) may need setting again. Order: install the app, open it, check
sign-in and Money, only then remove the old icon.

## 9. Google Play and platform facts (read from official pages on 25 Dec 2026)
| fact | confidence |
|---|---|
| Apps handling personal and sensitive data (the policy lists "financial and payment information") need an in-app prominent disclosure, an affirmative consent, a privacy policy and a way to delete data. | read |
| **Notification access:** I found no Play rule that names `NotificationListenerService` in the User Data policy, permissions and APIs, spyware, QUERY_ALL_PACKAGES and declarations pages. | **UNCONFIRMED**: read the full Developer Program Policy and the Data safety form before any store release. |
| Uzbekistan: developer and merchant registration supported (USD payout). | read; recheck |
| Personal accounts created after 13 Nov 2023 need a closed test with at least 12 testers for 14 days. | read; organisation accounts not checked |
| Developer verification: from 30 Sep 2026 in Brazil, Indonesia, Singapore, Thailand; global in 2027; a path for apps outside Play exists. | read; effect in Uzbekistan unclear |
| Competitor: Cardmon (`uz.cardmon.app`) reads SMS of Uzcard cards. | note only |

## 10. If it is sold later: needs a lawyer or him
Privacy policy and terms (en/ru/uz); Uzbek personal-data law; use of bank names (no logos, "not affiliated"); who the seller is
and the Play account type; liability for a wrong parse; trademark check of the name; signing-key custody; native review of the ru
and uz texts; real notification examples from each bank.

## 11. What he does on his phone (first test, after he says go)
1. If an older HQ360 test build is installed: uninstall it first (the debug key changes with every build; see section 5).
2. Install the debug APK (allow installing from that source once). Open HQ360: **the reader opens by itself** (consent page).
3. Read the page, tap Agree. Switch ON the one bank he uses. Tap the access button, allow notification access (on Android 13+ first
   allow restricted settings: App info, three-dot menu). Follow the steps for the phone maker. If a button finds no system screen, a
   message names the path to take by hand.
4. Tap **Open HQ**: the HQ website opens full screen. Check he is signed in (an address bar on top is expected until assetlinks exists).
5. Later: long-press the HQ360 icon, tap **Payments**: the reader opens. Make a normal payment and look at Caught and Dropped.
Nothing here needs the new web row; it comes with a later web release.

## 12. Not checked
Kotlin compile; JUnit; AGP 9.5.3 with built-in Kotlin; the merged manifest; first-start flow and the long-press shortcut; TWA launch and the `intent:` link; sign-in sharing;
Telegram login in a TWA; ICU-versus-JVM regex differences; layout on small phones and large fonts; ru/uz wording; every bank's
real notification format.
