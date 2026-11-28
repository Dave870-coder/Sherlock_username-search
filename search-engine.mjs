export const SITE_STATES = Object.freeze({
  PENDING: "PENDING",
  CHECKING: "CHECKING",
  FOUND: "FOUND",
  NOT_FOUND: "NOT_FOUND",
  BLOCKED: "BLOCKED",
  ERROR: "ERROR",
});

export const SEARCH_STATES = Object.freeze({
  IDLE: "IDLE",
  VALIDATING: "VALIDATING",
  INITIALIZING: "INITIALIZING",
  SEARCHING: "SEARCHING",
  COMPLETED: "COMPLETED",
  CANCELLED: "CANCELLED",
  FAILED: "FAILED",
});

const SEARCH_TRANSITIONS = {
  IDLE: ["VALIDATING"],
  VALIDATING: ["INITIALIZING", "CANCELLED", "FAILED"],
  INITIALIZING: ["SEARCHING", "CANCELLED", "FAILED"],
  SEARCHING: ["COMPLETED", "CANCELLED", "FAILED"],
  COMPLETED: [],
  CANCELLED: [],
  FAILED: [],
};

const SITE_TRANSITIONS = {
  PENDING: ["CHECKING", "FOUND", "NOT_FOUND", "BLOCKED", "ERROR", "PENDING"],
  CHECKING: ["CHECKING", "FOUND", "NOT_FOUND", "BLOCKED", "ERROR", "PENDING"],
  FOUND: [],
  NOT_FOUND: [],
  BLOCKED: [],
  ERROR: [],
};

const VERIFIED_API_ADAPTERS = Object.freeze({
  github_public_users_api: {
    siteName: "GitHub",
    profileDomain: "github.com",
    profileUrlTemplate: "https://github.com/{username}",
    detectionOrigin: "https://api.github.com",
    detectionUrlTemplate: "https://api.github.com/users/{username}",
  },
  gitlab_public_users_api: {
    siteName: "GitLab",
    profileDomain: "gitlab.com",
    profileUrlTemplate: "https://gitlab.com/{username}",
    detectionOrigin: "https://gitlab.com",
    detectionUrlTemplate: "https://gitlab.com/api/v4/users?username={username}",
  },
  bluesky_public_profile_api: {
    siteName: "Bluesky",
    profileDomain: "bsky.app",
    profileUrlTemplate: "https://bsky.app/profile/{username}",
    detectionOrigin: "https://public.api.bsky.app",
    detectionUrlTemplate: "https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor={username}",
  },
  codeberg_public_users_api: {
    siteName: "Codeberg",
    profileDomain: "codeberg.org",
    profileUrlTemplate: "https://codeberg.org/{username}",
    detectionOrigin: "https://codeberg.org",
    detectionUrlTemplate: "https://codeberg.org/api/v1/users/{username}",
  },
  devto_public_users_api: {
    siteName: "DEV Community",
    profileDomain: "dev.to",
    profileUrlTemplate: "https://dev.to/{username}",
    detectionOrigin: "https://dev.to",
    detectionUrlTemplate: "https://dev.to/api/users/by_username?url={username}",
  },
  hackernews_firebase_users_api: {
    siteName: "Hacker News",
    profileDomain: "news.ycombinator.com",
    profileUrlTemplate: "https://news.ycombinator.com/user?id={username}",
    detectionOrigin: "https://hacker-news.firebaseio.com",
    detectionUrlTemplate: "https://hacker-news.firebaseio.com/v0/user/{username}.json",
  },
  lichess_public_users_api: {
    siteName: "Lichess",
    profileDomain: "lichess.org",
    profileUrlTemplate: "https://lichess.org/@/{username}",
    detectionOrigin: "https://lichess.org",
    detectionUrlTemplate: "https://lichess.org/api/user/{username}",
  },
  wikipedia_users_api: {
    siteName: "Wikipedia",
    profileDomain: "wikipedia.org",
    profileUrlTemplate: "https://en.wikipedia.org/wiki/User:{username}",
    detectionOrigin: "https://en.wikipedia.org",
    detectionUrlTemplate: "https://en.wikipedia.org/w/api.php?action=query&list=users&ususers={username}&usprop=groups%7Ceditcount&format=json&origin=*",
  },
  speedrun_public_users_api: {
    siteName: "Speedrun.com",
    profileDomain: "speedrun.com",
    profileUrlTemplate: "https://www.speedrun.com/users/{username}",
    detectionOrigin: "https://www.speedrun.com",
    detectionUrlTemplate: "https://www.speedrun.com/api/v1/users/{username}",
  },
});
const ALLOWED_DETECTION_METHODS = new Set([
  ...Object.keys(VERIFIED_API_ADAPTERS),
  "cors_profile_page_unvalidated",
]);
const TRANSIENT_HTTP_STATUSES = new Set([500, 502, 503, 504]);
const MAX_TIMEOUT_RETRIES = 1;
let sessionSequence = 0;

function createSessionId() {
  const randomId = globalThis.crypto?.randomUUID?.();
  if (randomId) return `search-${randomId}`;
  sessionSequence += 1;
  return `search-${Date.now().toString(36)}-${sessionSequence.toString(36)}`;
}

export function normalizeUsername(value) {
  return String(value ?? "").trim().replace(/^@+/, "");
}

export function validateUsername(value) {
  const username = normalizeUsername(value);
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(username)) {
    throw new Error("Use 1–100 letters, numbers, underscores, hyphens, or periods.");
  }
  return username;
}

export function buildUrl(template, username) {
  return template.replaceAll("{username}", encodeURIComponent(username));
}

function isDomainOrSubdomain(hostname, domain) {
  const host = hostname.toLowerCase();
  const expected = domain.toLowerCase();
  return host === expected || host.endsWith(`.${expected}`);
}

function parseOfficialUrl(template, username, allowedDomains, label) {
  if (typeof template !== "string" || !template.includes("{username}")) {
    throw new Error(`${label} URL template is missing its {username} placeholder.`);
  }
  const domains = Array.isArray(allowedDomains) ? allowedDomains : [allowedDomains];
  const value = buildUrl(template, username);
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} URL template does not produce a valid URL.`);
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    !domains.some((domain) => isDomainOrSubdomain(url.hostname, domain))
  ) {
    throw new Error(`${label} URL must use HTTPS and stay on an allowed official domain.`);
  }
  return url;
}

export function validateSiteConfiguration(site, username) {
  if (!site || typeof site !== "object") throw new Error("Site definition is not an object.");
  for (const field of ["name", "category", "domain", "detectionMethod"]) {
    if (typeof site[field] !== "string" || !site[field].trim()) {
      throw new Error(`Site definition is missing ${field}.`);
    }
  }
  if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(site.domain)) {
    throw new Error("Configured domain is not a valid hostname.");
  }
  if (!ALLOWED_DETECTION_METHODS.has(site.detectionMethod)) {
    throw new Error(`Unsupported detection adapter: ${site.detectionMethod}.`);
  }
  if (
    !Array.isArray(site.positiveResponseIndicators) ||
    !Array.isArray(site.negativeResponseIndicators) ||
    !site.positiveResponseIndicators.every((item) => typeof item === "string") ||
    !site.negativeResponseIndicators.every((item) => typeof item === "string")
  ) {
    throw new Error("Response indicators must be arrays of strings.");
  }
  if (!["yes", "no", "unknown"].includes(site.corsCompatibility)) {
    throw new Error("CORS compatibility must be yes, no, or unknown.");
  }
  if (!["untested", "response-signatures-verified"].includes(site.verificationStatus)) {
    throw new Error("Site verification status is missing or unsupported.");
  }
  if (site.lastVerificationDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(site.lastVerificationDate)) {
    throw new Error("Site lastVerificationDate must be an ISO date or null.");
  }
  if (!Number.isFinite(site.timeoutMs) || site.timeoutMs < 1 || site.timeoutMs > 30000) {
    throw new Error("Site verification timeout must be between 1 and 30000 milliseconds.");
  }
  if (typeof site.verificationCapability !== "string" || typeof site.verificationLimitations !== "string") {
    throw new Error("Site verification capability and limitations must be documented.");
  }
  if (site.lastTestedDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(site.lastTestedDate)) {
    throw new Error("Site lastTestedDate must be an ISO date or null.");
  }

  const apiAdapter = VERIFIED_API_ADAPTERS[site.detectionMethod];
  if (apiAdapter && (
    site.name !== apiAdapter.siteName ||
    site.domain !== apiAdapter.profileDomain ||
    site.profileUrlTemplate !== apiAdapter.profileUrlTemplate ||
    site.detectionUrlTemplate !== apiAdapter.detectionUrlTemplate ||
    site.verificationCapability !== "official_api_identity"
  )) {
    throw new Error(`The ${site.detectionMethod} adapter only supports its configured official website and endpoint.`);
  }
  const profileUrl = parseOfficialUrl(site.profileUrlTemplate, username, site.domain, "Profile");
  const detectionDomains = apiAdapter
    ? [new URL(apiAdapter.detectionOrigin).hostname]
    : [site.domain];
  const detectionUrl = parseOfficialUrl(site.detectionUrlTemplate, username, detectionDomains, "Detection");
  if (apiAdapter) {
    const expectedUrl = new URL(buildUrl(apiAdapter.detectionUrlTemplate, username)).href;
    if (detectionUrl.href !== expectedUrl) {
      throw new Error(`${site.name} detection must use its configured official API endpoint.`);
    }
    if (site.positiveResponseIndicators.length === 0 || site.negativeResponseIndicators.length === 0) {
      throw new Error(`${site.name} detection requires positive and negative response indicators.`);
    }
  } else if (site.verificationCapability !== "profile_probe_only") {
    throw new Error("Unverified profile-page probes must be explicitly marked profile_probe_only.");
  }
  return { profileUrl: profileUrl.href, detectionUrl: detectionUrl.href };
}

function invokeSafely(callback, value, label) {
  try {
    callback?.(value);
  } catch (error) {
    console.error(`${label} callback failed.`, error);
  }
}

function updateSite(session, result, nextStatus, patch = {}) {
  if (!SITE_TRANSITIONS[result.status]?.includes(nextStatus)) {
    throw new Error(`Invalid site state transition ${result.status} → ${nextStatus}.`);
  }
  Object.assign(result, patch, { status: nextStatus });
  invokeSafely(session.onResult, { ...result }, "Search result");
}

function responseHeader(response, name) {
  try {
    return response.headers?.get?.(name) || "";
  } catch {
    return "";
  }
}

function describeRetryAfter(response) {
  const value = responseHeader(response, "retry-after");
  return value ? ` Retry-After: ${value}.` : "";
}

function wait(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Search cancelled.", "AbortError"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Search cancelled.", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function makeRequestController(parentSignal, timeoutMs) {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  let timedOut = false;
  if (parentSignal.aborted) {
    controller.abort();
  } else {
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  return {
    controller,
    didTimeOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timeout);
      parentSignal.removeEventListener("abort", onParentAbort);
    },
  };
}

function getResponseUrl(response, requestUrl) {
  const rawUrl = response.url || requestUrl;
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

function isResponseWithinOfficialDomain(responseUrl, site) {
  if (!responseUrl || responseUrl.protocol !== "https:") return false;
  return isDomainOrSubdomain(responseUrl.hostname, site.domain);
}

function isResponseWithinDetectionOrigin(responseUrl, site, detectionUrl) {
  const adapter = VERIFIED_API_ADAPTERS[site.detectionMethod];
  if (!adapter) return isResponseWithinOfficialDomain(responseUrl, site);
  return Boolean(
    responseUrl &&
    responseUrl.protocol === "https:" &&
    responseUrl.origin === new URL(detectionUrl).origin
  );
}

function usernamesMatch(site, actual, requested) {
  if (typeof actual !== "string") return false;
  if (site.usernameCaseSensitive) return actual === requested;
  return actual.toLowerCase() === requested.toLowerCase();
}

function wikipediaUsernamesMatch(actual, requested) {
  const normalize = (value) => value.replaceAll("_", " ").replace(/\s+/g, " ").trim().toLowerCase();
  return normalize(actual) === normalize(requested);
}

function validateVerifiedProfileUrl(value, site, username) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.hostname.toLowerCase() !== site.domain.toLowerCase() ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname.replace(/\/+$/, "").toLowerCase() !== `/${username}`.toLowerCase()
  ) {
    return null;
  }
  return url.href;
}

function classifyUnknownProfileResponse(response) {
  if (response.status === 401 || response.status === 403 || response.status === 429) {
    const reason = response.status === 429 ? "The website rate-limited the request." : `The website denied access (HTTP ${response.status}).`;
    return { status: SITE_STATES.BLOCKED, detail: `${reason}${describeRetryAfter(response)}` };
  }
  if (response.status >= 500) {
    return { status: SITE_STATES.ERROR, detail: `The website returned a server error (HTTP ${response.status}).` };
  }
  return {
    status: SITE_STATES.BLOCKED,
    detail: `The request returned HTTP ${response.status}, but no verified identity adapter is available for this website.`,
  };
}

async function classifyVerifiedApiResponse(site, username, response, urls, attempts, request) {
  let body;
  try {
    body = await response.json();
    if (request.controller.signal.aborted) throw new DOMException("Request aborted.", "AbortError");
  } catch (error) {
    if (request.controller.signal.aborted) throw error;
    return { status: SITE_STATES.ERROR, detail: `${site.name} returned invalid JSON.`, ...urls, attempts };
  }

  let actualUsername;
  let missing = false;
  switch (site.detectionMethod) {
    case "gitlab_public_users_api": {
      if (!Array.isArray(body)) {
        return { status: SITE_STATES.ERROR, detail: "GitLab returned an invalid user list.", ...urls, attempts };
      }
      const users = body.filter((user) => user && typeof user.username === "string");
      const match = users.find((user) => usernamesMatch(site, user.username, username));
      if (!match) {
        if (body.length === 0) {
          return {
            status: SITE_STATES.NOT_FOUND,
            evidence: "Official GitLab Users API exact-username filter returned an empty list.",
            ...urls,
            attempts,
          };
        }
        return { status: SITE_STATES.ERROR, detail: "GitLab returned users without an exact username match.", ...urls, attempts };
      }
      actualUsername = match.username;
      break;
    }
    case "codeberg_public_users_api":
      actualUsername = body?.login;
      break;
    case "devto_public_users_api":
      actualUsername = body?.username;
      break;
    case "bluesky_public_profile_api":
      actualUsername = body?.handle;
      break;
    case "hackernews_firebase_users_api":
      if (body === null) {
        return {
          status: SITE_STATES.NOT_FOUND,
          evidence: "Official Hacker News Firebase API returned JSON null for this user ID.",
          ...urls,
          attempts,
        };
      }
      actualUsername = body?.id;
      break;
    case "lichess_public_users_api":
      actualUsername = body?.username;
      if (
        typeof body?.id !== "string" ||
        body.id.toLowerCase() !== username.toLowerCase()
      ) {
        return { status: SITE_STATES.ERROR, detail: "Lichess response ID did not match the requested username.", ...urls, attempts };
      }
      break;
    case "wikipedia_users_api": {
      const users = body?.query?.users;
      if (!Array.isArray(users) || users.length !== 1 || typeof users[0]?.name !== "string") {
        return { status: SITE_STATES.ERROR, detail: "Wikipedia returned an invalid user lookup.", ...urls, attempts };
      }
      missing = Object.hasOwn(users[0], "missing");
      actualUsername = users[0].name;
      if (!wikipediaUsernamesMatch(actualUsername, username)) {
        return { status: SITE_STATES.ERROR, detail: "Wikipedia returned a different username.", ...urls, attempts };
      }
      if (missing) {
        return {
          status: SITE_STATES.NOT_FOUND,
          evidence: "Official MediaWiki Users API marked the requested user as missing.",
          ...urls,
          attempts,
        };
      }
      break;
    }
    case "speedrun_public_users_api":
      actualUsername = body?.data?.names?.international;
      break;
    default:
      return { status: SITE_STATES.ERROR, detail: "No verified API adapter is available for this response.", ...urls, attempts };
  }

  const identityMatches = site.detectionMethod === "wikipedia_users_api"
    ? wikipediaUsernamesMatch(actualUsername, username)
    : usernamesMatch(site, actualUsername, username);
  if (!identityMatches) {
    return {
      status: SITE_STATES.ERROR,
      detail: `${site.name} returned a different or malformed username; no match was inferred.`,
      ...urls,
      attempts,
    };
  }
  return {
    status: SITE_STATES.FOUND,
    ...urls,
    profileUrl: urls.profileUrl,
    verifiedUsername: actualUsername,
    evidence: `Official ${site.name} API identity field exactly matched: ${actualUsername}.`,
    attempts,
  };
}

async function getSiteOutcome(site, username, parentSignal, options, urls) {
  if (urls.error) {
    return { status: SITE_STATES.ERROR, detail: urls.error, profileUrl: "", detectionUrl: "", attempts: 0 };
  }

  if (site.detectionMethod === "github_public_users_api") {
    const validGithubUsername =
      /^[A-Za-z0-9-]{1,39}$/.test(username) &&
      !username.startsWith("-") &&
      !username.endsWith("-") &&
      !username.includes("--");
    if (!validGithubUsername) {
      return {
        status: SITE_STATES.NOT_FOUND,
        evidence: "The username is outside GitHub's documented account-name syntax.",
        ...urls,
        attempts: 0,
      };
    }
  }
  if (
    site.detectionMethod === "hackernews_firebase_users_api" &&
    !/^[A-Za-z0-9_-]+$/.test(username)
  ) {
    return {
      status: SITE_STATES.NOT_FOUND,
      evidence: "The username contains characters outside Hacker News user-ID syntax.",
      ...urls,
      attempts: 0,
    };
  }

  let attempts = 0;
  const timeoutMs = Math.min(options.timeoutMs, site.timeoutMs);
  for (let attempt = 0; attempt <= options.maxRetries; attempt += 1) {
    if (parentSignal.aborted) {
      return { status: SITE_STATES.PENDING, detail: "Cancelled before the request started.", ...urls, attempts };
    }
    const request = makeRequestController(parentSignal, timeoutMs);
    attempts += 1;
    options.onAttempt?.(attempts);
    try {
      const response = await options.fetchImpl(urls.detectionUrl, {
        method: "GET",
        mode: "cors",
        redirect: "follow",
        credentials: "omit",
        cache: "no-store",
        headers: site.detectionMethod === "github_public_users_api"
          ? { Accept: "application/vnd.github+json" }
          : undefined,
        signal: request.controller.signal,
      });

      if (parentSignal.aborted) {
        return { status: SITE_STATES.PENDING, detail: "Search cancelled.", ...urls, attempts };
      }
      if (!response || !Number.isInteger(response.status)) {
        return { status: SITE_STATES.ERROR, detail: "The website returned an invalid response.", ...urls, attempts };
      }

      const responseUrl = getResponseUrl(response, urls.detectionUrl);
      if (!isResponseWithinDetectionOrigin(responseUrl, site, urls.detectionUrl)) {
        return { status: SITE_STATES.BLOCKED, detail: "The response redirected outside the configured official domain and could not be verified.", ...urls, attempts };
      }
      if (response.redirected && site.detectionMethod === "cors_profile_page_unvalidated") {
        return { status: SITE_STATES.BLOCKED, detail: "The profile endpoint redirected; no validated identity signature was available.", ...urls, attempts };
      }
      if (response.status >= 300 && response.status < 400) {
        return {
          status: SITE_STATES.BLOCKED,
          detail: `Redirect response HTTP ${response.status} did not provide a safely verified final profile.`,
          ...urls,
          attempts,
        };
      }

      if (site.detectionMethod === "github_public_users_api") {
        if (response.status === 403 || response.status === 429) {
          return {
            status: SITE_STATES.BLOCKED,
            detail: response.status === 429
              ? `GitHub rate-limited the request.${describeRetryAfter(response)}`
              : "GitHub denied the request (HTTP 403).",
            ...urls,
            attempts,
          };
        }
        if (response.status === 404) {
          return {
            status: SITE_STATES.NOT_FOUND,
            evidence: "Official GitHub Users API returned HTTP 404.",
            ...urls,
            attempts,
          };
        }
        if (TRANSIENT_HTTP_STATUSES.has(response.status) && attempt < options.maxRetries) {
          await wait(options.backoffMs * (2 ** attempt), parentSignal);
          continue;
        }
        if (response.status !== 200 || !response.ok) {
          return { status: SITE_STATES.ERROR, detail: `GitHub API returned HTTP ${response.status}.`, ...urls, attempts };
        }

        let profile;
        try {
          profile = await response.json();
          if (request.controller.signal.aborted) throw new DOMException("Request aborted.", "AbortError");
        } catch (error) {
          if (request.controller.signal.aborted) throw error;
          return { status: SITE_STATES.ERROR, detail: "GitHub returned invalid JSON.", ...urls, attempts };
        }
        if (!profile || typeof profile.login !== "string") {
          return { status: SITE_STATES.ERROR, detail: "GitHub response did not contain a valid login.", ...urls, attempts };
        }
        const matches = site.usernameCaseSensitive
          ? profile.login === username
          : profile.login.toLowerCase() === username.toLowerCase();
        if (!matches) {
          return {
            status: SITE_STATES.ERROR,
            detail: `GitHub returned a different login (${profile.login}); no match was inferred.`,
            ...urls,
            attempts,
          };
        }
        const verifiedProfileUrl = validateVerifiedProfileUrl(profile.html_url, site, profile.login);
        if (!verifiedProfileUrl) {
          return {
            status: SITE_STATES.ERROR,
            detail: "GitHub profile URL was missing or did not match the verified account and official domain.",
            ...urls,
            attempts,
          };
        }
        return {
          status: SITE_STATES.FOUND,
          ...urls,
          verifiedUsername: profile.login,
          profileUrl: verifiedProfileUrl,
          evidence: `Official GitHub API JSON login exactly matched: ${profile.login}.`,
          attempts,
        };
      }

      if (VERIFIED_API_ADAPTERS[site.detectionMethod]) {
        if ([401, 403, 429].includes(response.status)) {
          const reason = response.status === 429
            ? `${site.name} rate-limited the request.${describeRetryAfter(response)}`
            : `${site.name} denied the request (HTTP ${response.status}).`;
          return { status: SITE_STATES.BLOCKED, detail: reason, ...urls, attempts };
        }
        if (site.detectionMethod === "bluesky_public_profile_api" && response.status === 400) {
          let errorBody;
          try {
            errorBody = await response.json();
          } catch (error) {
            if (request.controller.signal.aborted) throw error;
            return { status: SITE_STATES.ERROR, detail: "Bluesky returned invalid error JSON.", ...urls, attempts };
          }
          if (errorBody?.error === "InvalidRequest" && errorBody?.message === "Profile not found") {
            return {
              status: SITE_STATES.NOT_FOUND,
              evidence: "Official Bluesky AppView API returned its exact missing-profile signature.",
              ...urls,
              attempts,
            };
          }
          if (
            errorBody?.error === "InvalidRequest" &&
            errorBody?.message === `Invalid app.bsky.actor.getProfile params: Invalid AT identifier (got "${username}")`
          ) {
            return {
              status: SITE_STATES.NOT_FOUND,
              evidence: "Official Bluesky AppView API rejected the requested text as an invalid AT identifier.",
              ...urls,
              attempts,
            };
          }
          return {
            status: SITE_STATES.ERROR,
            detail: "Bluesky returned an unrecognized HTTP 400 response.",
            ...urls,
            attempts,
          };
        }
        if (response.status === 404) {
          return {
            status: SITE_STATES.NOT_FOUND,
            evidence: `Official ${site.name} API returned HTTP 404.`,
            ...urls,
            attempts,
          };
        }
        if (TRANSIENT_HTTP_STATUSES.has(response.status)) {
          if (attempt < options.maxRetries) {
            await wait(options.backoffMs * (2 ** attempt), parentSignal);
            continue;
          }
          return { status: SITE_STATES.ERROR, detail: `${site.name} API returned HTTP ${response.status}.`, ...urls, attempts };
        }
        if (response.status !== 200 || !response.ok) {
          return { status: SITE_STATES.ERROR, detail: `${site.name} API returned HTTP ${response.status}.`, ...urls, attempts };
        }
        return await classifyVerifiedApiResponse(site, username, response, urls, attempts, request);
      }

      if (response.status >= 500 && TRANSIENT_HTTP_STATUSES.has(response.status) && attempt < options.maxRetries) {
        await wait(options.backoffMs * (2 ** attempt), parentSignal);
        continue;
      }
      return { ...classifyUnknownProfileResponse(response), ...urls, attempts };
    } catch (error) {
      if (parentSignal.aborted) {
        return { status: SITE_STATES.PENDING, detail: "Search cancelled.", ...urls, attempts };
      }
      if (request.didTimeOut()) {
        if (attempt < options.maxRetries) {
          try {
            await wait(options.backoffMs * (2 ** attempt), parentSignal);
            continue;
          } catch {
            return { status: SITE_STATES.PENDING, detail: "Search cancelled during retry delay.", ...urls, attempts };
          }
        }
        return { status: SITE_STATES.ERROR, detail: `Request timed out after ${timeoutMs} ms.`, ...urls, attempts };
      }
      if (error instanceof TypeError) {
        return {
          status: SITE_STATES.BLOCKED,
          detail: "The browser could not read the response; CORS restrictions and network failures are indistinguishable.",
          ...urls,
          attempts,
        };
      }
      return {
        status: SITE_STATES.ERROR,
        detail: error instanceof Error ? error.message : "Unexpected request failure.",
        ...urls,
        attempts,
      };
    } finally {
      request.cleanup();
    }
  }
  return { status: SITE_STATES.ERROR, detail: "Request attempts were exhausted.", ...urls, attempts };
}

function transitionSearch(session, nextState, detail = "") {
  if (!SEARCH_TRANSITIONS[session.state]?.includes(nextState)) {
    throw new Error(`Invalid search state transition ${session.state} → ${nextState}.`);
  }
  session.state = nextState;
  if (detail) session.detail = detail;
  invokeSafely(session.onState, {
    id: session.id,
    state: session.state,
    detail: session.detail,
    startedAt: session.startedAt,
    finishedAt: session.finishedAt,
  }, "Search state");
}

export function createSearchSession({
  username,
  sites,
  fetchImpl = globalThis.fetch?.bind(globalThis),
  concurrency = 6,
  timeoutMs = 7000,
  maxRetries = MAX_TIMEOUT_RETRIES,
  backoffMs = 250,
  onState,
  onResult,
} = {}) {
  const controller = new AbortController();
  const session = {
    id: createSessionId(),
    username: "",
    state: SEARCH_STATES.IDLE,
    verifiedUsername: "",
    detail: "",
    startedAt: null,
    finishedAt: null,
    results: new Map(),
    error: "",
    onState,
    onResult,
    controller,
    promise: null,
    cancel() {
      if (this.state === SEARCH_STATES.IDLE || this.state === SEARCH_STATES.VALIDATING ||
          this.state === SEARCH_STATES.INITIALIZING || this.state === SEARCH_STATES.SEARCHING) {
        controller.abort();
      }
    },
    fail(error) {
      if (["COMPLETED", "CANCELLED", "FAILED"].includes(this.state)) return;
      this.error = error instanceof Error ? error.message : "Unexpected search failure.";
      this.finishedAt = Date.now();
      transitionSearch(this, SEARCH_STATES.FAILED, this.error);
    },
    start() {
      if (!this.promise) this.promise = run();
      return this.promise;
    },
    getSnapshot() {
      return {
        id: this.id,
        username: this.username,
        state: this.state,
        detail: this.detail,
        error: this.error,
        startedAt: this.startedAt,
        finishedAt: this.finishedAt,
        results: [...this.results.values()].map((result) => ({ ...result })),
      };
    },
  };

  const safeConcurrency = Number.isFinite(concurrency) ? Math.max(1, Math.min(12, Math.floor(concurrency))) : 6;
  const safeTimeout = Number.isFinite(timeoutMs) ? Math.max(1, timeoutMs) : 7000;
  const safeRetries = Number.isFinite(maxRetries) ? Math.max(0, Math.min(2, Math.floor(maxRetries))) : MAX_TIMEOUT_RETRIES;
  const safeBackoff = Number.isFinite(backoffMs) ? Math.max(0, backoffMs) : 250;

  async function run() {
    session.startedAt = Date.now();
    transitionSearch(session, SEARCH_STATES.VALIDATING);
    try {
      session.username = validateUsername(username);
      if (!Array.isArray(sites) || sites.length === 0) throw new Error("Website registry is empty or invalid.");
      const names = sites.map((site) => site?.name?.toLowerCase());
      if (names.some((name) => typeof name !== "string" || !name) || new Set(names).size !== names.length) {
        throw new Error("Website registry contains a missing or duplicate name.");
      }
      if (typeof fetchImpl !== "function") throw new Error("This browser does not provide the Fetch API.");
      if (controller.signal.aborted) {
        session.finishedAt = Date.now();
        transitionSearch(session, SEARCH_STATES.CANCELLED, "Search cancelled during validation.");
        return session.getSnapshot();
      }

      transitionSearch(session, SEARCH_STATES.INITIALIZING);
      const configurations = new Map();
      for (const site of sites) {
        let configuration;
        try {
          configuration = validateSiteConfiguration(site, session.username);
        } catch (error) {
          configuration = { error: error instanceof Error ? error.message : "Invalid site configuration." };
        }
        configurations.set(site.name, configuration);
        const result = {
          site,
          username: session.username,
          status: SITE_STATES.PENDING,
          profileUrl: configuration.profileUrl || "",
          detectionUrl: configuration.detectionUrl || "",
          detectionMethod: site?.detectionMethod || "unknown",
          evidence: "",
          detail: configuration.error || "",
          attempts: 0,
          startedAt: null,
          finishedAt: null,
        };
        session.results.set(site.name, result);
        invokeSafely(session.onResult, { ...result }, "Search result");
      }
      if (controller.signal.aborted) {
        session.finishedAt = Date.now();
        transitionSearch(session, SEARCH_STATES.CANCELLED, "Search cancelled during initialization.");
        return session.getSnapshot();
      }

      transitionSearch(session, SEARCH_STATES.SEARCHING);
      let nextIndex = 0;
      const worker = async () => {
        while (!controller.signal.aborted) {
          const index = nextIndex++;
          if (index >= sites.length) return;
          const site = sites[index];
          const result = session.results.get(site.name);
          const configuration = configurations.get(site.name);
          if (configuration.error) {
            updateSite(session, result, SITE_STATES.ERROR, {
              detail: configuration.error,
              attempts: 0,
              finishedAt: Date.now(),
            });
            continue;
          }
          try {
            const outcome = await getSiteOutcome(site, session.username, controller.signal, {
              fetchImpl,
              timeoutMs: safeTimeout,
              maxRetries: safeRetries,
              backoffMs: safeBackoff,
              onAttempt: (attempts) => updateSite(session, result, SITE_STATES.CHECKING, {
                startedAt: result.startedAt || Date.now(),
                attempts,
                detail: "",
              }),
            }, configuration);
            if (outcome.status === SITE_STATES.PENDING && result.status === SITE_STATES.PENDING) continue;
            const terminalStatus = outcome.status;
            const finishedAt = Date.now();
            updateSite(session, result, terminalStatus, {
              profileUrl: outcome.profileUrl || "",
              detectionUrl: outcome.detectionUrl || "",
              evidence: outcome.evidence || "",
              verifiedUsername: outcome.verifiedUsername || "",
              detail: outcome.detail || "",
              attempts: outcome.attempts || 0,
              finishedAt,
            });
          } catch (error) {
            updateSite(session, result, SITE_STATES.ERROR, {
              detail: error instanceof Error ? error.message : "Unexpected site-check failure.",
              finishedAt: Date.now(),
            });
          }
        }
      };

      await Promise.allSettled(Array.from({ length: Math.min(safeConcurrency, sites.length) }, () => worker()));
      session.finishedAt = Date.now();
      if (controller.signal.aborted) {
        transitionSearch(session, SEARCH_STATES.CANCELLED, "Search cancelled; unstarted sites remain pending.");
      } else {
        transitionSearch(session, SEARCH_STATES.COMPLETED);
      }
    } catch (error) {
      session.error = error instanceof Error ? error.message : "Search initialization failed.";
      session.finishedAt = Date.now();
      transitionSearch(session, controller.signal.aborted ? SEARCH_STATES.CANCELLED : SEARCH_STATES.FAILED, session.error);
    }
    return session.getSnapshot();
  }

  return session;
}
