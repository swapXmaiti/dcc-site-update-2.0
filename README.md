# Debashis Chemistry Classes

This upgrade builds on the supplied Netlify website, examination interface and serverless API. The public site covers Class 11, Class 12, JEE Main, JEE Advanced and NEET UG chemistry. The class, exam and parent portals share the same Netlify site.

## Project structure

```text
public/
  index.html               Homepage, admission forms and portal entry points
  assets/                  Site, portal and examination styles and scripts
content/courses.json       Default content for the five course pages
netlify/
  functions/api.mjs        API, OAuth callback and protected recording playback
  functions/recording-sync.mjs
  lib/                     Identity, storage, classroom, examination and integration logic
scripts/
  build.mjs                Compiles assets and publishes the static site to dist/
  admin-hash.mjs           Generates an administrator password hash
  data.mjs                 Checks, backs up and migrates the existing Blobs store
tests/                     API integration tests and test-only fixture storage
.env.example               Environment variable names and sample settings
netlify.toml               Netlify build, function and browser security settings
```

## Install and verify

Use Node.js 22.3 or newer, preferably the latest 22.x release.

```sh
npm ci
npm test
npm run build
```

The build creates `dist/` with the homepage, five course pages, two centre pages, four portal routes, a sitemap, robots.txt and local PDF and icon assets. The integration suite uses test records and simulated Google and OpenAI responses. The deployed API always uses Netlify Blobs.

## Environment variables

| Variable | Scope and purpose |
| --- | --- |
| `APP_SECRET` | Required at runtime for signing sessions, OAuth state and playback grants. Generate at least 32 random bytes and keep the value stable. |
| `ADMIN_USERNAME` | Primary admin username. The supplied backend had one password-only account, so this defaults to `admin`. |
| `ADMIN_PASSWORD_HASH` | Required for first-time primary admin sign-in. Run `npm run admin:hash` and enter the initial password from the brief at the hidden prompt. Set the resulting hash in Netlify. |
| `SITE_URL` | HTTPS origin used for canonical URLs, OAuth and origin checks. Set for Builds and Functions. The example uses the existing site URL. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_TOKEN_KEY` | Optional Drive and Meet connection. Generate an independent 32-byte hex token encryption key. |
| `GOOGLE_MEET_ENABLE_AUTORECORD` | Optional. Set to `true` where Meet space settings are authorised and needed. |
| `GOOGLE_AUTO_SYNC` | Optional. Set to `true` to check recent completed classes automatically. Manual sync remains available. |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | Optional. Set a server-side key and a model available to that account for the chemistry assistant. |
| `NETLIFY_SITE_ID`, `NETLIFY_AUTH_TOKEN` | Local backup and migration commands only. Use the existing site ID and an authorised Netlify personal access token. |

Generate a separate value for each random secret.

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

The application stores scrypt password hashes. A primary administrator can change their password in **My Password**, then the stored credential takes precedence over the bootstrap environment variable. Additional administrator accounts have individually assigned permissions. Rotating `APP_SECRET` expires all current sessions. Rotating `GOOGLE_TOKEN_KEY` requires reconnecting Drive.

## Preserve the existing admission database

The supplied function reads the site-wide Blobs store named `dcc`. Deploy on the **same Netlify site ID** to retain its Blobs store. Existing `admissions`, `enquiries`, `exams`, `pdf:`, `res:` and `sess:` keys are read in place. Additional features use separate keys. Older queued forms move into their original destination with a recorded source key so retries do not duplicate admissions. Student IDs and password values used to sign in stay valid after the stored credential is hashed.

1. While signed into Netlify, set the two migration environment variables locally. Run `npm run data:check` and record the counts.
2. During a quiet period, run `npm run data:backup -- /secure/path/dcc-before.backup.jsonl`. The command creates a new restricted file and records a checksum. Protect it as sensitive student data. On the old release it may contain plaintext legacy passwords.
3. Build and verify the upgrade. Deploy to the same Netlify site. Confirm that the homepage, admitted students, existing results and question PDFs load using authorized test accounts. Recheck counts and account permissions.
4. A successful student login upgrades that student's legacy credential. To migrate the full set after the upgrade is accepted, run `npm run data:migrate -- /secure/path/dcc-before.backup.jsonl`. It requires a checksum-verified backup from the same site within the past 24 hours and writes only the authentication fields of matching rows. Run `npm run data:check` again.
5. The previous release expects plaintext credentials. Keep the deployment backed up and test the upgrade in a separate QA site with approved test data before enabling student access. A code rollback to the previous release will require restoring affected authentication fields from a protected backup. Reconcile new application writes before any data restoration.

The uploads contained source files only. If an old browser holds admissions that were never written to Netlify, export and reconcile them separately before retiring that browser. The previous keys were `dcc_admissions` and `dcc_enquiries` in site local storage. Review the export for real records because the old source contained demo entries. Compare by application reference and Student ID with a protected server export. Preserve unresolved conflicts for manual review. The upgrade never seeds the shared store from browser data.

## Deploy on Netlify

Use the existing site's repository and the project root as the base directory. Set the required environment variables and deploy the extracted project with Netlify's normal Git build flow. The build command is `npm run build`, the publish folder is `dist` and the functions folder is `netlify/functions`. Deploying a folder of static files alone cannot install the functions or connect the data.

Sign into **Admin Portal** and check application counts before changing records. Publish genuine achievements and testimonials only with the needed permissions. Set up batches and attendance records, link parent accounts to Student IDs, and assign JEE or NEET papers under **Admissions**. Refresh the dashboard after another administrator edits an exam. Active attempts use the paper and marking scheme captured when they began. Legacy question papers and new uploads can be downloaded from another authorized browser. Creating a new paper archives the previous exam and retains its results in Analytics & Exports.

## Google Drive and Google Meet

1. In a Google Cloud project, enable the Drive API and the Google Meet REST API. Create a Web OAuth client, configure the consent screen and add allowed test users or publish the consent setup as required.
2. Register `https://debasishchemistryclasses.netlify.app/.netlify/functions/api?google=callback` as the exact authorized redirect URI. Substitute your own origin if you changed `SITE_URL`.
3. Set the Google environment variables. In **Admin Portal → Recordings & Access**, select **Connect Google Drive**. Pick the Workspace account that owns the recordings. The app stores the refresh token encrypted on the server and uses PKCE and a one-time browser-bound OAuth state.
4. Drive read-only scope allows streaming recordings already generated by Meet. Drive's per-file app-created scope does not authorize this workflow for recordings Google created. The application requests Meet read-only access for conference records and asks for Meet settings access only when auto-recording configuration is enabled. Google may require OAuth verification or Workspace administrator approval for production use.
5. In **Live Classes**, provide the Meet URL and schedule. The portal issues the link to assigned students during the scheduled window. Google Meet's own organizer settings control who can join if a link is forwarded.
6. Check the recording setting against the connected Workspace account. Where supported, **Enable auto-recording** changes Google Meet's space setting. A Workspace plan, organization policy and a host with recording privileges are required. Google does not expose a reliable account-wide recording entitlement check through this API. If the setting is unavailable, the eligible host can start recording in Meet and use **Sync recordings** after Google generates the file. You can also link a private MP4 or WebM recording by its Drive file ID. Automatic hourly sync checks recent completed classes when enabled.
7. Set each recording file to **Restricted**, with only the owner retaining direct permissions. The application verifies ownership and permissions on linking and checks permissions again for playback. After a successful first media range request the server counts one view, and subsequent range requests in that playback session do not consume another view. A prepared session must begin within 10 minutes. Interrupted playback can resume using the same session during the documented access period. Expiry, revocation and view limits are enforced on the server.

- [Meet recording requirements](https://support.google.com/meet/answer/9308681)
- [Meet recording resources](https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.recordings)
- [Meet space configuration](https://developers.google.com/workspace/meet/api/reference/rest/v2/spaces)
- [Netlify Blobs](https://docs.netlify.com/build/data-and-storage/netlify-blobs/)

## Operations and verification

- Real Google OAuth, automatic recording eligibility, Drive video playback and OpenAI replies require configured accounts and permission. Run an end-to-end check on your authorized Netlify test site before enabling them for students.
- Browser monitoring logs visibility, blur, fullscreen exit, navigation, copy and print events where the browser reports them. Mobile fullscreen varies by platform. Software outside the page can still capture the screen, and an authorized viewer can record playback with another device.
- If an exam goes offline, answers are retained in a per-attempt device draft. The server scores the most recent answers it received by the deadline plus a short transport grace period. Only class staff can decide whether to permit a retake.
- The private playback endpoint uses expiring browser-bound authorization and bounded byte ranges. Test seeking on your Drive file formats and verify usage against your Netlify and Google quotas.
- A teacher photograph was unavailable in the source uploads. The site uses an illustrative chemistry graphic and the source biography. Public achievements and testimonials come from authorized website content entries. The old sample testimonials and unverified score claims were omitted.
