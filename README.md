# SherlockFree

SherlockFree is a static, browser-only username profile checker for GitHub Pages. Searches make live public HTTP requests from the user's browser; it has no server, accounts, API keys, paid services, proxies, demo search mode, or hidden substitute results.

No static website can promise uninterrupted operation for 20 years: third-party APIs, CORS policies, usernames, and site availability can change. SherlockFree uses a verified-only engine, a 64-entry versioned registry, safe failure states, a deploy-time test suite, and a cached offline shell to reduce breakage. External-search availability still requires periodic maintenance.

## Run locally

Serve this folder over HTTP so the browser can load `sites.json`:

```sh
python3 -m http.server 8000
```

Open [http://localhost:8000](http://localhost:8000). Opening `index.html` directly with `file://` is not supported because browsers commonly block loading the registry that way.

Run the mock-based engine and registry suite with `npm test`. It uses Node's built-in test runner and needs no installed packages.

## GitHub Pages deployment

The workflow in `.github/workflows/pages.yml` publishes the static site to GitHub Pages when changes are pushed to `main`.

1. Push the files to the repository's `main` branch.
2. In **Settings → Pages**, select **GitHub Actions** as the source if Pages is not enabled yet. The workflow also requests automatic enablement when repository permissions allow it.
3. Confirm the deployment workflow completes and open the Pages URL shown in the repository settings.

All asset and registry paths are relative, so deployment works from a repository subpath.

## Website registry and verification report

`sites.json` contains exactly 64 definitions across social media, developer platforms, professional networks, gaming, forums, creative portfolios, video and music, and general communities. Each entry declares its profile URL, direct detection URL, method, response indicators, CORS status, verification capability and limitations, timeout, and tested/verification dates.

**Local validation evidence recorded on 2026-11-28 (no GitHub Pages deployment):**

| Measure | Result |
| --- | ---: |
| Configured websites | 64 |
| Official API adapters with identity signatures | 9 |
| Direct profile probes without verified signatures | 55 |
| Browser-readable positive and negative API samples | 8 of 8 original adapters; Bluesky verified separately |
| Automated engine tests | 33 passing |
| 64-site mocked engine execution | All sites attempted; bounded concurrency verified |
| GitHub Pages artifact | Locally assembled and checked under the repository subpath; all 9 published files and relative references resolved |
| Production Pages deployment and browser test | Not performed |

The browser-readable adapters use the official public APIs for GitHub, GitLab, Codeberg, DEV Community, Hacker News, Lichess, Wikipedia, and Speedrun.com. Positive and negative response signatures and browser reads for these adapters were checked on 2026-11-27. The positive samples included known public accounts such as `torvalds` (GitHub), `forgejo` (Codeberg), `ben` (DEV), `pg` (Hacker News), `DrNykterstein` (Lichess), `Jimbo Wales` (Wikipedia), and `KAMIYA` (Speedrun.com). Browser CORS support was tested from the local browser, not every possible user origin or a deployed GitHub Pages site; `corsCompatibility: "yes"` describes that test, not a guarantee of future access.

Since that 2026-11-27 validation, Bluesky was added using its official public AppView `getProfile` API. A live public-profile lookup, its exact missing-profile and invalid-identifier error responses, and the CORS allow-origin response for the intended GitHub Pages origin were checked on 2026-11-28. This is not a deployed-browser end-to-end test. The current registry has 9 verified API adapters and 55 profile probes without verified identity signatures; 33 automated tests pass, including the updated 64-site mock run. GitHub and Hacker News classify usernames outside their account-ID syntax as `NOT_FOUND` without making invalid API requests.

The other 55 sites remain in the registry and their configured public profile URLs are attempted, but no verified identity adapter is available for them. Readable profile responses, generic 404 responses, and redirects are reported as `BLOCKED`, not inferred as `FOUND` or `NOT FOUND`. Browser/network fetch failures are also `BLOCKED` because CORS and network failures cannot reliably be distinguished. Server failures, timeouts, malformed supported-API responses, and unexpected technical failures are `ERROR`.

Instagram and Telegram are included in the 64-site registry and have direct profile links for manual opening, but remain profile probes rather than identity-verified adapters. Their public profile pages cannot safely confirm exact usernames in this browser-only app. Telegram's Bot API requires a bot token and does not provide anonymous public username lookup; its t.me profile page also does not return browser CORS permission. Those checks are honestly reported as `BLOCKED`, never counted as verified matches.

The static engine processes every entry in the 64-site registry once per search, with a six-request concurrency limit. Invalid definitions become visible `ERROR` results without a network request; valid definitions are attempted, and one site's failure does not stop the rest. The live dashboard counts attempted, checking, pending, found, not found, blocked, and errored sites. Progress is based on finalized result records, while attempted counts sites with at least one fetch, not raw retries. The supported site states are `PENDING`, `CHECKING`, `FOUND`, `NOT_FOUND`, `BLOCKED`, and `ERROR`; session states are `IDLE`, `VALIDATING`, `INITIALIZING`, `SEARCHING`, `COMPLETED`, `CANCELLED`, and `FAILED`.

The dashboard's blocked, error, found, and not-found totals are calculated from the current real search session. They are not precomputed because results depend on browser CORS policy, site availability, and rate limits. Automated tests use controlled mock responses and validate classifications; they do not claim universal live reachability. The Pages artifact has been checked locally at a repository-style subpath, but no production deployment or production-origin end-to-end search has been performed. No code has been pushed for deployment.

`BLOCKED` results remain visible in the dashboard and site cards, with a link to the configured official profile page for manual viewing. Opening that link does not change the result or verify the account. Only validated `FOUND` results are reported as confirmed matches.

When one search confirms profiles on multiple websites, the results page shows a profile chooser with each site's exact verified username and a direct profile link. Saved searches label these profiles as historical and do not claim they were rechecked.

## Search behavior and privacy

- Checks are launched with six concurrent requests and a seven-second timeout. Transient server errors and timeouts may be retried once with backoff; rate limits and permission denials are not retried.
- Search sessions have their own results and `AbortController`. Canceling stops queued checks and aborts active ones. Each site is scheduled once per session, apart from bounded retries.
- The result list and dashboard update on the next browser paint frame as real responses arrive. Active checks sort near the top, and activity indicators appear only while the search engine is actually checking sites.
- The site directory displays all configured entries and can be filtered by website name, category, or result status. These filters reset when a new username search starts so they do not hide the new results.
- Completed and cancelled searches are saved in IndexedDB on this device, up to the eight most recent runs. The history panel shows the original search time and clearly marks opened results as historical, not live. Clear history also removes history keys left by older builds.
- Filter preferences (website, category, and status filters) are stored in localStorage; search usernames and result data are not stored there.
- CSV and JSON exports include actual result statuses, evidence, methods, timestamps, and response times. Copy found links only copies profile URLs from `FOUND` results.
- Open tabs synchronize saved-history changes with `BroadcastChannel`. No Web Worker is used because the checks are network I/O-bound rather than CPU-bound; each request is directly cancellable.
- Only verified signatures can produce `FOUND` or `NOT FOUND`; blocked and unverified outcomes remain explicit.
- Search results are stored locally only in the IndexedDB history described above. Old browser data from previous versions is not read or displayed.
- The feedback form opens a prefilled Gmail compose draft addressed to `airfrostunlimitedsoftwareg@gmail.com`, with a default email-app link as fallback. The visitor reviews and sends it; GitHub Pages cannot send email directly, and SherlockFree does not store feedback.
- The page favicon uses the SherlockFree “S” brand mark. Project credit is shown in the footer for Onuoha Ikechukwu David, Software Engineering Student at Babcock University.
- Requests are made directly to the configured site over HTTPS. No CORS proxy or access-control workaround is used. Sites receive requests from the visitor's browser and may see the visitor's IP address and requested username.
- Use only for usernames you own or are authorized to check, and follow each website's terms.

GitHub Pages is a static host. Runtime checks are subject to the visitor's network, browser restrictions, and each website's policies. No deployment or browser end-to-end test has been represented as complete unless it is actually run.
