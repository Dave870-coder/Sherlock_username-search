import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  SEARCH_STATES,
  SITE_STATES,
  buildUrl,
  createSearchSession,
  normalizeUsername,
  validateSiteConfiguration,
  validateUsername,
} from "../search-engine.mjs";
import {
  clearSearchHistory,
  createSearchRecord,
  readSearchHistory,
  saveSearchRecord,
} from "../history-store.mjs";
import {
  createExportPayload,
  getVerifiedProfileLinks,
  serializeResultsCsv,
  serializeResultsJson,
} from "../result-export.mjs";

const sites = JSON.parse(await readFile(new URL("../sites.json", import.meta.url), "utf8"));
const github = sites.find((site) => site.name === "GitHub");
const instagram = sites.find((site) => site.name === "Instagram");
const telegram = sites.find((site) => site.name === "Telegram");
const verifiedSites = sites.filter((site) => site.verificationCapability === "official_api_identity");
const apiUser = (login) => ({ login, html_url: `https://github.com/${login}` });

function response(status, body = {}, options = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    redirected: options.redirected ?? false,
    url: options.url || "https://api.github.com/users/sample-user",
    headers: new Headers(options.headers || {}),
    json: async () => body,
  };
}

function createRun(options = {}) {
  return createSearchSession({
    username: "sample-user",
    sites: [github],
    timeoutMs: 100,
    backoffMs: 1,
    ...options,
  });
}

function apiResponse(site, username, status, body, options = {}) {
  const url = validateSiteConfiguration(site, username).detectionUrl;
  return response(status, body, { url, ...options });
}

function apiBody(site, username) {
  switch (site.detectionMethod) {
    case "github_public_users_api":
      return apiUser(username);
    case "gitlab_public_users_api":
      return [{ username }];
    case "codeberg_public_users_api":
      return { login: username };
    case "devto_public_users_api":
      return { username };
    case "bluesky_public_profile_api":
      return { handle: username };
    case "hackernews_firebase_users_api":
      return { id: username };
    case "lichess_public_users_api":
      return { id: username.toLowerCase(), username };
    case "wikipedia_users_api":
      return { query: { users: [{ name: username.replaceAll("_", " ") }] } };
    case "speedrun_public_users_api":
      return { data: { names: { international: username } } };
    default:
      throw new Error(`No API test body for ${site.detectionMethod}`);
  }
}

function createSiteRun(site, username, fetchImpl, options = {}) {
  return createSearchSession({
    username,
    sites: [site],
    timeoutMs: 100,
    backoffMs: 1,
    ...options,
    fetchImpl,
  });
}

function createFakeIndexedDB() {
  const records = new Map();
  let initialized = false;
  const database = {
    objectStoreNames: {
      contains: (name) => initialized && name === "searches",
    },
    createObjectStore() {
      initialized = true;
      return {};
    },
    transaction() {
      let pending = 0;
      let completed = false;
      const transaction = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        error: null,
        schedule(callback) {
          pending += 1;
          queueMicrotask(() => {
            try {
              callback();
            } catch (error) {
              transaction.error = error;
              transaction.onerror?.();
            }
            pending -= 1;
            if (pending === 0 && !completed) {
              completed = true;
              queueMicrotask(() => transaction.oncomplete?.());
            }
          });
        },
      };
      transaction.objectStore = () => ({
        getAll() {
          const request = {};
          transaction.schedule(() => {
            request.result = [...records.values()];
            request.onsuccess?.();
          });
          return request;
        },
        put(record) {
          transaction.schedule(() => records.set(record.id, record));
        },
        delete(id) {
          transaction.schedule(() => records.delete(id));
        },
        clear() {
          transaction.schedule(() => records.clear());
        },
      });
      return transaction;
    },
    close() {},
  };
  return {
    records,
    open() {
      const request = {};
      queueMicrotask(() => {
        request.result = database;
        if (!initialized) request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  };
}

test("registry has 64 unique, structurally valid HTTPS profile and detection URLs", () => {
  assert.equal(sites.length, 64);
  assert.equal(new Set(sites.map((site) => site.name.toLowerCase())).size, 64);
  assert.deepEqual(new Set(sites.map((site) => site.category)), new Set([
    "Social media",
    "Developer platforms",
    "Professional networks",
    "Gaming",
    "Forums",
    "Creative portfolios",
    "Video and music",
    "General communities",
  ]));
  const methods = new Set([
    "github_public_users_api",
    "gitlab_public_users_api",
    "codeberg_public_users_api",
    "devto_public_users_api",
    "bluesky_public_profile_api",
    "hackernews_firebase_users_api",
    "lichess_public_users_api",
    "wikipedia_users_api",
    "speedrun_public_users_api",
    "cors_profile_page_unvalidated",
  ]);
  assert.equal(verifiedSites.length, 9);
  assert.equal(verifiedSites.filter((site) => site.corsCompatibility === "yes").length, 9);
  for (const site of sites) {
    assert.ok(methods.has(site.detectionMethod), `${site.name} uses a registered adapter`);
    assert.ok(["yes", "no", "unknown"].includes(site.corsCompatibility), `${site.name} has an explicit CORS value`);
    assert.ok(site.verificationStatus, `${site.name} has a verification status`);
    assert.ok(site.lastVerificationDate === null || /^\d{4}-\d{2}-\d{2}$/.test(site.lastVerificationDate));
    assert.ok(site.timeoutMs > 0 && site.timeoutMs <= 30000);
    assert.ok(typeof site.verificationLimitations === "string" && site.verificationLimitations.length > 0);
    assert.ok(site.lastTestedDate === null || /^\d{4}-\d{2}-\d{2}$/.test(site.lastTestedDate));
    if (site.verificationStatus === "untested") assert.equal(site.lastVerificationDate, null);
    const urls = validateSiteConfiguration(site, "fixture-user");
    for (const value of Object.values(urls)) {
      assert.equal(new URL(value).protocol, "https:");
      assert.ok(value.includes("fixture-user"));
    }
    if (site.verificationCapability === "profile_probe_only") {
      assert.deepEqual(site.positiveResponseIndicators, []);
      assert.deepEqual(site.negativeResponseIndicators, []);
    } else {
      assert.ok(site.positiveResponseIndicators.length > 0);
      assert.ok(site.negativeResponseIndicators.length > 0);
    }
  }
  assert.equal(sites.filter((site) => site.verificationStatus === "response-signatures-verified").length, 9);
  assert.equal(sites.filter((site) => site.verificationStatus === "untested").length, 55);
  assert.equal(telegram.detectionUrlTemplate, "https://t.me/{username}");
  assert.equal(telegram.profileUrlTemplate, "https://t.me/{username}");
  assert.equal(telegram.verificationCapability, "profile_probe_only");
  assert.equal(telegram.corsCompatibility, "no");
  const incorrectApiProfile = {
    ...sites.find((site) => site.name === "Codeberg"),
    profileUrlTemplate: "https://codeberg.org/users/{username}",
  };
  assert.throws(() => validateSiteConfiguration(incorrectApiProfile, "fixture-user"), /official website and endpoint/);
});
test("username normalization permits supported characters and rejects malformed URL input", () => {
  assert.equal(normalizeUsername("  @user.name_7-test "), "user.name_7-test");
  assert.equal(validateUsername("user.name_7-test"), "user.name_7-test");
  for (const invalid of ["", "has space", "path/name", "query?x", "fragment#x", "back\\slash", "non-ascii-é"]) {
    assert.throws(() => validateUsername(invalid));
  }
  assert.equal(buildUrl("https://example.com/@{username}", "user.name_7-test"), "https://example.com/@user.name_7-test");
});

test("GitHub returns FOUND only when the JSON login matches case-insensitively", async () => {
  const siteStates = [];
  const streamedResults = [];
  let stateAtVerifiedResult;
  let session;
  session = createRun({
    username: "Sample-User",
    onResult: (result) => {
      siteStates.push(result.status);
      streamedResults.push(result);
      if (result.status === SITE_STATES.FOUND) stateAtVerifiedResult = session.state;
    },
    fetchImpl: async (url) => {
      assert.equal(url, "https://api.github.com/users/Sample-User");
      return response(200, apiUser("sample-user"));
    },
  });
  const result = await session.start();
  assert.equal(result.state, SEARCH_STATES.COMPLETED);
  assert.equal(result.results[0].status, SITE_STATES.FOUND);
  assert.equal(result.results[0].verifiedUsername, "sample-user");
  assert.equal(result.results[0].profileUrl, "https://github.com/sample-user");
  assert.deepEqual(siteStates, [SITE_STATES.PENDING, SITE_STATES.CHECKING, SITE_STATES.FOUND]);
  assert.equal(stateAtVerifiedResult, SEARCH_STATES.SEARCHING);
  assert.equal(streamedResults.find(({ status }) => status === SITE_STATES.FOUND).verifiedUsername, "sample-user");
  assert.match(result.results[0].evidence, /exactly matched/);
});

test("the browser Fetch API default is invoked with its required global receiver", async () => {
  const originalFetch = globalThis.fetch;
  let receiver;
  globalThis.fetch = function () {
    receiver = this;
    return Promise.resolve(response(404));
  };
  try {
    const result = await createSearchSession({
      username: "sample-user",
      sites: [github],
      maxRetries: 0,
    }).start();
    assert.equal(result.results[0].status, SITE_STATES.NOT_FOUND);
    assert.equal(receiver, globalThis);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("official API adapters verify exact identities and documented negative signatures", async () => {
  const cases = [
    {
      site: sites.find((entry) => entry.name === "GitLab"),
      username: "fixture-user",
      expectedUsername: "Fixture-User",
      positiveBody: [{ username: "Fixture-User" }],
      negativeStatus: 200,
      negativeBody: [],
    },
    {
      site: sites.find((entry) => entry.name === "Codeberg"),
      username: "fixture-user",
      positiveBody: { login: "Fixture-User" },
      negativeStatus: 404,
      negativeBody: {},
    },
    {
      site: sites.find((entry) => entry.name === "DEV Community"),
      username: "fixture-user",
      positiveBody: { username: "Fixture-User" },
      negativeStatus: 404,
      negativeBody: {},
    },
    {
      site: sites.find((entry) => entry.name === "Bluesky"),
      username: "fixture-user.bsky.social",
      expectedUsername: "Fixture-User.bsky.social",
      positiveBody: { handle: "Fixture-User.bsky.social" },
      negativeStatus: 400,
      negativeBody: { error: "InvalidRequest", message: "Profile not found" },
    },
    {
      site: sites.find((entry) => entry.name === "Hacker News"),
      username: "pg",
      positiveBody: { id: "pg" },
      negativeStatus: 200,
      negativeBody: null,
    },
    {
      site: sites.find((entry) => entry.name === "Lichess"),
      username: "fixture-user",
      positiveBody: { id: "fixture-user", username: "Fixture-User" },
      negativeStatus: 404,
      negativeBody: {},
    },
    {
      site: sites.find((entry) => entry.name === "Wikipedia"),
      username: "Jimbo_Wales",
      expectedUsername: "Jimbo Wales",
      positiveBody: { query: { users: [{ name: "Jimbo Wales" }] } },
      negativeStatus: 200,
      negativeBody: { query: { users: [{ name: "Jimbo Wales", missing: "" }] } },
    },
    {
      site: sites.find((entry) => entry.name === "Speedrun.com"),
      username: "KAMIYA",
      positiveBody: { data: { names: { international: "KAMIYA" } } },
      negativeStatus: 404,
      negativeBody: {},
      positiveOptions: {
        redirected: true,
        url: "https://www.speedrun.com/api/v1/users/xz1oqprj",
      },
    },
  ];

  for (const entry of cases) {
    const positive = createSiteRun(entry.site, entry.username, async () =>
      apiResponse(entry.site, entry.username, 200, entry.positiveBody, entry.positiveOptions),
    );
    const found = (await positive.start()).results[0];
    assert.equal(found.status, SITE_STATES.FOUND, entry.site.name);
    assert.equal(
      found.verifiedUsername,
      entry.expectedUsername ?? entry.positiveBody?.username ?? entry.positiveBody?.login ?? entry.username,
      entry.site.name,
    );
    assert.equal(found.profileUrl, buildUrl(entry.site.profileUrlTemplate, entry.username), entry.site.name);
    assert.match(found.evidence, /exactly matched/, entry.site.name);

    const negative = createSiteRun(entry.site, entry.username, async () =>
      apiResponse(entry.site, entry.username, entry.negativeStatus, entry.negativeBody),
    );
    const notFound = (await negative.start()).results[0];
    assert.equal(notFound.status, SITE_STATES.NOT_FOUND, entry.site.name);
    assert.ok(notFound.evidence, entry.site.name);
  }
});

test("Bluesky only accepts its exact missing-profile error signature", async () => {
  const bluesky = sites.find((site) => site.name === "Bluesky");
  const session = createSiteRun(bluesky, "fixture-user.bsky.social", async () =>
    apiResponse(bluesky, "fixture-user.bsky.social", 400, {
      error: "InvalidRequest",
      message: "Invalid actor",
    }),
  );
  const result = (await session.start()).results[0];
  assert.equal(result.status, SITE_STATES.ERROR);
  assert.match(result.detail, /unrecognized HTTP 400/);
});

test("Bluesky's exact invalid-identifier response is NOT_FOUND, unrelated 400 responses are errors", async () => {
  const bluesky = sites.find((site) => site.name === "Bluesky");
  const username = "fixture-user";
  const invalidIdentifier = createSiteRun(bluesky, username, async () =>
    apiResponse(bluesky, username, 400, {
      error: "InvalidRequest",
      message: `Invalid app.bsky.actor.getProfile params: Invalid AT identifier (got "${username}")`,
    }),
  );
  const result = (await invalidIdentifier.start()).results[0];
  assert.equal(result.status, SITE_STATES.NOT_FOUND);
  assert.match(result.evidence, /invalid AT identifier/);
});

test("platform-specific impossible username syntax returns NOT_FOUND without a request", async () => {
  const github = sites.find((site) => site.name === "GitHub");
  const hackerNews = sites.find((site) => site.name === "Hacker News");
  let githubCalls = 0;
  let hackerNewsCalls = 0;

  const githubResult = await createSiteRun(github, "bsky.app", async () => {
    githubCalls += 1;
    throw new Error("GitHub should not be contacted.");
  }).start();
  const hackerNewsResult = await createSiteRun(hackerNews, "bsky.app", async () => {
    hackerNewsCalls += 1;
    throw new Error("Hacker News should not be contacted.");
  }).start();

  assert.equal(githubResult.results[0].status, SITE_STATES.NOT_FOUND);
  assert.equal(hackerNewsResult.results[0].status, SITE_STATES.NOT_FOUND);
  assert.equal(githubCalls, 0);
  assert.equal(hackerNewsCalls, 0);
  assert.equal(githubResult.results[0].attempts, 0);
  assert.equal(hackerNewsResult.results[0].attempts, 0);
});

test("official API adapters reject redirects outside their configured origin", async () => {
  const codeberg = sites.find((site) => site.name === "Codeberg");
  const redirected = createSiteRun(codeberg, "fixture-user", async () =>
    apiResponse(codeberg, "fixture-user", 200, { login: "fixture-user" }, {
      redirected: true,
      url: "https://example.org/api/v1/users/fixture-user",
    }),
  );
  const result = (await redirected.start()).results[0];
  assert.equal(result.status, SITE_STATES.BLOCKED);
  assert.match(result.detail, /redirected outside the configured official domain/);
});

test("Hacker News user IDs are case-sensitive and API identity mismatches are errors", async () => {
  const hackerNews = sites.find((site) => site.name === "Hacker News");
  const wrongCase = createSiteRun(hackerNews, "Pg", async () =>
    apiResponse(hackerNews, "Pg", 200, { id: "pg" }),
  );
  const wrongUser = (await wrongCase.start()).results[0];
  assert.equal(wrongUser.status, SITE_STATES.ERROR);
  assert.match(wrongUser.detail, /different or malformed username/);

  const gitlab = sites.find((site) => site.name === "GitLab");
  const similarLogin = createSiteRun(gitlab, "fixture-user", async () =>
    apiResponse(gitlab, "fixture-user", 200, [{ username: "fixture-user2" }]),
  );
  assert.equal((await similarLogin.start()).results[0].status, SITE_STATES.ERROR);
});

test("official APIs report permission and rate-limit responses as BLOCKED", async () => {
  const gitlab = sites.find((site) => site.name === "GitLab");
  for (const status of [403, 429]) {
    let attempts = 0;
    const session = createSiteRun(gitlab, "fixture-user", async () => {
      attempts += 1;
      return apiResponse(gitlab, "fixture-user", status, {}, { headers: { "Retry-After": "30" } });
    });
    const result = (await session.start()).results[0];
    assert.equal(result.status, SITE_STATES.BLOCKED);
    assert.equal(result.attempts, 1);
    assert.equal(attempts, 1);
  }
});

test("GitHub does not report a similar but different login as a match", async () => {
  const session = createRun({ fetchImpl: async () => response(200, apiUser("sample-user2")) });
  const result = await session.start();
  assert.equal(result.results[0].status, SITE_STATES.ERROR);
  assert.match(result.results[0].detail, /different login/);
});

test("only the GitHub API's configured 404 signature returns NOT_FOUND", async () => {
  const githubRun = createRun({ fetchImpl: async () => response(404) });
  const genericRun = createRun({ sites: [instagram], fetchImpl: async (url) => response(404, {}, { url }) });
  assert.equal((await githubRun.start()).results[0].status, SITE_STATES.NOT_FOUND);
  assert.equal((await genericRun.start()).results[0].status, SITE_STATES.BLOCKED);
});

test("unverified profile probes report BLOCKED, never inferred FOUND or NOT_FOUND", async () => {
  for (const status of [200, 404]) {
    for (const site of [instagram, telegram]) {
      const session = createRun({
        sites: [site],
        fetchImpl: async (url) => response(status, {}, { url }),
      });
      assert.equal((await session.start()).results[0].status, SITE_STATES.BLOCKED, `${site.name} HTTP ${status}`);
    }
  }
});

test("GitHub profile URLs returned by the API must match the verified account and official domain", async () => {
  const session = createRun({
    fetchImpl: async () => response(200, { login: "sample-user", html_url: "https://example.org/sample-user" }),
  });
  const result = await session.start();
  assert.equal(result.results[0].status, SITE_STATES.ERROR);
  assert.match(result.results[0].detail, /official domain/);
});

test("403 and 429 are BLOCKED and rate limits are not retried", async () => {
  for (const status of [403, 429]) {
    let attempts = 0;
    const session = createRun({
      fetchImpl: async () => {
        attempts += 1;
        return response(status, {}, { headers: { "Retry-After": "30" } });
      },
    });
    const result = await session.start();
    assert.equal(result.results[0].status, SITE_STATES.BLOCKED);
    assert.equal(result.results[0].attempts, 1);
    assert.equal(attempts, 1);
    if (status === 429) assert.match(result.results[0].detail, /Retry-After: 30/);
  }
});

test("a site is counted as attempted as soon as its request starts", async () => {
  let resolveResponse;
  const session = createRun({
    fetchImpl: async () => new Promise((resolve) => { resolveResponse = resolve; }),
  });
  const promise = session.start();
  const checking = session.results.get("GitHub");
  assert.equal(checking.status, SITE_STATES.CHECKING);
  assert.equal(checking.attempts, 1);
  resolveResponse(response(200, apiUser("sample-user")));
  await promise;
});

test("transient 5xx responses get one exponential-backoff retry", async () => {
  let attempts = 0;
  const checkingAttempts = [];
  const session = createRun({
    onResult: ({ status, attempts: count }) => {
      if (status === SITE_STATES.CHECKING) checkingAttempts.push(count);
    },
    fetchImpl: async () => {
      attempts += 1;
      return attempts === 1 ? response(500) : response(200, apiUser("sample-user"));
    },
  });
  const result = await session.start();
  assert.equal(attempts, 2);
  assert.equal(result.results[0].attempts, 2);
  assert.equal(result.results[0].status, SITE_STATES.FOUND);
  assert.deepEqual(checkingAttempts, [1, 2]);
});

test("a persistent server error produces ERROR after the bounded retry", async () => {
  let attempts = 0;
  const session = createRun({ fetchImpl: async () => { attempts += 1; return response(503); } });
  const result = await session.start();
  assert.equal(attempts, 2);
  assert.equal(result.results[0].status, SITE_STATES.ERROR);
});

test("redirects outside the registered domain and unverified 301/302 responses are blocked", async () => {
  const outside = createRun({
    fetchImpl: async () => response(200, apiUser("sample-user"), {
      redirected: true,
      url: "https://example.org/users/sample-user",
    }),
  });
  assert.equal((await outside.start()).results[0].status, SITE_STATES.BLOCKED);
  for (const status of [301, 302]) {
    const redirectStatus = createRun({ fetchImpl: async () => response(status) });
    assert.equal((await redirectStatus.start()).results[0].status, SITE_STATES.BLOCKED);
  }
  const sameDomainPageRedirect = createRun({
    sites: [instagram],
    fetchImpl: async (url) => response(200, {}, {
      redirected: true,
      url: url.replace("www.instagram.com", "instagram.com"),
    }),
  });
  const redirectResult = (await sameDomainPageRedirect.start()).results[0];
  assert.equal(redirectResult.status, SITE_STATES.BLOCKED);
  assert.match(redirectResult.detail, /profile endpoint redirected/);
});

test("CORS and network TypeErrors are BLOCKED rather than NOT_FOUND", async () => {
  const session = createRun({ fetchImpl: async () => { throw new TypeError("Failed to fetch"); } });
  const result = await session.start();
  assert.equal(result.results[0].status, SITE_STATES.BLOCKED);
  assert.match(result.results[0].detail, /CORS restrictions and network failures are indistinguishable/);
});

test("request timeouts become ERROR and use bounded retries", async () => {
  let attempts = 0;
  const session = createRun({
    timeoutMs: 8,
    maxRetries: 0,
    fetchImpl: async (_url, { signal }) => {
      attempts += 1;
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
    },
  });
  const result = await session.start();
  assert.equal(attempts, 1);
  assert.equal(result.results[0].status, SITE_STATES.ERROR);
  assert.match(result.results[0].detail, /timed out/);
});

test("malformed GitHub responses are errors", async () => {
  const missingLogin = createRun({ fetchImpl: async () => response(200, { id: 1 }) });
  const malformedJson = createRun({
    fetchImpl: async () => ({ ...response(200), json: async () => { throw new SyntaxError("bad json"); } }),
  });
  assert.equal((await missingLogin.start()).results[0].status, SITE_STATES.ERROR);
  assert.equal((await malformedJson.start()).results[0].status, SITE_STATES.ERROR);
});

test("bad individual configuration is recorded as ERROR without making a request", async () => {
  let calls = 0;
  const badSite = { ...github, detectionUrlTemplate: "https://attacker.example/{username}" };
  const session = createRun({ sites: [badSite], fetchImpl: async () => { calls += 1; return response(200); } });
  const result = await session.start();
  assert.equal(result.results[0].status, SITE_STATES.ERROR);
  assert.equal(calls, 0);
});

test("one unexpected site failure does not stop later website checks", async () => {
  const requests = [];
  const session = createRun({
    sites: [instagram, sites.find((site) => site.name === "Reddit")],
    fetchImpl: async (url) => {
      requests.push(url);
      if (url.includes("instagram.com")) throw new Error("mock request failure");
      return response(404, {}, { url });
    },
  });
  const result = await session.start();
  assert.equal(requests.length, 2);
  assert.deepEqual(result.results.map((entry) => entry.status), [SITE_STATES.ERROR, SITE_STATES.BLOCKED]);
  assert.match(result.results[0].detail, /mock request failure/);
});

test("all configured sites are attempted once with bounded concurrency", async () => {
  let active = 0;
  let maximum = 0;
  const calls = new Map();
  const session = createRun({
    sites,
    concurrency: 4,
    fetchImpl: async (url) => {
      active += 1;
      maximum = Math.max(maximum, active);
      const count = calls.get(url) || 0;
      calls.set(url, count + 1);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active -= 1;
      const site = sites.find((entry) => buildUrl(entry.detectionUrlTemplate, "sample-user") === url);
      if (!site) throw new Error(`Unexpected detection endpoint: ${url}`);
      const body = site.verificationCapability === "official_api_identity"
        ? apiBody(site, "sample-user")
        : {};
      return response(200, body, { url });
    },
  });
  const result = await session.start();
  assert.equal(result.state, SEARCH_STATES.COMPLETED);
  assert.equal(result.results.length, 64);
  assert.equal(calls.size, 64);
  assert.ok([...calls.values()].every((count) => count === 1));
  assert.ok(maximum <= 4);
  assert.equal(result.results.filter((entry) => entry.status === SITE_STATES.FOUND).length, 9);
  assert.equal(result.results.filter((entry) => entry.status === SITE_STATES.BLOCKED).length, 55);
  assert.equal(result.results.filter((entry) => entry.status === SITE_STATES.ERROR).length, 0);
});

test("cancellation aborts active work and leaves queued results pending", async () => {
  let calls = 0;
  const session = createRun({
    sites: Array.from({ length: 5 }, (_, index) => ({ ...instagram, name: `Site ${index}` })),
    concurrency: 1,
    fetchImpl: async (_url, { signal }) => {
      calls += 1;
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
    },
  });
  const promise = session.start();
  await new Promise((resolve) => setTimeout(resolve, 5));
  session.cancel();
  const result = await promise;
  assert.equal(result.state, SEARCH_STATES.CANCELLED);
  assert.equal(calls, 1);
  assert.ok(result.results.every((entry) => entry.status === SITE_STATES.PENDING));
});

test("repeated searches have independent result sets and valid state transitions", async () => {
  const firstStates = [];
  const first = createRun({
    onState: ({ state }) => firstStates.push(state),
    fetchImpl: async () => response(200, apiUser("sample-user")),
  });
  const firstResult = await first.start();
  const second = createRun({ fetchImpl: async () => response(404) });
  const secondResult = await second.start();
  assert.deepEqual(firstStates, [
    SEARCH_STATES.VALIDATING,
    SEARCH_STATES.INITIALIZING,
    SEARCH_STATES.SEARCHING,
    SEARCH_STATES.COMPLETED,
  ]);
  assert.equal(firstResult.results[0].status, SITE_STATES.FOUND);
  assert.equal(secondResult.results[0].status, SITE_STATES.NOT_FOUND);
  assert.notEqual(first.id, second.id);
});

test("simultaneous search sessions keep username requests and results isolated", async () => {
  const requestedUrls = [];
  const first = createRun({
    username: "first-user",
    fetchImpl: async (url) => {
      requestedUrls.push(url);
      return response(200, apiUser("first-user"));
    },
  });
  const second = createRun({
    username: "second-user",
    fetchImpl: async (url) => {
      requestedUrls.push(url);
      return response(200, apiUser("second-user"));
    },
  });
  const [firstResult, secondResult] = await Promise.all([first.start(), second.start()]);
  assert.notEqual(first.id, second.id);
  assert.deepEqual(requestedUrls.sort(), [
    "https://api.github.com/users/first-user",
    "https://api.github.com/users/second-user",
  ]);
  assert.equal(firstResult.results[0].verifiedUsername, "first-user");
  assert.equal(secondResult.results[0].verifiedUsername, "second-user");
});

test("invalid search input fails validation before attempting requests", async () => {
  let attempts = 0;
  const states = [];
  const session = createRun({
    username: "bad/name",
    onState: ({ state }) => states.push(state),
    fetchImpl: async () => { attempts += 1; return response(200, apiUser("sample-user")); },
  });
  const result = await session.start();
  assert.equal(result.state, SEARCH_STATES.FAILED);
  assert.equal(attempts, 0);
  assert.deepEqual(states, [SEARCH_STATES.VALIDATING, SEARCH_STATES.FAILED]);
});

test("IndexedDB history persists recent complete and cancelled searches and can be cleared", async () => {
  const indexedDB = createFakeIndexedDB();
  for (let index = 0; index < 9; index += 1) {
    const startedAt = 100 + index;
    const record = {
      id: `history-${index}`,
      username: `user-${index}`,
      state: index % 2 ? SEARCH_STATES.CANCELLED : SEARCH_STATES.COMPLETED,
      startedAt,
      finishedAt: startedAt + 500,
      results: [{
        site: { name: "GitHub", category: "Developer platforms", domain: "github.com" },
        username: `user-${index}`,
        verifiedUsername: `user-${index}`,
        status: SITE_STATES.FOUND,
        profileUrl: `https://github.com/user-${index}`,
        detectionMethod: "github_public_users_api",
        evidence: "API identity matched",
        attempts: 1,
        startedAt: startedAt + 10,
        finishedAt: startedAt + 20,
      }],
    };
    await saveSearchRecord(record, indexedDB);
  }
  const saved = await readSearchHistory(indexedDB);
  assert.equal(saved.length, 8);
  assert.equal(saved[0].id, "history-8");
  assert.equal(saved[0].results[0].verifiedUsername, "user-8");
  assert.equal(saved[0].results[0].domain, "github.com");
  await clearSearchHistory(indexedDB);
  assert.deepEqual(await readSearchHistory(indexedDB), []);
});

test("IndexedDB unavailability and invalid history snapshots are explicit errors", async () => {
  await assert.rejects(readSearchHistory(null), /IndexedDB is unavailable/);
  assert.throws(() => createSearchRecord({
    id: "unfinished",
    username: "user",
    state: SEARCH_STATES.SEARCHING,
    startedAt: 1,
    finishedAt: null,
    results: [],
  }), /completed or cancelled/);
});

test("result exports include accurate states, safe links, timing, and CSV-safe cells", () => {
  const snapshot = {
    id: "export-fixture",
    username: "-user",
    state: SEARCH_STATES.COMPLETED,
    startedAt: 1000,
    finishedAt: 1500,
    results: [
      {
        site: { name: "GitHub", category: "Developer platforms", domain: "github.com" },
        username: "-user",
        verifiedUsername: "user",
        status: SITE_STATES.FOUND,
        profileUrl: "https://github.com/user",
        detectionMethod: "github_public_users_api",
        evidence: 'Identity matched, "confirmed"\nverified',
        detail: "",
        attempts: 1,
        startedAt: 1100,
        finishedAt: 1300,
      },
      {
        site: { name: "Unsafe", category: "Test", domain: "example.com" },
        username: "-user",
        verifiedUsername: "user",
        status: SITE_STATES.FOUND,
        profileUrl: "https://attacker.example/profile",
        detectionMethod: "fixture",
        attempts: 1,
      },
    ],
  };
  assert.deepEqual(getVerifiedProfileLinks(snapshot), ["https://github.com/user"]);
  const payload = createExportPayload(snapshot, { historical: true });
  assert.equal(payload.search.historical, true);
  assert.equal(payload.results[0].responseTimeMs, 200);
  assert.equal(payload.results[1].profileUrl, "");
  const json = JSON.parse(serializeResultsJson(snapshot, { historical: true }));
  assert.equal(json.search.username, "-user");
  const csv = serializeResultsCsv(snapshot);
  assert.ok(csv.includes("\"'-user\""));
  assert.ok(csv.includes("\"Identity matched, \"\"confirmed\"\"\nverified\""));
});
