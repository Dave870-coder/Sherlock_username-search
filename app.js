"use strict";

const USERNAME_PATTERN = /^[a-z0-9_.-]{3,30}$/i;
const HISTORY_KEY = "sherlockfree-history";

const elements = {
  form: document.getElementById("searchForm"),
  username: document.getElementById("usernameInput"),
  ownershipConsent: document.getElementById("ownershipConsent"),
  searchButton: document.getElementById("searchBtn"),
  platformControls: document.getElementById("platformControls"),
  platformList: document.getElementById("platformList"),
  selectedSiteCount: document.getElementById("selectedSiteCount"),
  platformFilter: document.getElementById("platformFilter"),
  selectAllSites: document.getElementById("selectAllSites"),
  clearAllSites: document.getElementById("clearAllSites"),
  searchError: document.getElementById("searchError"),
  history: document.getElementById("historyContainer"),
  resultsSection: document.getElementById("resultsSection"),
  resultsHeading: document.getElementById("resultsHeading"),
  resultsUsername: document.getElementById("resultsUsername"),
  newSearchButton: document.getElementById("newSearchBtn"),
  resultScope: document.getElementById("resultScope"),
  resultsGrid: document.getElementById("resultsGrid"),
  sitesListed: document.getElementById("sitesListed"),
  foundCount: document.getElementById("foundCount"),
  notFoundCount: document.getElementById("notFoundCount"),
  manualCount: document.getElementById("manualCount"),
  progressPanel: document.getElementById("progressPanel"),
  progressLabel: document.getElementById("progressLabel"),
  progressPercent: document.getElementById("progressPercent"),
  progressTrack: document.getElementById("progressTrack"),
  progressBar: document.getElementById("progressBar"),
  matchSummary: document.getElementById("matchSummary"),
  copyButton: document.getElementById("copyBtn"),
  exportButton: document.getElementById("exportBtn"),
  actionMessage: document.getElementById("actionMessage"),
};

let sites = [];
let currentResults = [];
let activeFilter = "ALL";
let currentUsername = "";

function getHistory() {
  try {
    const stored = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    return Array.isArray(stored) ? stored.filter((name) => typeof name === "string").slice(0, 5) : [];
  } catch (error) {
    console.warn("Could not read recent searches from local storage.", error);
    return [];
  }
}

function saveHistory(username) {
  const history = [username, ...getHistory().filter((item) => item.toLowerCase() !== username.toLowerCase())].slice(0, 5);
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
  } catch (error) {
    console.warn("Could not save recent searches to local storage.", error);
  }
  renderHistory();
}

function renderHistory() {
  elements.history.replaceChildren();
  const history = getHistory();
  if (history.length === 0) return;

  const label = document.createElement("span");
  label.className = "history-label";
  label.textContent = "Recent:";
  elements.history.append(label);

  for (const username of history) {
    const chip = document.createElement("button");
    chip.className = "history-chip";
    chip.type = "button";
    chip.textContent = `@${username}`;
    chip.addEventListener("click", () => {
      elements.username.value = username;
      elements.form.requestSubmit();
    });
    elements.history.append(chip);
  }
}

function updateSelectedSiteCount() {
  const checkboxes = elements.platformList.querySelectorAll('input[type="checkbox"]');
  const selected = [...checkboxes].filter((checkbox) => checkbox.checked).length;
  elements.selectedSiteCount.textContent = `${selected} of ${checkboxes.length} selected`;
}

function renderPlatformOptions() {
  const fragment = document.createDocumentFragment();
  for (const site of sites) {
    const label = document.createElement("label");
    label.className = "platform-option";
    label.dataset.platformName = site.name.toLowerCase();

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = site.name;
    checkbox.checked = true;
    checkbox.addEventListener("change", updateSelectedSiteCount);

    const name = document.createElement("span");
    name.textContent = site.name;
    label.append(checkbox, name);
    fragment.append(label);
  }

  const empty = document.createElement("p");
  empty.className = "platform-empty";
  empty.textContent = "No platforms match this filter.";
  empty.hidden = true;
  fragment.append(empty);
  elements.platformList.replaceChildren(fragment);
  updateSelectedSiteCount();
}

function filterPlatformOptions() {
  const query = elements.platformFilter.value.trim().toLowerCase();
  const options = elements.platformList.querySelectorAll(".platform-option");
  let visibleCount = 0;
  for (const option of options) {
    option.hidden = !option.dataset.platformName.includes(query);
    if (!option.hidden) visibleCount += 1;
  }
  elements.platformList.querySelector(".platform-empty").hidden = visibleCount > 0;
}

function isValidSitesList(value) {
  return Array.isArray(value) && value.length === 64 && value.every((site) =>
    site &&
    typeof site.name === "string" &&
    typeof site.url === "string" &&
    site.url.includes("{username}") &&
    typeof site.icon === "string" &&
    /^#[\da-f]{6}$/i.test(site.color)
  ) && value.some((site) => site.name === "GitHub");
}

async function loadSites() {
  try {
    const response = await fetch("./sites.json", { cache: "no-cache" });
    if (!response.ok) {
      throw new Error(`Could not load sites.json (${response.status} ${response.statusText}).`);
    }

    const data = await response.json();
    if (!isValidSitesList(data)) {
      throw new Error("sites.json must contain 64 valid site entries.");
    }

    sites = data;
    renderPlatformOptions();
    elements.platformControls.disabled = false;
    elements.searchButton.disabled = false;
    elements.searchButton.querySelector("span:last-child").textContent = "Search profiles";
  } catch (error) {
    console.error("Failed to load the site list.", error);
    elements.searchButton.disabled = true;
    elements.searchError.textContent = "The site list could not be loaded. Run this project from a local web server and reload.";
  }
}

function createProfileUrl(site, username) {
  return site.url.replaceAll("{username}", encodeURIComponent(username));
}

function createSiteSearchUrl(result) {
  const domain = new URL(result.url).hostname.replace(/^www\./, "");
  const query = `site:${domain} "${result.username}"`;
  return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
}

async function checkSite(site, username) {
  const url = createProfileUrl(site, username);
  if (site.name !== "GitHub") {
    return { ...site, username, url, status: "CHECK_MANUALLY", note: "Open profile to verify" };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(`https://api.github.com/users/${encodeURIComponent(username)}`, {
      headers: { Accept: "application/vnd.github+json" },
      signal: controller.signal,
    });
    if (response.status === 200) {
      let profile;
      try {
        profile = await response.json();
      } catch (error) {
        console.error("GitHub returned an unreadable profile response.", error);
        return { ...site, username, url, status: "CHECK_MANUALLY", note: "GitHub response could not be verified; open profile" };
      }

      if (!profile || typeof profile.login !== "string") {
        return { ...site, username, url, status: "CHECK_MANUALLY", note: "GitHub response was incomplete; open profile" };
      }
      if (profile.login.toLowerCase() !== username.toLowerCase()) {
        return { ...site, username, url, status: "CHECK_MANUALLY", note: "GitHub returned a different username; verify profile" };
      }
      return { ...site, username, url, status: "FOUND", note: "GitHub public API" };
    }
    if (response.status === 404) return { ...site, username, url, status: "NOT_FOUND", note: "GitHub public API" };
    if (response.status === 403 || response.status === 429) {
      const rateLimited = response.status === 429 || response.headers.get("x-ratelimit-remaining") === "0";
      const note = rateLimited
        ? "GitHub rate limit reached; try again later"
        : "GitHub denied the lookup; open profile to verify";
      return { ...site, username, url, status: "CHECK_MANUALLY", note };
    }
    return { ...site, username, url, status: "CHECK_MANUALLY", note: `GitHub returned HTTP ${response.status}; open profile to verify` };
  } catch (error) {
    if (error.name === "AbortError") {
      return { ...site, username, url, status: "CHECK_MANUALLY", note: "GitHub check timed out; open profile to verify" };
    }
    console.warn(`Could not check the GitHub profile for ${username}.`, error);
    return { ...site, username, url, status: "CHECK_MANUALLY", note: "GitHub network error; open profile to verify" };
  } finally {
    clearTimeout(timeoutId);
  }
}

function statusLabel(status) {
  if (status === "FOUND") return "FOUND";
  if (status === "NOT_FOUND") return "NOT FOUND";
  if (status === "CHECKING") return "CHECKING";
  return "CHECK MANUALLY";
}

function statusClass(status) {
  if (status === "FOUND") return "status-found";
  if (status === "NOT_FOUND") return "status-not-found";
  if (status === "CHECKING") return "status-checking";
  return "status-manual";
}

function renderCard(result) {
  const card = document.createElement("article");
  card.className = "site-card";
  card.dataset.status = result.status;

  const top = document.createElement("div");
  top.className = "site-card-top";

  const identity = document.createElement("div");
  identity.className = "site-identity";

  const icon = document.createElement("span");
  icon.className = "site-icon";
  icon.style.backgroundColor = result.color;
  icon.textContent = result.icon;
  icon.setAttribute("aria-hidden", "true");

  const info = document.createElement("div");
  info.className = "site-info";
  const name = document.createElement("h3");
  name.className = "site-name";
  name.textContent = result.name;
  const url = document.createElement("a");
  url.className = "site-url";
  url.href = result.url;
  url.target = "_blank";
  url.rel = "noopener noreferrer";
  url.textContent = result.url.replace(/^https?:\/\//, "");
  url.title = result.url;
  info.append(name, url);
  identity.append(icon, info);

  const badge = document.createElement("span");
  badge.className = `status-badge ${statusClass(result.status)}`;
  badge.textContent = statusLabel(result.status);
  top.append(identity, badge);

  const bottom = document.createElement("div");
  bottom.className = "site-card-bottom";
  const note = document.createElement("span");
  note.className = "site-note";
  note.textContent = result.verificationSource === "manual" ? "Marked by you after checking" : result.note;
  const visit = document.createElement("a");
  visit.className = "visit-link";
  visit.href = result.url;
  visit.target = "_blank";
  visit.rel = "noopener noreferrer";
  visit.textContent = "Visit ↗";
  const siteSearch = document.createElement("a");
  siteSearch.className = "search-link";
  siteSearch.href = createSiteSearchUrl(result);
  siteSearch.target = "_blank";
  siteSearch.rel = "noopener noreferrer";
  siteSearch.textContent = "Search web ↗";
  siteSearch.title = `Search the web for @${result.username} on ${new URL(result.url).hostname}`;
  const actions = document.createElement("div");
  actions.className = "site-actions";
  actions.append(visit, siteSearch);
  bottom.append(note, actions);

  card.append(top, bottom);
  if (result.status === "CHECK_MANUALLY" || result.verificationSource === "manual") {
    const verification = document.createElement("div");
    verification.className = "manual-verification";
    const label = document.createElement("span");
    label.className = "manual-verification-label";
    label.textContent = "Your result:";

    const markFound = document.createElement("button");
    markFound.className = "manual-choice";
    markFound.type = "button";
    markFound.textContent = "Found";
    markFound.setAttribute("aria-pressed", String(result.verificationSource === "manual" && result.status === "FOUND"));
    markFound.addEventListener("click", () => setManualResult(result.name, "FOUND"));

    const markNotFound = document.createElement("button");
    markNotFound.className = "manual-choice";
    markNotFound.type = "button";
    markNotFound.textContent = "Not found";
    markNotFound.setAttribute("aria-pressed", String(result.verificationSource === "manual" && result.status === "NOT_FOUND"));
    markNotFound.addEventListener("click", () => setManualResult(result.name, "NOT_FOUND"));

    verification.append(label, markFound, markNotFound);
    if (result.verificationSource === "manual") {
      const reset = document.createElement("button");
      reset.className = "manual-reset";
      reset.type = "button";
      reset.textContent = "Reset";
      reset.setAttribute("aria-label", `Reset ${result.name} to manual verification`);
      reset.addEventListener("click", () => setManualResult(result.name, "CHECK_MANUALLY"));
      verification.append(reset);
    }
    card.append(verification);
  }
  return card;
}

function visibleResults() {
  return activeFilter === "ALL" ? currentResults : currentResults.filter((result) => result.status === activeFilter);
}

function renderResults() {
  renderMatchSummary();
  elements.resultsGrid.replaceChildren();
  const results = visibleResults();
  if (results.length === 0 && currentResults.length > 0) {
    const empty = document.createElement("p");
    empty.className = "empty-results";
    empty.textContent = "No profiles match this filter.";
    elements.resultsGrid.append(empty);
    return;
  }
  for (const result of results) elements.resultsGrid.append(renderCard(result));
}

function renderMatchSummary() {
  elements.matchSummary.replaceChildren();
  const matches = currentResults.filter((result) => result.status === "FOUND");
  const notFound = currentResults.filter((result) => result.status === "NOT_FOUND");

  function appendResultGroup(results, status) {
    if (results.length === 0) return;

    const group = document.createElement("div");
    group.className = "match-group";
    const label = document.createElement("strong");
    label.className = "match-summary-label";
    const labelText = status === "FOUND" ? "Found" : "Not found";
    label.textContent = `${labelText} on ${results.length} ${results.length === 1 ? "site" : "sites"}:`;
    const list = document.createElement("ul");
    list.className = "match-list";

    for (const [index, result] of results.entries()) {
      const item = document.createElement("li");
      item.className = "match-item";
      const number = document.createElement("span");
      number.className = "match-number";
      number.textContent = String(index + 1);
      const link = document.createElement("a");
      link.className = "match-link";
      link.href = result.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = result.name;
      link.title = result.verificationSource === "manual"
        ? `Marked ${labelText.toLowerCase()} after manual verification`
        : "Verified by the GitHub public API";
      item.append(number, link);
      list.append(item);
    }

    group.append(label, list);
    elements.matchSummary.append(group);
  }

  appendResultGroup(matches, "FOUND");
  appendResultGroup(notFound, "NOT_FOUND");
  if (matches.length > 0 || notFound.length > 0) {
    return;
  }

  const message = document.createElement("p");
  message.className = "match-summary-message";
  const githubResult = currentResults.find((result) => result.name === "GitHub");
  if (!githubResult) {
    message.textContent = "No automatic check was run. Use each card's Search web or Visit link, then mark the result manually.";
  } else if (githubResult.status === "CHECKING") {
    message.textContent = "Checking GitHub. Other platforms are not automatically verified.";
  } else if (githubResult.status === "NOT_FOUND") {
    message.textContent = "No public GitHub profile matched. Other platforms were not checked automatically.";
  } else {
    message.textContent = `No confirmed matches. ${githubResult.note}. Other platforms were not checked automatically.`;
  }
  elements.matchSummary.append(message);
}

function setManualResult(siteName, status) {
  const result = currentResults.find((item) => item.name === siteName);
  if (!result || (result.status !== "CHECK_MANUALLY" && result.verificationSource !== "manual")) return;

  if (status === "CHECK_MANUALLY") {
    result.status = "CHECK_MANUALLY";
    result.note = "Open profile to verify";
    delete result.verificationSource;
  } else {
    result.status = status;
    result.note = "Marked by you after checking";
    result.verificationSource = "manual";
  }

  updateStats();
  renderResults();
}

function updateStats() {
  const githubResult = currentResults.find((result) => result.name === "GitHub");
  const isChecking = githubResult?.status === "CHECKING";
  elements.sitesListed.textContent = String(currentResults.length);
  elements.foundCount.textContent = String(currentResults.filter((result) => result.status === "FOUND").length);
  elements.notFoundCount.textContent = String(currentResults.filter((result) => result.status === "NOT_FOUND").length);
  elements.manualCount.textContent = String(currentResults.filter((result) => result.status === "CHECK_MANUALLY").length);
  elements.progressPanel.hidden = !githubResult;
  const percent = !githubResult ? 0 : isChecking ? 0 : 100;
  elements.progressBar.style.width = `${percent}%`;
  elements.progressPercent.textContent = githubResult ? `${percent}%` : "—";
  elements.progressTrack.setAttribute("aria-valuemax", githubResult ? "1" : "0");
  elements.progressTrack.setAttribute("aria-valuenow", isChecking ? "0" : githubResult ? "1" : "0");
  elements.progressLabel.textContent = isChecking
    ? `Checking GitHub for @${currentUsername}…`
    : "GitHub automatic check finished";
  updateFilterCounts();
  elements.copyButton.disabled = !currentResults.some((result) => result.status === "FOUND");
  elements.exportButton.disabled = currentResults.length === 0 || currentResults.some((result) => result.status === "CHECKING");
}

function updateFilterCounts() {
  const counts = {
    ALL: currentResults.length,
    FOUND: currentResults.filter((result) => result.status === "FOUND").length,
    NOT_FOUND: currentResults.filter((result) => result.status === "NOT_FOUND").length,
    CHECK_MANUALLY: currentResults.filter((result) => result.status === "CHECK_MANUALLY").length,
  };
  const labels = {
    ALL: "All",
    FOUND: "Found",
    NOT_FOUND: "Not Found",
    CHECK_MANUALLY: "Check Manually",
  };

  document.querySelectorAll(".filter-btn").forEach((button) => {
    const filter = button.dataset.filter;
    button.textContent = `${labels[filter]} (${counts[filter]})`;
  });
}

async function runSearch() {
  const username = elements.username.value.trim();
  elements.searchError.textContent = "";
  elements.actionMessage.textContent = "";

  if (!USERNAME_PATTERN.test(username)) {
    elements.searchError.textContent = "Use 3–30 characters: letters, numbers, underscores, periods, or hyphens.";
    elements.username.focus();
    return;
  }
  if (!elements.ownershipConsent.checked || elements.ownershipConsent.dataset.username !== username) {
    elements.searchError.textContent = "Confirm that you own or are authorized to check this username.";
    elements.ownershipConsent.focus();
    return;
  }
  if (sites.length === 0) {
    elements.searchError.textContent = "The site list is unavailable. Please reload the page and try again.";
    return;
  }

  const selectedNames = new Set(
    [...elements.platformList.querySelectorAll('input[type="checkbox"]:checked')].map((checkbox) => checkbox.value)
  );
  const selectedSites = sites.filter((site) => selectedNames.has(site.name));
  if (selectedSites.length === 0) {
    elements.searchError.textContent = "Select at least one platform to search.";
    return;
  }
  const githubIndex = selectedSites.findIndex((site) => site.name === "GitHub");

  currentUsername = username;
  elements.resultsUsername.textContent = `@${username}`;
  elements.resultScope.textContent = githubIndex === -1
    ? "No selected platform has an automatic check. Open a profile or use Search web, then mark your result."
    : "GitHub is the only site checked automatically. Check other profiles with Visit or Search web, then mark your result.";
  activeFilter = "ALL";
  document.querySelectorAll(".filter-btn").forEach((button) => {
    const selected = button.dataset.filter === activeFilter;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  saveHistory(username);
  elements.resultsSection.hidden = false;
  elements.searchButton.disabled = true;
  elements.searchButton.querySelector("span:last-child").textContent = "Searching…";
  elements.platformControls.disabled = true;
  elements.resultsSection.setAttribute("aria-busy", "true");
  currentResults = [];
  try {
    currentResults = selectedSites.map((site, index) => {
      const url = createProfileUrl(site, username);
      if (index === githubIndex) {
        return { ...site, username, url, status: "CHECKING", note: "Checking official API…" };
      }
      return { ...site, username, url, status: "CHECK_MANUALLY", note: "Open profile to verify" };
    });
    updateStats();
    renderResults();
    elements.resultsHeading.focus({ preventScroll: true });
    elements.resultsHeading.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      block: "start",
    });
    if (githubIndex !== -1) {
      currentResults[githubIndex] = await checkSite(selectedSites[githubIndex], username);
    }
    updateStats();
    renderResults();
  } catch (error) {
    console.error("The username search did not complete.", error);
    const pendingIndex = currentResults.findIndex((result) => result.status === "CHECKING");
    if (pendingIndex !== -1) {
      currentResults[pendingIndex] = {
        ...currentResults[pendingIndex],
        status: "CHECK_MANUALLY",
        note: "Search failed unexpectedly; open profile to verify",
      };
    }
    updateStats();
    renderResults();
    elements.actionMessage.textContent = "The automatic check failed; profile links are still available.";
  } finally {
    elements.resultsSection.setAttribute("aria-busy", "false");
    elements.searchButton.disabled = false;
    elements.platformControls.disabled = false;
    elements.searchButton.querySelector("span:last-child").textContent = "Search profiles";
  }
}

function downloadResults() {
  const githubSelected = currentResults.some((result) => result.name === "GitHub");
  const entries = currentResults.filter((result) =>
    result.status === "FOUND" || result.status === "CHECK_MANUALLY"
  );
  const content = [
    `SherlockFree results for @${currentUsername}`,
    githubSelected
      ? "Only GitHub is checked automatically; manually verify other profile links."
      : "No automatic checks were run; manually verify profile links.",
    "",
    ...entries.map((result) => `[${statusLabel(result.status)}] ${result.name}: ${result.url}`),
    "",
  ].join("\n");
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = `${currentUsername}_results.txt`;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

async function copyFoundLinks() {
  const links = currentResults.filter((result) => result.status === "FOUND").map((result) => result.url);
  try {
    await navigator.clipboard.writeText(links.join("\n"));
    elements.actionMessage.textContent = `Copied ${links.length} found link${links.length === 1 ? "" : "s"}.`;
  } catch (error) {
    console.error("Could not copy found links.", error);
    elements.actionMessage.textContent = "Clipboard access failed. Try opening this page over HTTPS or localhost.";
  }
}

elements.form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!elements.searchButton.disabled) void runSearch();
});

elements.newSearchButton.addEventListener("click", () => {
  elements.username.focus({ preventScroll: true });
  elements.username.scrollIntoView({
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    block: "center",
  });
});

elements.username.addEventListener("input", () => {
  if (elements.ownershipConsent.checked && elements.ownershipConsent.dataset.username !== elements.username.value.trim()) {
    elements.ownershipConsent.checked = false;
    delete elements.ownershipConsent.dataset.username;
  }
});

elements.ownershipConsent.addEventListener("change", () => {
  if (elements.ownershipConsent.checked) {
    elements.ownershipConsent.dataset.username = elements.username.value.trim();
  } else {
    delete elements.ownershipConsent.dataset.username;
  }
});

elements.platformFilter.addEventListener("input", filterPlatformOptions);
elements.selectAllSites.addEventListener("click", () => {
  elements.platformList.querySelectorAll('input[type="checkbox"]').forEach((checkbox) => {
    checkbox.checked = true;
  });
  updateSelectedSiteCount();
});
elements.clearAllSites.addEventListener("click", () => {
  elements.platformList.querySelectorAll('input[type="checkbox"]').forEach((checkbox) => {
    checkbox.checked = false;
  });
  updateSelectedSiteCount();
});

document.querySelectorAll(".filter-btn").forEach((button) => {
  button.addEventListener("click", () => {
    activeFilter = button.dataset.filter;
    document.querySelectorAll(".filter-btn").forEach((filterButton) => {
      const selected = filterButton === button;
      filterButton.classList.toggle("active", selected);
      filterButton.setAttribute("aria-pressed", String(selected));
    });
    renderResults();
  });
});

elements.copyButton.addEventListener("click", () => void copyFoundLinks());
elements.exportButton.addEventListener("click", downloadResults);

renderHistory();
void loadSites();
