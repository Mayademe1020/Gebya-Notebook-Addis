# NEW_AMHARIC_STRINGS.md — strings authored during Release 1

Owner + one Merkato user review these before Release 2 (Phase 1 answer Q12).
Every string below was authored or repaired in R1. Repairs are composed from
tokens already present in the repo (checked against `src/context/dictionaries.js`
and existing user-facing strings) — nothing is machine-translated.

## 1. Corrupted-string repairs (user-facing damage, fixed immediately per Q12)

| File | Repaired to | Was (damage) |
|---|---|---|
| `src/components/settings/NotificationPreferences.jsx` | `ወደ ነባሪ ተመልሷል` (reset-done toast) | `ደ砾ንን ተመልሷል` — CJK U+783E |
| `src/components/settings/NotificationPreferences.jsx` | `ተሰጠ ብር` (Credit Given) | `নISED ብር` — Bengali U+09A8 |
| `src/components/settings/NotificationPreferences.jsx` | `እስከ` (Until label; dictionary token `እስከ`) | `_until` placeholder |
| `src/components/AdminShopDetail.jsx` | `አዲስ` (new) | `አկնա` — Armenian U+056F |
| `src/components/BankDataSharing.jsx` | `ዳሸን ባንክ` (Dashen Bank) | `ዳшен ባንክ` — Cyrillic U+0448 |
| `src/components/settings/BackupDataPanel.jsx` | `መደቃቀፋ ተሳክቷል` (backup done) | `መደቃቀፋ ተሳክኩᏅ` — U+13CF |
| `src/utils/useAutoBackup.js` | `በሂሳብ ቤት መደቃቀፋ ተሳክቷል` | `... ተሳክኩᏅ` — U+13CF |
| `src/utils/customerMetrics.js` | `በጣም ጥሩ` (Excellent grade) | `ተሻшли` — Cyrillic U+0448 |
| `src/components/settings/CatalogPanel.jsx` | `+ አስቀምጥ` (ASCII plus) | `＋ አስቀምጥ` — fullwidth U+FF0B |

## 2. Reminder frequency reconciliation (verified engine set)

The reminder engine (`api-server/src/routes/reminders.ts` +
`services/reminderScheduler.ts`) supports **daily / weekly / disabled only**.
There is no `monthly` — the UI no longer shows or offers it.

| File | String | Meaning |
|---|---|---|
| `src/components/settings/ReminderSettings.jsx` | `በየቀኑ` | Daily (repaired: was `በየኑ`, missing ቀ) |
| `src/components/settings/ReminderSettings.jsx` | `በየቀኑ ማስታወቂያ ይላካል` | Daily subtitle (repaired garbled suffix) |
| `src/components/settings/ReminderSettings.jsx` | `በየሳምንቱ ማስታወቂያ ይላካል` | Weekly subtitle (new) |
| `src/components/settings/ReminderSettings.jsx` | `ድግግሞሽ:` / `ድግግሞሽ` | Frequency label (dictionary `frequency`) |
| `src/components/settings/ReminderSettings.jsx` | `ከዘገዬ ቀን በ1-7 ቀን ውስጥ ይላካል` | Sends within 1–7 days of the due date (repaired garbled description) |
| `src/components/settings/ReminderSettings.jsx` | `ድግግሞሽ ተስተካክሏል` | Frequency updated toast |
| `src/components/settings/ReminderSettings.jsx` | `ማስተካከል አልተሳካም` | Update failed toast (copied from the existing toggle-error string) |

## 3. Dubie card copy (R1 scope: copy fix only)

| File | String | Meaning |
|---|---|---|
| `src/components/settings/DubieRulesPanel.jsx` | `ራስ-ሰር ማስታወቂያ በቅንብሮች → ውሂብ ይተዳደራል።` | Automatic reminders are managed in Settings → Data. **Now a real tab-switching button** (Gate A fold-in). |
| `src/components/settings/tabs/MoneyTab.jsx` | `የዘገዬ ጊዜ · ማስታወቂያ በውሂብ ውስጥ` | Overdue threshold · reminders in Data tab (card subtitle) |

## 4. Gate A additions (Release 1.5)

| File | String | Meaning |
|---|---|---|
| `src/components/settings/ReminderSettings.jsx` | `ራስ-ሰር ማስታወቂያ ተዘግቷል። ደንበኛውን ይምረጡ → "አስታውስ" ይጫኑ።` | Shown when reminders are off: explains the consequence and points at the manual remind flow (tokens: `ራስ-ሰር ማስታወቂያ` ✅, `ተዘግቷል` ✅, `ደንበኛውን ይምረጡ → "አስታውስ" ይጫኑ` ✅ DataTab FAQ). |

English: "Automatic reminders are off. You can still remind a customer
from their page."

English counterparts for review: "Automatic reminders are managed in
Settings → Data." and "Overdue threshold · reminders in Data tab".

## 5. H2 — honest OTP delivery (sign-in)

Before this, the sign-in screens said "Code sent! Check Telegram" whenever
`/auth/otp` answered, even when SMS was off and the phone had no linked
Telegram — so a first-time phone was told a code was sent and never got one.
The server now returns `delivery: "telegram" | "sms" | "none"` and the screens
show the truth. All three sign-in surfaces use it: `AuthGate.jsx`,
`JoinPage.jsx`, `AuthRequiredPrompt.jsx`.

| File | String | Meaning |
|---|---|---|
| `src/utils/otpDelivery.js` | `Code sent by SMS` | Confirmation after SMS delivery. **Amharic pending** — English anchor shown in `am` for now. |
| `src/utils/otpDelivery.js` | `We could not send a code. Ask the shop owner to link Telegram or turn on SMS, or use Gebya without cloud.` | Shown when no channel delivered. **Amharic pending** — English anchor shown in `am` for now. |

The Telegram confirmation reuses the already-approved line byte-for-byte
(`ኮድ ተላክ! ቴሌግራም ያረጋግጡ`), so nothing new was authored for it.

## 6. M5 — delivery-channel readiness in Settings (cleanup wave)

SMS, push and Telegram are optional pilot integrations that all default OFF.
Settings now shows which delivery channel is actually configured, so an owner
does not tap "send reminder" into nothing. Strings live in
`src/labels/settings-integrations.js`; the `am` value is the English anchor
until the reviewer approves a translation.

| Key | English | Meaning |
|---|---|---|
| `settings-integrations.title` | Delivery channels | Section heading in Reminder settings |
| `settings-integrations.sms` | SMS (Ethio Telecom) | The SMS channel label |
| `settings-integrations.telegram` | Telegram | The Telegram channel label |
| `settings-integrations.configured` | Configured | Channel is ready to deliver |
| `settings-integrations.not-configured` | Not configured | Channel is off / has no credentials |
| `settings-integrations.linked` | Linked | Telegram bot is linked |
| `settings-integrations.not-linked` | Not linked | Telegram bot is not linked |
| `settings-integrations.none-configured` | No channel is configured, so reminders cannot be delivered yet. | Shown when both channels are off |

**Amharic pending** for all eight — English anchor shown in `am` for now.

## 7. L1 — sign-in prompt Amharic repairs (cleanup wave)

`AuthRequiredPrompt` is the screen a phone shows when sync or sign-in fails —
the worst moment to hand an Amharic-only user gibberish. Eight strings were
non-words (`መዲዛ`, `መዲወ`, `ይምት`, `ሙያዊ`, `ይህልዑት`); per the owner rule, Amharic is
not guessed, so each carries the English anchor until the Merkato reviewer
derives it from this table. One label is composed from the approved token only.

| Object key | Was (damage) | Now | Note |
|---|---|---|---|
| `codeInvalid` | `ትክክለኛ ኮድ። እባክዎ ይህልዑት ኮድ ያስገቡ` | `Invalid code. Please try again.` | wrong meaning + non-word |
| `tooManyAttempts` | `በቀየሩ ከፍተኛ ሙያዊ ሙያዊ ሙያዊ` | `Too many attempts. Please request a new code.` | pure gibberish |
| `passwordLabel` | `የሚስጥር ቃል መዲወ` | `የሚስጥር ቃል` | approved word for “password”, junk suffix dropped |
| `passwordLogin` | `ከይምት ቃል መዲዛ ይግቡ` | `Sign in with password` | `ይምት` is an insult |
| `passwordInvalid` | `ትክክለኛ ወይም ችግኛ ይምት ቃል መዲዛ` | `Invalid or too short password` | non-words |
| `passwordTooShort` | `የሚስጥር ቃል መዲዛ ቢሆን 6 በላይ ከአይነት ነው` | `Password must be at least 6 characters` | broken grammar |
| `wrongPassword` | `ትክክለኛ ይምት ቃል መዲዛ` | `Wrong password` | non-words |
| `passwordSetup` | `የሚስጥር ቃል መዲዛ ያስገብ` | `Set a password` | non-word |
| `skipPasswordSetup` | `አልጨማምትም — ከOTP ጋር ይጠቀሙ` | `Not now — use OTP instead` | broken grammar |

Also removed: the never-set `deliveryMethod` state and its dead `sendingViaSMS`
/ `sendingViaTelegram` labels — the H2 `otpDeliveryOutcome` is the live path.
`tests/auth-copy-guard.test.mjs` fails if any of the five junk tokens returns.

**Amharic pending** for the eight English anchors above.

## 8. L3 — CSV export failure copy (cleanup wave)

A failed export used to be silent. The panel now says so; this is the one new
string (English anchor until the reviewer approves Amharic).

| Key | English | Note |
|---|---|---|
| `settings-backup.export-failed` | Could not export. No file was saved. | Toast shown when the export throws |

**Amharic pending** — English anchor shown in `am` for now.

## Notes for reviewers

- `ተስተካክሏል` ("has been corrected/updated") is the repo's existing toast verb
  (`dictionaries.js: toastCustomerUpdated`); `ድግግሞሽ` is the dictionary's
  `frequency`. The combination in the frequency toast is new — please confirm
  it reads naturally in Merkato Amharic.
- `payment_confirmed` was removed as a separate settings row: the server maps
  both `payment` and `payment_confirmed` to the same preference column
  (`paymentPrefs`), so owners saw two rows that always changed together.

## Label-review MUST FIX — live UI corrections (owner-ordered)

Two objective errors found by the label review were live in shipped UI and
fixed byte-exactly in source (same class as the mojibake finds; process rule
now requires a reviewer pass before ANY label wires):

- `የይምት` → `የሚስጥር` ("password"): የይምት is an insult. 18 occurrences —
  `PasswordSettings.jsx` ×14, `AuthRequiredPrompt.jsx` ×4 (the login prompt —
  every Amharic user sees this).
- `ጌብያ` → `ገበያ` (brand misspelling): 3 occurrences — `OnboardingScreen.jsx`,
  `PwaInstallPanel.jsx`, `DataTab.jsx` ("About Gebya"). Brand rule: shell brand
  stays "Gebya" (Latin); `ገበያ` allowed inside Amharic copy.

### ⚠ OPEN — gibberish needing Merkato reviewer pass (NOT auto-fixable)

The password panel's Amharic strings contain non-words the fix could not
address because intent is unrecoverable without a reviewer:

- `መዲዛ` — appears throughout PasswordSettings.jsx / AuthRequiredPrompt.jsx
  (e.g. `የሚስጥር ቃል መዲዛ` for "PASSWORD LOGIN"). Not an Amharic word.
- `አስudya` — Latin characters inside an Amharic string
  (`Remove Password` aria-label + button, PasswordSettings.jsx:91,93).

Owner instruction: do NOT guess readings. Every occurrence has been
catalogued with its EN key/sibling in `R2-LABELS-DRAFT.md` →
"Gibberish inventory" (11 sentence groups in PasswordSettings.jsx, 4 in
AuthRequiredPrompt.jsx, incl. dict keys `passwordLabel`, `passwordTooShort`,
`passwordSetup`). The Merkato reviewer re-derives each AM sentence from its EN
anchor; no string enters wiring without that anchor + reviewer pass.