# SherlockFree

**Site URL after deployment:** https://dave870-coder.github.io/Sherlock_Free/

SherlockFree is a free, static profile-link finder for accounts you own or are authorized to check. It creates links across 64 popular sites and checks GitHub through its public API. It has no backend and can be hosted on GitHub Pages.

## Run locally

Serve the project over HTTP so the browser can load `sites.json` with `fetch`:

```bash
python3 -m http.server 8000
```

Then visit [http://localhost:8000](http://localhost:8000).

Opening `index.html` directly may not work because browsers commonly block JSON fetches from `file://` pages.

## Deploy to GitHub Pages

The included GitHub Actions workflow deploys the static site to GitHub Pages whenever changes are pushed to `main`.

1. Push the project files, including `.github/workflows/pages.yml`, to the `main` branch of `Dave870-coder/Sherlock_Free`.
2. In the repository, open **Actions** and confirm the **Deploy static site to GitHub Pages** workflow succeeds.
3. If prompted, enable GitHub Pages with **Settings → Pages → Build and deployment → Source: GitHub Actions**.
4. Open https://dave870-coder.github.io/Sherlock_Free/.

The app uses relative paths for its assets and site list, so it works from the repository's Pages subpath. GitHub API checks run in each visitor's browser and are subject to GitHub's unauthenticated rate limits.

## Features

- Ask users to confirm they own or are authorized to check the username.
- Choose which platforms to include, filter the platform list, or select/clear all.
- Search public profile URLs on 64 popular platforms.
- Provide user-triggered, domain-filtered web-search links for each selected platform.
- Show profile links immediately while the GitHub lookup runs.
- Automatically check GitHub usernames with GitHub's public API.
- List verified matches separately from unchecked profile links.
- Treat timeouts, rate limits, malformed responses, and network failures as unverified—not as "not found."
- Mark other platform results for manual verification rather than guessing availability.
- Record manually verified Found/Not Found results so the status filters and summary include selected platforms.
- Track recent searches in browser local storage.
- Filter results, copy found links, or export found and manual-check links as a text file.
- Responsive dark interface with live progress.

## Disclaimer

Only checks public profile URLs by username. No private data, no face recognition, no scraping. The ownership checkbox is a user confirmation; the static app cannot independently verify account ownership. Manual Found/Not Found choices are user-reported and are not independently validated.

Profile URLs and availability can change. Except for GitHub's public API check, results are links to check manually and are not proof that an account exists. Search web links open Google with a domain filter; search results may be incomplete and do not confirm account ownership or existence. Use this tool responsibly and follow each platform's terms.
