# Implementation research — Web / Google APIs (Tasks, Calendar, Sheets)

## Summary

The Google-API side of this hackathon splits cleanly into two auth regimes, and doing it this way bypasses the "OAuth time-sink" that PRD §8 flags:

1. **User-scoped APIs (Tasks + Calendar) → user OAuth via `@react-native-google-signin/google-signin` on-device.** These are per-user resources and cannot be served by a service account without Workspace domain-wide delegation (which nobody has time to configure for a hackathon). The RN Google Sign-In library gives you an access token in one call; you then hit the REST endpoints with plain `fetch` and an `Authorization: Bearer` header. Tokens live in `expo-secure-store` (iOS Keychain).
2. **Sheets (the one cloud tool that touches Google) → service account that owns / is shared into the demo Sheet.** No user consent screen, no refresh-token dance, no device storage. The Python server loads a JSON key file from env, builds a `google-api-python-client` client, calls `spreadsheets.values.append`. This is dramatically simpler than user OAuth and is the single biggest OAuth hour-saver in the project.

Net effect for the demo:
- **One OAuth client** (iOS, type = "iOS" + a "Web" client for `webClientId`) in test-mode publishing status with both demo users added as test users. ~15 minutes.
- **One service-account JSON key** for the Python server, with a Sheet shared to the service account's email as Editor. ~5 minutes.
- Verification is **not required** because the app stays in Testing publishing status, which is explicitly exempt from the sensitive-scope verification process. ([Google verification exemptions](https://support.google.com/cloud/answer/13464323?hl=en))

Testing-mode publishing allows up to 100 test users, and test-mode refresh tokens expire 7 days after issuance — fine for a weekend demo, but a gotcha for any week-plus demo window. ([App audience docs](https://support.google.com/cloud/answer/15549945?hl=en))

---

## Per-requirement analysis

### R-09: On-device tools (Tasks, Calendar)

**Approach:**

1. **OAuth client setup (one-time, ~15 min):**
   - In Google Cloud Console create a project. Under **APIs & Services → OAuth consent screen** choose User type = **External**, set App name, user support email, developer contact.
   - Add the two demo users (e.g., the two teammate Gmail accounts) as **Test users**. Keep publishing status = **Testing**. Apps in Testing status skip the sensitive-scope verification review entirely. ([Consent screen configuration](https://developers.google.com/workspace/guides/configure-oauth-consent), [Unverified apps](https://support.google.com/cloud/answer/7454865?hl=en))
   - Enable the **Google Tasks API** and **Google Calendar API** in the project.
   - Create two OAuth 2.0 Client IDs: one of type **Web application** (its client ID is the `webClientId` the RN library needs) and one of type **iOS** (bundle ID = the app's). The RN library docs require `webClientId` regardless of platform because that's what gets embedded in the ID token. ([RN Google Sign-In API](https://react-native-google-signin.github.io/docs/api))
   - Scopes to request at sign-in:
     - `https://www.googleapis.com/auth/tasks` (full Tasks access; Tasks has no per-task lighter scope) ([Tasks insert ref](https://developers.google.com/tasks/reference/rest/v1/tasks/insert))
     - `https://www.googleapis.com/auth/calendar.events` (narrowest scope that can create events; preferred over the broader `.../calendar`) ([Calendar scopes](https://developers.google.com/identity/protocols/oauth2/scopes))

2. **Library choice:** `@react-native-google-signin/google-signin`. Expo's own docs point you at this library rather than `expo-auth-session` for Google specifically, because it handles native ID token / access token retrieval cleanly and is the only one the Google sign-in docs endorse as a first-party path. ([Expo auth guide](https://docs.expo.dev/guides/authentication/))

3. **Sign-in + token retrieval on device:**

   ```ts
   import { GoogleSignin } from '@react-native-google-signin/google-signin';

   GoogleSignin.configure({
     webClientId: '<WEB_CLIENT_ID>.apps.googleusercontent.com',
     iosClientId: '<IOS_CLIENT_ID>.apps.googleusercontent.com',
     scopes: [
       'https://www.googleapis.com/auth/tasks',
       'https://www.googleapis.com/auth/calendar.events',
     ],
     offlineAccess: true, // returns serverAuthCode for refresh-token exchange
   });

   await GoogleSignin.hasPlayServices();
   await GoogleSignin.signIn();
   const { accessToken } = await GoogleSignin.getTokens();
   ```

   `getTokens()` returns `{ accessToken, idToken }`; the access token is what you put in `Authorization: Bearer`. ([getTokens API](https://react-native-google-signin.github.io/docs/api))

4. **`add_to_google_tasks(title, notes?)` implementation (plain fetch):**

   ```ts
   await fetch('https://tasks.googleapis.com/tasks/v1/lists/@default/tasks', {
     method: 'POST',
     headers: {
       Authorization: `Bearer ${accessToken}`,
       'Content-Type': 'application/json',
     },
     body: JSON.stringify({ title, notes }),
   });
   ```

   `@default` is the alias for the user's default task list — no need to list tasklists first. ([Tasks insert ref](https://developers.google.com/tasks/reference/rest/v1/tasks/insert))

5. **`create_google_calendar_event(title, start, end, attendees?)`:**

   ```ts
   await fetch(
     'https://www.googleapis.com/calendar/v3/calendars/primary/events',
     {
       method: 'POST',
       headers: {
         Authorization: `Bearer ${accessToken}`,
         'Content-Type': 'application/json',
       },
       body: JSON.stringify({
         summary: title,
         start: { dateTime: start, timeZone: 'America/Los_Angeles' },
         end:   { dateTime: end,   timeZone: 'America/Los_Angeles' },
         attendees: (attendees ?? []).map((email) => ({ email })),
       }),
     },
   );
   ```

   `calendarId=primary` is the alias for the signed-in user's main calendar. `start`/`end` must be RFC3339 with a timezone offset. Attendees get notifications only if you pass `?sendUpdates=all`; omit for silent demo writes. ([Events.insert ref](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert))

6. **Token storage:** persist `accessToken` + `serverAuthCode` (or a refresh token exchanged from it on the server) in `expo-secure-store`. On iOS this is Keychain Services (`kSecClassGenericPassword`); on Android, SharedPreferences encrypted with the Keystore. Values above ~2 KB can be rejected — stay well under. ([SecureStore docs](https://docs.expo.dev/versions/latest/sdk/securestore/))

   ```ts
   import * as SecureStore from 'expo-secure-store';
   await SecureStore.setItemAsync('google_access_token', accessToken);
   const token = await SecureStore.getItemAsync('google_access_token');
   ```

   For the demo you can also lean on `GoogleSignin.getTokens()` every call — it'll hand back a fresh access token from the cached refresh token on iOS without a round-trip UI — which sidesteps the need to handle token expiry yourself for a 1-hour demo run.

**External references:**
- [Configure the OAuth consent screen](https://developers.google.com/workspace/guides/configure-oauth-consent)
- [Manage App Audience (test users, 100 limit)](https://support.google.com/cloud/answer/15549945?hl=en)
- [Unverified apps / when verification is needed](https://support.google.com/cloud/answer/13464323?hl=en)
- [OAuth 2.0 Scopes for Google APIs](https://developers.google.com/identity/protocols/oauth2/scopes)
- [RN Google Sign-In docs (configure, getTokens)](https://react-native-google-signin.github.io/docs/api)
- [Original module sign-in flow + scopes](https://react-native-google-signin.github.io/docs/original)
- [Expo authentication guide](https://docs.expo.dev/guides/authentication/)
- [Expo Google authentication guide](https://docs.expo.dev/guides/google-authentication/)
- [expo-secure-store docs](https://docs.expo.dev/versions/latest/sdk/securestore/)
- [Tasks API — tasks.insert](https://developers.google.com/tasks/reference/rest/v1/tasks/insert)
- [Calendar API — events.insert](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert)

**Gotchas:**
- **Refresh-token 7-day expiry in Testing mode.** If the demo slips past a week, you'll need to re-consent. Either publish the app to "In production" (which triggers verification — do NOT do this for the hackathon) or just re-run the sign-in flow on demo day morning. ([App audience docs](https://support.google.com/cloud/answer/15549945?hl=en))
- **Tasks API has no narrow "add task only" scope** — `https://www.googleapis.com/auth/tasks` is full read/write. That's fine; just know it's sensitive and will appear on the consent screen. ([Scopes](https://developers.google.com/identity/protocols/oauth2/scopes))
- **Calendar `sendUpdates` default is `none` for insert**; demo attendees won't get emails unless you add `?sendUpdates=all`. For a silent demo that's a feature, not a bug. ([Events.insert](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert))
- **`webClientId` is mandatory on iOS too.** Without a Web-type OAuth client ID in the config, the library can't build the ID token. This trips every new user of the library. ([RN API ref](https://react-native-google-signin.github.io/docs/api))
- **`offlineAccess: true` is what yields `serverAuthCode`**, which is how you'd get a long-lived refresh token — but only if you exchange it server-side. For a pure on-device demo you can skip this and just re-call `getTokens()` when the access token expires (the library caches the refresh token natively).
- **SecureStore iOS quirk:** values persist across app uninstalls for the same bundle ID. Not a correctness issue, but worth knowing if you test reinstall flows. ([SecureStore](https://docs.expo.dev/versions/latest/sdk/securestore/))

**Open questions:**
- Does the `voice-agents-hack` sample app already embed `@react-native-google-signin/google-signin`? If not, it requires native linking / pod install — a ~10 min friction item on iOS. (Not checked per task constraints.)
- Should the refresh/access-token exchange live on the Python server (for audit + multi-device) or stay purely on-device? For the demo, pure on-device is fine.

---

### R-10 (partial): log_purchase_to_sheet

**Approach — service account with shared demo Sheet (recommended):**

1. **One-time setup (~5 min):**
   - Google Cloud Console → **IAM & Admin → Service Accounts → Create service account**. Name it e.g. `cactus-demo-sheets-writer`. No roles needed at the project level.
   - On the service account, **Keys → Add key → JSON**. Download `service-account.json`. Store it out-of-tree; load via `GOOGLE_APPLICATION_CREDENTIALS` env var or an explicit path.
   - Enable the **Google Sheets API** in the same project.
   - Create the demo Google Sheet normally (under any user account). **Share** it with the service account's email (shown as `…@…iam.gserviceaccount.com`) as **Editor**. Without this step, the service account literally has no access — service accounts are separate principals, not users. ([Sheets API + service accounts](https://deployapps.dev/blog/google-sheets-as-apis/))

2. **Scope:** `https://www.googleapis.com/auth/spreadsheets`. This scope is marked "sensitive" in the scope catalog, but **service-account usage does not pass through the user consent screen**, so the sensitive-scope verification process does not apply. Service accounts are an explicit exemption from OAuth user-consent verification. ([Sheets API scopes](https://developers.google.com/workspace/sheets/api/scopes), [Verification exemptions](https://support.google.com/cloud/answer/13464323?hl=en))

3. **Python tool implementation:**

   ```python
   # requirements: google-api-python-client, google-auth
   from google.oauth2 import service_account
   from googleapiclient.discovery import build

   SCOPES = ['https://www.googleapis.com/auth/spreadsheets']
   SHEET_ID = '<DEMO_SPREADSHEET_ID>'

   creds = service_account.Credentials.from_service_account_file(
       '/path/to/service-account.json', scopes=SCOPES,
   )
   sheets = build('sheets', 'v4', credentials=creds).spreadsheets()

   def log_purchase_to_sheet(item: str, qty: float, unit_price: float):
       body = {'values': [[item, qty, unit_price, qty * unit_price]]}
       return sheets.values().append(
           spreadsheetId=SHEET_ID,
           range='Sheet1!A:D',
           valueInputOption='USER_ENTERED',
           insertDataOption='INSERT_ROWS',
           body=body,
       ).execute()
   ```

   The `values.append` method finds the next empty row in the given range and writes there. Use `valueInputOption='USER_ENTERED'` if you want Sheets to parse numbers/dates like a human-entered cell; `RAW` if you want the string stored verbatim. ([spreadsheets.values.append reference](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/append), [Python client dyn docs](https://googleapis.github.io/google-api-python-client/docs/dyn/sheets_v4.spreadsheets.values.html))

**Why service account over user OAuth for Sheets:**
- **No consent screen flow.** Everything runs headless on the Python server.
- **No refresh-token management.** The service-account JSON key is effectively eternal.
- **No per-user token storage schema** on the server. The server has one identity, writes to one Sheet owned/shared.
- **Works identically from any demo environment** (laptop, colleague's laptop, CI) as long as the JSON key is present.
- The only real cost is you must remember to share the Sheet with the service-account email. That's a 10-second step.

User OAuth for Sheets would make sense only if each user had their own private Sheet — which isn't the demo (a single purchases log is what the PRD implies).

**External references:**
- [Choose Google Sheets API scopes](https://developers.google.com/workspace/sheets/api/scopes)
- [spreadsheets.values.append REST reference](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/append)
- [google-api-python-client Sheets values() dyn docs](https://googleapis.github.io/google-api-python-client/docs/dyn/sheets_v4.spreadsheets.values.html)
- [Sheets + service account walk-through](https://deployapps.dev/blog/google-sheets-as-apis/)
- [gspread service-account auth (alternative library)](https://docs.gspread.org/en/latest/oauth2.html)
- [Verification exemptions incl. service accounts](https://support.google.com/cloud/answer/13464323?hl=en)
- [google-auth-oauthlib flow module reference](https://googleapis.dev/python/google-auth-oauthlib/latest/reference/google_auth_oauthlib.flow.html)

**Gotchas:**
- **Forgetting to share the Sheet with the service account** produces a confusing 403 ("The caller does not have permission"). Always the first thing to check.
- **Drive API is not needed** for this tool — `spreadsheets` scope alone is enough to append to an existing Sheet. You'd only need `drive.file` or `drive` to *create* Sheets programmatically. ([Sheets scopes](https://developers.google.com/workspace/sheets/api/scopes))
- **`gspread` vs raw `google-api-python-client`:** `gspread` is easier for quick hacks (`worksheet.append_row([...])`), but since the project already implies pulling in `google-auth` anyway, staying on the official client avoids a second dependency surface. Either works.
- **Service account cannot invite attendees / be a Calendar owner** without Workspace domain-wide delegation. This is the reason Calendar and Tasks live on the device, not the server.
- **Don't commit `service-account.json`.** Mount via env / a secret path. The file has no password protection.

**Open questions:**
- Which existing path on the Python server loads secrets? (Not inspected per task constraints — the tech lead can choose.)
- Should the Sheet be pre-populated with headers (`item, qty, unit_price, total`)? Recommended — makes demo view pretty, and `append` with `Sheet1!A:D` still finds the bottom correctly.

---

## Notes for tech lead

**The fastest path to a working demo given OAuth time cost:**

The PRD calls OAuth the most boring time-sink. The single biggest lever is **splitting auth regimes by API**:

1. **Do Sheets via service account, not user OAuth.** Saves the entire user-consent / refresh-token / device-storage pipeline for the one cloud tool. Total setup: create service account → download JSON → share the demo Sheet with the service-account email → done. ~5 min. This is strictly the fastest path.

2. **Do Tasks + Calendar via `@react-native-google-signin/google-signin` in the iOS app.** One Google Cloud project, one consent screen in Testing mode, two demo Gmails added as test users. The library's `getTokens()` gives you a bearer access token; both APIs accept plain `fetch` with that header — no Google client libraries needed on device. ~15 min.

3. **Do not attempt OAuth user-flow from the Python server.** That requires running a browser redirect on the server and storing per-user refresh tokens in a DB — 2 hours minimum and brittle. There is no reason to take this path for this demo.

4. **Keep publishing status = Testing.** Verification is explicitly exempt for Testing-mode apps, which is the only reason we can use sensitive scopes (`tasks`, `calendar.events`, `spreadsheets`) without a review. Downside: refresh tokens expire after 7 days and there's a 100-test-user cap — both fine for this hackathon. ([App audience docs](https://support.google.com/cloud/answer/15549945?hl=en))

5. **Plan for the 7-day refresh-token expiry.** If the demo day is >7 days after you first sign in, plan a "re-consent on demo morning" step. Budget 2 minutes for it and don't surprise yourself.

6. **Hardcode the Sheet ID and the "@default" tasklist / "primary" calendar aliases** in config. Don't build UI around "which Sheet?" — the PRD's "pre-create one OAuth client and hardcode tokens for demo accounts" directive applies equally to resource IDs.

Total OAuth-side wall-clock cost if followed: **~25 min of Cloud Console clicking, 0 hours of auth code** (library methods only). The rest of R-09 and R-10 is just copy-pasting the snippets above into the dispatcher.

**Concrete ordering:**

1. Create Google Cloud project; enable Tasks, Calendar, Sheets APIs.
2. Create service account + JSON key; create demo Sheet; share Sheet with service-account email as Editor; capture the Sheet ID.
3. Configure OAuth consent screen (External, Testing); add both demo Gmails as test users.
4. Create Web OAuth Client ID (for `webClientId`) and iOS OAuth Client ID (bundle-matched).
5. Drop snippets from §R-09 and §R-10 above into the appropriate dispatchers.
6. Smoke-test: sign in once on iOS, insert a test task + a test event; run the Python server once, append a test row.

Sources used throughout are linked inline per section above.
