import {
  createSearchSession,
  normalizeUsername,
  validateUsername,
} from "./search-engine.mjs";
import {
  clearSearchHistory,
  readSearchHistory,
  saveSearchRecord,
} from "./history-store.mjs";
import {
  getVerifiedProfileLinks,
  serializeResultsCsv,
  serializeResultsJson,
} from "./result-export.mjs";

const EXPECTED_SITE_COUNT = 64;
const FEEDBACK_EMAIL = "airfrostunlimitedsoftwareg@gmail.com";
const FILTER_PREFERENCES_KEY = "sherlockfree-filter-preferences";
const historyChannel = typeof BroadcastChannel === "function"
  ? new BroadcastChannel("sherlockfree-history")
  : null;

const elements = {
  form: document.getElementById("searchForm"),
  username: document.getElementById("usernameInput"),
  consent: document.getElementById("ownershipConsent"),
  searchButton: document.getElementById("searchBtn"),
  cancelButton: document.getElementById("cancelBtn"),
  sitesLoaded: document.getElementById("sitesLoaded"),
  searchError: document.getElementById("searchError"),
  searchState: document.getElementById("searchState"),
  liveSearchStatus: document.getElementById("liveSearchStatus"),
  dashboard: document.getElementById("dashboard"),
  totalCount: document.getElementById("totalCount"),
  checkedCount: document.getElementById("checkedCount"),
  checkingCount: document.getElementById("checkingCount"),
  foundCount: document.getElementById("foundCount"),
  notFoundCount: document.getElementById("notFoundCount"),
  blockedCount: document.getElementById("blockedCount"),
  errorCount: document.getElementById("errorCount"),
  pendingCount: document.getElementById("pendingCount"),
  durationCount: document.getElementById("durationCount"),
  progressLabel: document.getElementById("progressLabel"),
  progressPercent: document.getElementById("progressPercent"),
  progressBar: document.getElementById("progressBar"),
  resultsUsername: document.getElementById("resultsUsername"),
  resultsTitle: document.getElementById("results-title"),
  resultMessage: document.getElementById("resultMessage"),
  verifiedProfiles: document.getElementById("verifiedProfiles"),
  verifiedProfilesTitle: document.getElementById("verifiedProfilesTitle"),
  verifiedProfilesCount: document.getElementById("verifiedProfilesCount"),
  verifiedProfilesNote: document.getElementById("verifiedProfilesNote"),
  verifiedProfilesList: document.getElementById("verifiedProfilesList"),
  resultsGrid: document.getElementById("resultsGrid"),
  siteSearch: document.getElementById("siteSearchInput"),
  categoryFilter: document.getElementById("categoryFilter"),
  statusFilter: document.getElementById("statusFilter"),
  preferencesStatus: document.getElementById("preferencesStatus"),
  siteListSummary: document.getElementById("siteListSummary"),
  copyFoundLinksButton: document.getElementById("copyFoundLinksBtn"),
  exportCsvButton: document.getElementById("exportCsvBtn"),
  exportJsonButton: document.getElementById("exportJsonBtn"),
  resultsActionStatus: document.getElementById("resultsActionStatus"),
  historyList: document.getElementById("historyList"),
  historyStatus: document.getElementById("historyStatus"),
  clearHistoryButton: document.getElementById("clearHistoryBtn"),
  feedbackForm: document.getElementById("feedbackForm"),
  feedbackName: document.getElementById("feedbackName"),
  feedbackEmail: document.getElementById("feedbackEmail"),
  feedbackTopic: document.getElementById("feedbackTopic"),
  feedbackMessage: document.getElementById("feedbackMessage"),
  feedbackStatus: document.getElementById("feedbackStatus"),
  feedbackEmailLink: document.getElementById("feedbackEmailLink"),
  feedbackMailtoLink: document.getElementById("feedbackMailtoLink"),
};

let sites = [];
let activeSession = null;
let displayedSession = null;
let historyRecords = [];
let historySavePending = false;
let submitSequence = 0;
let durationTimer = null;
let scheduledRenderFrame = null;
let scheduledRenderSession = null;

function cancelScheduledRender() {
  if (scheduledRenderFrame !== null) cancelAnimationFrame(scheduledRenderFrame);
  scheduledRenderFrame = null;
  scheduledRenderSession = null;
}

function scheduleSessionRender(session) {
  scheduledRenderSession = session;
  if (scheduledRenderFrame !== null) return;
  scheduledRenderFrame = requestAnimationFrame(() => {
    scheduledRenderFrame = null;
    const queuedSession = scheduledRenderSession;
    scheduledRenderSession = null;
    if (!queuedSession || activeSession?.id !== queuedSession.id) return;
    renderDashboard(queuedSession);
    renderResults(queuedSession.results);
  });
}

function isValidRegistry(value) {
  if (!Array.isArray(value) || value.length !== EXPECTED_SITE_COUNT) {
    throw new Error(`The website registry must contain exactly ${EXPECTED_SITE_COUNT} entries.`);
  }
  const names = value.map((site) => typeof site?.name === "string" ? site.name.toLowerCase() : "");
  if (names.some((name) => typeof name !== "string" || !name) || new Set(names).size !== EXPECTED_SITE_COUNT) {
    throw new Error("The website registry contains a missing or duplicate name.");
  }
  return value;
}

function setUiState(state) {
  elements.searchState.textContent = state;
  elements.searchState.dataset.state = state.toLowerCase();
  elements.dashboard.setAttribute(
    "aria-busy",
    String(["VALIDATING", "INITIALIZING", "SEARCHING"].includes(state)),
  );
}

function createPendingResults() {
  return new Map(sites.map((site) => [site.name, {
    site,
    username: "",
    status: "PENDING",
    profileUrl: "",
    detectionMethod: site.detectionMethod,
    evidence: "",
    detail: "",
  }]));
}

function configureCategoryFilter() {
  const options = [new Option("All categories", "ALL")];
  for (const category of [...new Set(sites.map((site) => site.category))].sort()) {
    options.push(new Option(category, category));
  }
  elements.categoryFilter.replaceChildren(...options);
}

function loadFilterPreferences() {
  try {
    const saved = window.localStorage.getItem(FILTER_PREFERENCES_KEY);
    if (!saved) return;
    const preferences = JSON.parse(saved);
    if (typeof preferences.siteSearch === "string") {
      elements.siteSearch.value = preferences.siteSearch.slice(0, 100);
    }
    if (
      typeof preferences.category === "string" &&
      [...elements.categoryFilter.options].some((option) => option.value === preferences.category)
    ) {
      elements.categoryFilter.value = preferences.category;
    }
    if (
      typeof preferences.status === "string" &&
      [...elements.statusFilter.options].some((option) => option.value === preferences.status)
      && preferences.status !== "ALL"
    ) {
      elements.statusFilter.value = preferences.status;
    }
  } catch (error) {
    elements.preferencesStatus.textContent = `Saved filters could not be loaded: ${error instanceof Error ? error.message : "local storage is unavailable."}`;
  }
}

function saveFilterPreferences() {
  try {
    window.localStorage.setItem(FILTER_PREFERENCES_KEY, JSON.stringify({
      siteSearch: elements.siteSearch.value.slice(0, 100),
      category: elements.categoryFilter.value,
      status: elements.statusFilter.value,
    }));
    elements.preferencesStatus.textContent = "";
  } catch (error) {
    elements.preferencesStatus.textContent = `Saved filters could not be stored: ${error instanceof Error ? error.message : "local storage is unavailable."}`;
  }
}

function getDisplayedSnapshot() {
  if (!displayedSession) return null;
  const snapshot = typeof displayedSession.getSnapshot === "function"
    ? displayedSession.getSnapshot()
    : {
      ...displayedSession,
      results: [...displayedSession.results.values()],
    };
  if (displayedSession.isHistorical) snapshot.isHistorical = true;
  return snapshot;
}

function updateResultActions() {
  const snapshot = getDisplayedSnapshot();
  const hasResults = Boolean(snapshot?.results?.length);
  elements.copyFoundLinksButton.disabled = !hasResults || getVerifiedProfileLinks(snapshot).length === 0;
  elements.exportCsvButton.disabled = !hasResults;
  elements.exportJsonButton.disabled = !hasResults;
}

function clearSearchResults() {
  displayedSession = null;
  elements.resultsUsername.textContent = "";
  elements.resultMessage.textContent = "Results will appear here as checks finish.";
  renderResults(createPendingResults());
}

function renderDashboard(session) {
  const results = [...session.results.values()];
  const count = (status) => results.filter((result) => result.status === status).length;
  const completed = ["FOUND", "NOT_FOUND", "BLOCKED", "ERROR"]
    .reduce((sum, status) => sum + count(status), 0);
  const attempted = results.filter((result) => result.attempts > 0).length;
  const checking = count("CHECKING");
  const pending = count("PENDING");
  const remaining = Math.max(0, sites.length - completed);
  const elapsedMs = session.startedAt
    ? Math.max(0, (session.finishedAt || Date.now()) - session.startedAt)
    : 0;

  elements.checkedCount.textContent = String(attempted);
  elements.checkingCount.textContent = String(checking);
  elements.foundCount.textContent = String(count("FOUND"));
  elements.notFoundCount.textContent = String(count("NOT_FOUND"));
  elements.blockedCount.textContent = String(count("BLOCKED"));
  elements.errorCount.textContent = String(count("ERROR"));
  elements.pendingCount.textContent = String(pending);
  elements.durationCount.textContent = `${(elapsedMs / 1000).toFixed(1)}s`;
  elements.progressBar.max = sites.length;
  elements.progressBar.value = completed;
  elements.progressBar.setAttribute(
    "aria-valuetext",
    `${completed} of ${sites.length} checks processed; ${checking} checking; ${pending} pending.`,
  );
  elements.progressPercent.textContent = `${sites.length ? Math.round((completed / sites.length) * 100) : 0}%`;
  elements.progressLabel.textContent = `${completed} of ${sites.length} processed · ${checking} checking · ${pending} pending · ${remaining} remaining`;
}

function statusLabel(status) {
  return status === "NOT_FOUND" ? "NOT FOUND" : status;
}

function statusClass(status) {
  return status.toLowerCase().replaceAll("_", "-");
}

function getSafeProfileUrl(result) {
  try {
    const url = new URL(result.profileUrl);
    const domain = result.site.domain?.toLowerCase();
    if (
      url.protocol === "https:" &&
      domain &&
      (url.hostname.toLowerCase() === domain || url.hostname.toLowerCase().endsWith(`.${domain}`)) &&
      !url.username &&
      !url.password
    ) {
      return url.href;
    }
  } catch {
    return "";
  }
  return "";
}

function renderResults(results) {
  const selectedStatus = elements.statusFilter.value;
  const selectedCategory = elements.categoryFilter.value;
  const searchTerm = elements.siteSearch.value.trim().toLowerCase();
  const fragment = document.createDocumentFragment();
  const rank = { FOUND: 0, CHECKING: 1, NOT_FOUND: 2, BLOCKED: 3, ERROR: 4, PENDING: 5 };
  const orderedResults = [...results.values()].sort((left, right) =>
    rank[left.status] - rank[right.status] || left.site.name.localeCompare(right.site.name)
  );
  let visibleCount = 0;
  for (const result of orderedResults) {
    if (selectedStatus !== "ALL" && result.status !== selectedStatus) continue;
    if (selectedCategory !== "ALL" && result.site.category !== selectedCategory) continue;
    const searchableText = `${result.site.name} ${result.site.category || ""}`.toLowerCase();
    if (searchTerm && !searchableText.includes(searchTerm)) continue;
    fragment.append(createResultCard(result));
    visibleCount += 1;
  }
  if (visibleCount === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-result-list";
    empty.textContent = selectedStatus === "FOUND"
      ? "No verified profiles found yet."
      : "No websites match these filters.";
    fragment.append(empty);
  }
  elements.siteListSummary.textContent = `Showing ${visibleCount} of ${results.size} websites`;
  elements.resultsGrid.replaceChildren(fragment);
  renderVerifiedProfiles(results);
  elements.resultsGrid.setAttribute(
    "aria-busy",
    String(activeSession?.state === "SEARCHING" || activeSession?.state === "INITIALIZING"),
  );
  updateResultActions();
}

function renderVerifiedProfiles(results) {
  const matches = [...results.values()]
    .filter((result) =>
      result.status === "FOUND" &&
      typeof result.verifiedUsername === "string" &&
      result.verifiedUsername.trim() &&
      getSafeProfileUrl(result)
    )
    .sort((left, right) => left.site.name.localeCompare(right.site.name));
  const isHistorical = Boolean(displayedSession?.isHistorical);

  elements.verifiedProfiles.hidden = matches.length === 0;
  if (matches.length === 0) {
    elements.verifiedProfilesList.replaceChildren();
    return;
  }

  elements.verifiedProfilesTitle.textContent = isHistorical
    ? "Profiles from saved search"
    : "Choose a profile";
  elements.verifiedProfilesCount.textContent = `${matches.length} ${matches.length === 1 ? "site" : "sites"} found`;
  elements.verifiedProfilesNote.textContent = isHistorical
    ? "These saved matches are historical and have not been rechecked."
    : "Choose a profile to visit. Each handle is confirmed by that site's identity check.";

  const links = matches.map((result) => {
    const link = document.createElement("a");
    link.className = "verified-profile-link";
    link.href = getSafeProfileUrl(result);
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.setAttribute(
      "aria-label",
      `Open ${isHistorical ? "saved " : ""}${result.site.name} profile for @${result.verifiedUsername}`,
    );

    const siteName = document.createElement("span");
    siteName.className = "verified-profile-site";
    siteName.textContent = result.site.name;
    const username = document.createElement("span");
    username.className = "verified-profile-username";
    username.textContent = `@${result.verifiedUsername}`;
    const action = document.createElement("span");
    action.className = "verified-profile-action";
    action.textContent = "Visit profile ↗";
    link.append(siteName, username, action);
    return link;
  });
  elements.verifiedProfilesList.replaceChildren(...links);
}

function refreshVisibleResults() {
  saveFilterPreferences();
  const session = displayedSession || activeSession;
  renderResults(session?.results || createPendingResults());
}

function createResultCard(result) {
  const card = document.createElement("article");
  card.className = "result-card";
  card.dataset.status = statusClass(result.status);

  const top = document.createElement("div");
  top.className = "card-top";
  const siteHeading = document.createElement("div");
  siteHeading.className = "card-site";
  const icon = document.createElement("span");
  icon.className = "site-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = result.site.name.trim().split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
  const name = document.createElement("h3");
  name.textContent = result.site.name;
  const status = document.createElement("span");
  status.className = `status status-${statusClass(result.status)}`;
  status.textContent = statusLabel(result.status);
  siteHeading.append(icon, name);
  top.append(siteHeading, status);

  const category = document.createElement("p");
  category.className = "result-category";
  category.textContent = result.site.category || "Configuration unavailable";
  card.append(top, category);

  if (result.username) {
    const handle = document.createElement("p");
    handle.className = "result-handle";
    handle.textContent = `@${result.username}`;
    card.append(handle);
  }
  if (result.status === "FOUND" && result.verifiedUsername) {
    const verifiedUsername = document.createElement("p");
    verifiedUsername.className = "verified-username";
    verifiedUsername.textContent = `Verified username: @${result.verifiedUsername}`;
    card.append(verifiedUsername);
  }

  const method = document.createElement("p");
  method.className = "result-method";
  const detectionMethod = typeof result.detectionMethod === "string" ? result.detectionMethod : "unavailable";
  method.textContent = `Method: ${detectionMethod.replaceAll("_", " ")}`;
  card.append(method);

  if (Number.isFinite(result.startedAt) && Number.isFinite(result.finishedAt)) {
    const responseTime = document.createElement("p");
    responseTime.className = "result-response-time";
    const elapsed = Math.max(0, result.finishedAt - result.startedAt);
    responseTime.textContent = `Response time: ${elapsed < 1000 ? `${elapsed} ms` : `${(elapsed / 1000).toFixed(2)} s`}`;
    card.append(responseTime);
  }

  if (result.evidence) {
    const evidence = document.createElement("p");
    evidence.className = "result-evidence";
    evidence.textContent = `Evidence: ${result.evidence}`;
    card.append(evidence);
  }
  if (result.detail) {
    const detail = document.createElement("p");
    detail.className = "result-detail";
    detail.textContent = result.detail;
    card.append(detail);
  }
  const isVerifiedProfile = result.status === "FOUND";
  const canOpenProfile = isVerifiedProfile || result.status === "BLOCKED";
  const profileUrl = canOpenProfile ? getSafeProfileUrl(result) : "";
  if (profileUrl) {
    const link = document.createElement("a");
    link.className = isVerifiedProfile ? "profile-link confirmed-link" : "profile-link";
    link.href = profileUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = isVerifiedProfile ? "Visit profile ↗" : "Open site to check ↗";
    if (!isVerifiedProfile) {
      link.setAttribute(
        "aria-label",
        `Open ${result.site.name} profile page for @${result.username}; this does not verify the account.`,
      );
    }
    card.append(link);
  }
  return card;
}

function isSearchRunning() {
  return Boolean(activeSession && ["VALIDATING", "INITIALIZING", "SEARCHING"].includes(activeSession.state));
}

function updateLiveSearchStatus() {
  if (!elements.liveSearchStatus) return;
  const isOnline = typeof navigator.onLine !== "boolean" || navigator.onLine;
  elements.liveSearchStatus.textContent = isOnline
    ? "Live browser search"
    : "Offline — reconnect to search";
  elements.liveSearchStatus.classList.toggle("is-offline", !isOnline);
}

function renderHistory(records) {
  const fragment = document.createDocumentFragment();
  elements.clearHistoryButton.disabled = records.length === 0 || historySavePending;
  for (const record of records) {
    const item = document.createElement("article");
    item.className = "history-card";
    const heading = document.createElement("h3");
    heading.textContent = `@${record.username}`;
    const savedAt = document.createElement("p");
    savedAt.className = "history-time";
    savedAt.textContent = `Searched ${new Date(record.startedAt).toLocaleString()}`;
    const countStatus = (status) => record.results.filter((result) => result.status === status).length;
    const summary = document.createElement("p");
    summary.className = "history-summary";
    summary.textContent = `${record.results.length} sites · ${countStatus("FOUND")} found · ${countStatus("NOT_FOUND")} not found · ${countStatus("BLOCKED")} blocked · ${countStatus("ERROR")} errors · ${record.state.toLowerCase()}`;
    const viewButton = document.createElement("button");
    viewButton.type = "button";
    viewButton.className = "history-view-button";
    viewButton.textContent = "View saved results";
    viewButton.disabled = isSearchRunning();
    viewButton.addEventListener("click", () => showHistoricalResults(record.id));
    item.append(heading, savedAt, summary, viewButton);
    fragment.append(item);
  }
  if (records.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-history";
    empty.textContent = "No saved searches on this device.";
    fragment.append(empty);
  }
  elements.historyList.replaceChildren(fragment);
}

function showHistoricalResults(searchId) {
  if (isSearchRunning()) {
    elements.historyStatus.textContent = "Wait for or cancel the live search before opening historical results.";
    return;
  }
  const record = historyRecords.find((search) => search.id === searchId);
  if (!record) {
    elements.historyStatus.textContent = "That saved search is no longer available.";
    return;
  }
  elements.siteSearch.value = "";
  elements.categoryFilter.value = "ALL";
  elements.statusFilter.value = "FOUND";
  saveFilterPreferences();
  const currentSites = new Map(sites.map((site) => [site.name, site]));
  const results = new Map(record.results.map((savedResult) => {
    const site = currentSites.get(savedResult.siteName) || {
      name: savedResult.siteName,
      category: savedResult.category,
      domain: savedResult.domain,
    };
    return [savedResult.siteName, {
      site,
      username: savedResult.username,
      verifiedUsername: savedResult.verifiedUsername,
      status: savedResult.status,
      profileUrl: savedResult.profileUrl,
      detectionMethod: savedResult.detectionMethod,
      evidence: savedResult.evidence,
      detail: savedResult.detail,
      attempts: savedResult.attempts,
      startedAt: savedResult.startedAt,
      finishedAt: savedResult.finishedAt,
    }];
  }));
  displayedSession = {
    id: record.id,
    username: record.username,
    state: record.state,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    results,
    isHistorical: true,
  };
  elements.resultsUsername.textContent = `for @${record.username} · historical`;
  elements.resultMessage.textContent = `Historical results from ${new Date(record.startedAt).toLocaleString()}. These results are not live verifications.`;
  elements.historyStatus.textContent = `Showing saved results for @${record.username}; no websites were contacted.`;
  setUiState(record.state);
  renderDashboard(displayedSession);
  renderResults(results);
  elements.resultsTitle?.scrollIntoView?.({ behavior: "smooth", block: "start" });
}

async function refreshSearchHistory(statusMessage = "") {
  try {
    historyRecords = await readSearchHistory();
    renderHistory(historyRecords);
    elements.historyStatus.textContent = statusMessage || (
      historyRecords.length
        ? `${historyRecords.length} recent searches saved on this device.`
        : "Search history is empty."
    );
    return true;
  } catch (error) {
    historyRecords = [];
    renderHistory(historyRecords);
    elements.clearHistoryButton.disabled = true;
    elements.historyStatus.textContent = `Search history could not be loaded: ${error instanceof Error ? error.message : "IndexedDB is unavailable."}`;
    return false;
  }
}

async function saveCompletedSearch(session) {
  if (!["COMPLETED", "CANCELLED"].includes(session.state)) return;
  historySavePending = true;
  renderHistory(historyRecords);
  elements.historyStatus.textContent = `Saving search for @${session.username} to this browser…`;
  try {
    const record = await saveSearchRecord(session.getSnapshot());
    historyRecords = [
      record,
      ...historyRecords.filter((saved) => saved.id !== record.id),
    ].sort((left, right) => right.startedAt - left.startedAt).slice(0, 8);
    renderHistory(historyRecords);
    elements.historyStatus.textContent = `Search for @${record.username} saved in this browser.`;
    historyChannel?.postMessage({ type: "history-changed" });
  } catch (error) {
    elements.historyStatus.textContent = `Search finished, but history could not be saved: ${error instanceof Error ? error.message : "IndexedDB is unavailable."}`;
  } finally {
    historySavePending = false;
    renderHistory(historyRecords);
  }
}

async function clearSavedSearchHistory() {
  elements.clearHistoryButton.disabled = true;
  try {
    await clearSearchHistory();
    let legacyStorageMessage = "";
    try {
      window.localStorage.removeItem("sherlockfree-history");
      window.localStorage.removeItem("sherlockfree-searches");
    } catch (error) {
      legacyStorageMessage = ` Older browser history could not be removed from local storage: ${error instanceof Error ? error.message : "storage is unavailable."}`;
    }
    historyRecords = [];
    renderHistory(historyRecords);
    if (displayedSession?.isHistorical) {
      displayedSession = null;
      elements.resultsUsername.textContent = "";
      elements.resultMessage.textContent = "Saved history was cleared. Run a live search to view results.";
      setUiState("IDLE");
      resetDashboard();
      renderResults(createPendingResults());
    }
    elements.historyStatus.textContent = `Search history cleared from this device.${legacyStorageMessage}`;
    historyChannel?.postMessage({ type: "history-changed" });
  } catch (error) {
    elements.historyStatus.textContent = `Search history could not be cleared: ${error instanceof Error ? error.message : "IndexedDB is unavailable."}`;
    renderHistory(historyRecords);
  }
}

function resetDashboard() {
  elements.checkedCount.textContent = "0";
  elements.checkingCount.textContent = "0";
  elements.foundCount.textContent = "0";
  elements.notFoundCount.textContent = "0";
  elements.blockedCount.textContent = "0";
  elements.errorCount.textContent = "0";
  elements.pendingCount.textContent = String(sites.length);
  elements.durationCount.textContent = "0.0s";
  elements.progressBar.max = sites.length || EXPECTED_SITE_COUNT;
  elements.progressBar.value = 0;
  elements.progressBar.setAttribute(
    "aria-valuetext",
    `0 of ${sites.length} checks processed; ${sites.length} pending.`,
  );
  elements.progressPercent.textContent = "0%";
  elements.progressLabel.textContent = `0 of ${sites.length} processed · 0 checking · ${sites.length} pending · ${sites.length} remaining`;
}

function finishUiState(session, detail) {
  setUiState(session.state);
  elements.cancelButton.hidden = true;
  elements.cancelButton.disabled = false;
  elements.searchButton.disabled = sites.length !== EXPECTED_SITE_COUNT;
  elements.searchButton.textContent = session.state === "COMPLETED" ? "Search again" : "Start search";
  if (session.state === "COMPLETED") {
    const verifiedCount = [...session.results.values()].filter((result) => result.status === "FOUND").length;
    const matchLabel = verifiedCount === 1 ? "verified username" : "verified usernames";
    elements.resultMessage.textContent = `Search complete: ${verifiedCount} ${matchLabel} confirmed. Only responses with validated identity signatures are FOUND or NOT FOUND.`;
  } else if (session.state === "CANCELLED") {
    elements.resultMessage.textContent = "Search cancelled. Completed results are preserved; unstarted sites remain pending.";
  } else if (session.state === "FAILED") {
    elements.searchError.textContent = session.error || detail || "The search could not be initialized.";
    elements.searchError.hidden = false;
    elements.resultMessage.textContent = "Search failed before all checks could be initialized.";
  }
}

async function submitSearch(event) {
  event.preventDefault();
  cancelScheduledRender();
  const sequence = ++submitSequence;
  updateLiveSearchStatus();
  if (typeof navigator.onLine === "boolean" && !navigator.onLine) {
    elements.searchError.textContent = "You are offline. Reconnect to the internet before starting a live search.";
    elements.searchError.hidden = false;
    elements.resultMessage.textContent = "No live checks were started.";
    setUiState("FAILED");
    elements.searchButton.disabled = false;
    elements.searchButton.textContent = "Start search";
    return;
  }
  elements.searchError.hidden = true;
  setUiState("VALIDATING");
  elements.searchButton.disabled = true;
  elements.searchButton.textContent = "Validating…";
  elements.cancelButton.hidden = true;
  elements.resultsUsername.textContent = "";
  elements.resultMessage.textContent = "Preparing a new search…";
  elements.siteSearch.value = "";
  elements.categoryFilter.value = "ALL";
  elements.statusFilter.value = "FOUND";
  elements.resultsActionStatus.textContent = "";
  saveFilterPreferences();
  displayedSession = null;
  resetDashboard();
  clearSearchResults();
  renderResults(createPendingResults());

  const previousSession = activeSession;
  activeSession = null;
  clearInterval(durationTimer);
  durationTimer = null;
  if (previousSession && ["VALIDATING", "INITIALIZING", "SEARCHING"].includes(previousSession.state)) {
    previousSession.cancel();
    await previousSession.promise;
  }
  if (sequence !== submitSequence) return;

  let username;
  try {
    username = validateUsername(elements.username.value);
    if (!elements.consent.checked) {
      throw new Error("Confirm that you own this username or are authorized to check it.");
    }
    if (sites.length !== EXPECTED_SITE_COUNT) {
      throw new Error(`The ${EXPECTED_SITE_COUNT}-website registry is not ready.`);
    }
  } catch (error) {
    elements.searchError.textContent = error instanceof Error ? error.message : "The username could not be validated.";
    elements.searchError.hidden = false;
    elements.searchButton.disabled = sites.length !== EXPECTED_SITE_COUNT;
    elements.searchButton.textContent = "Start search";
    setUiState("FAILED");
    elements.resultMessage.textContent = "No checks were started.";
    return;
  }

  elements.username.value = normalizeUsername(username);
  elements.resultsUsername.textContent = `for @${username}`;
  elements.resultMessage.textContent = `Initializing checks for @${username}.`;
  let session;
  let historySavePromise = null;
  session = createSearchSession({
    username,
    sites,
    concurrency: 6,
    timeoutMs: 7000,
    maxRetries: 1,
    backoffMs: 300,
    onState: (eventState) => {
      if (activeSession?.id !== eventState.id) return;
      setUiState(eventState.state);
      renderDashboard(session);
      if (eventState.state === "SEARCHING") {
        renderHistory(historyRecords);
        clearInterval(durationTimer);
        durationTimer = setInterval(() => {
          if (activeSession?.id === session.id) renderDashboard(session);
        }, 200);
        elements.searchButton.textContent = "Searching…";
        elements.searchButton.disabled = true;
        elements.cancelButton.hidden = false;
      } else if (["COMPLETED", "CANCELLED", "FAILED"].includes(eventState.state)) {
        renderHistory(historyRecords);
        cancelScheduledRender();
        clearInterval(durationTimer);
        durationTimer = null;
        finishUiState(session, eventState.detail);
        if (["COMPLETED", "CANCELLED"].includes(eventState.state)) {
          historySavePromise ??= saveCompletedSearch(session);
        }
      }
    },
    onResult: (result) => {
      if (activeSession?.id !== session.id) return;
      if (result.status === "FOUND" && result.verifiedUsername) {
        const verifiedCount = [...session.results.values()].filter((entry) => entry.status === "FOUND").length;
        const matchLabel = verifiedCount === 1 ? "match" : "matches";
        elements.resultMessage.textContent = `Verified @${result.verifiedUsername} on ${result.site.name} · ${verifiedCount} ${matchLabel} confirmed so far. Checking continues…`;
      }
      scheduleSessionRender(session);
    },
  });
  activeSession = session;
  displayedSession = session;
  elements.searchButton.disabled = true;
  elements.searchButton.textContent = "Preparing…";
  elements.cancelButton.hidden = false;
  elements.cancelButton.disabled = false;
  renderHistory(historyRecords);

  try {
    await session.start();
    if (activeSession?.id === session.id) {
      cancelScheduledRender();
      renderDashboard(session);
      renderResults(session.results);
      finishUiState(session, session.detail);
    }
    await (historySavePromise || saveCompletedSearch(session));
  } catch (error) {
    if (activeSession?.id === session.id) {
      session.fail(error);
      finishUiState(session, session.error);
    }
  }
}

async function copyFoundLinks() {
  const snapshot = getDisplayedSnapshot();
  const links = snapshot ? getVerifiedProfileLinks(snapshot) : [];
  if (links.length === 0) {
    elements.resultsActionStatus.textContent = "There are no verified profile links to copy.";
    return;
  }
  try {
    if (!navigator.clipboard?.writeText) throw new Error("Clipboard access is unavailable in this browser context.");
    await navigator.clipboard.writeText(links.join("\n"));
    elements.resultsActionStatus.textContent = `Copied ${links.length} verified profile link${links.length === 1 ? "" : "s"}.`;
  } catch (error) {
    elements.resultsActionStatus.textContent = `Verified links could not be copied: ${error instanceof Error ? error.message : "clipboard access was denied."}`;
  }
}

function downloadResults(format) {
  const snapshot = getDisplayedSnapshot();
  if (!snapshot) {
    elements.resultsActionStatus.textContent = "Run a search or open saved results before exporting.";
    return;
  }
  try {
    const historical = Boolean(snapshot.isHistorical);
    const contents = format === "csv"
      ? serializeResultsCsv(snapshot, { historical })
      : serializeResultsJson(snapshot, { historical });
    const blob = new Blob([contents], {
      type: format === "csv" ? "text/csv;charset=utf-8" : "application/json;charset=utf-8",
    });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const username = normalizeUsername(snapshot.username).replace(/[^A-Za-z0-9._-]/g, "_");
    link.href = objectUrl;
    link.download = `sherlockfree-${username}-results.${format}`;
    document.body.append(link);
    link.click();
    window.setTimeout(() => {
      link.remove();
      URL.revokeObjectURL(objectUrl);
    }, 1000);
    elements.resultsActionStatus.textContent = `${format.toUpperCase()} export started; check your browser downloads.`;
  } catch (error) {
    elements.resultsActionStatus.textContent = `Results could not be exported: ${error instanceof Error ? error.message : "download failed."}`;
  }
}

function submitFeedback(event) {
  event.preventDefault();
  const message = elements.feedbackMessage.value.trim();
  if (!message) {
    elements.feedbackMessage.focus();
    elements.feedbackStatus.textContent = "Please enter a feedback message before continuing.";
    return;
  }

  const topic = elements.feedbackTopic.value;
  const body = [
    `Feedback type: ${topic}`,
    ...(elements.feedbackName.value.trim() ? [`Name: ${elements.feedbackName.value.trim()}`] : []),
    ...(elements.feedbackEmail.value.trim() ? [`Reply email: ${elements.feedbackEmail.value.trim()}`] : []),
    "",
    message,
    "",
    "Sent from SherlockFree.",
  ].join("\n");
  const subject = `SherlockFree — ${topic}`;
  const gmailParams = new URLSearchParams({
    view: "cm",
    fs: "1",
    to: FEEDBACK_EMAIL,
    su: subject,
    body,
  });
  const emailParams = new URLSearchParams({ subject, body });
  elements.feedbackEmailLink.href = `https://mail.google.com/mail/?${gmailParams.toString()}`;
  elements.feedbackMailtoLink.href = `mailto:${FEEDBACK_EMAIL}?${emailParams.toString()}`;
  elements.feedbackStatus.textContent = "Your Gmail draft should open. Review it and press Send there; if Gmail does not open, use the default email app link.";
  elements.feedbackEmailLink.click();
}

async function loadSites() {
  setUiState("IDLE");
  updateLiveSearchStatus();
  try {
    const response = await fetch("./sites.json", { cache: "no-cache" });
    if (!response.ok) throw new Error(`Could not load sites.json (HTTP ${response.status}).`);
    sites = isValidRegistry(await response.json());
    configureCategoryFilter();
    loadFilterPreferences();
    elements.totalCount.textContent = String(sites.length);
    elements.pendingCount.textContent = String(sites.length);
    elements.progressBar.max = sites.length;
    elements.sitesLoaded.textContent = `${sites.length} websites configured`;
    elements.searchButton.disabled = false;
    elements.searchButton.textContent = "Start search";
    resetDashboard();
    renderResults(createPendingResults());
    await refreshSearchHistory();
  } catch (error) {
    console.error("Could not load the website registry.", error);
    elements.sitesLoaded.textContent = "Registry unavailable";
    elements.searchError.textContent = error instanceof Error ? error.message : "The website registry could not be loaded.";
    elements.searchError.hidden = false;
    elements.searchButton.disabled = true;
    setUiState("FAILED");
  }
}

window.addEventListener("online", updateLiveSearchStatus);
window.addEventListener("offline", updateLiveSearchStatus);

elements.form.addEventListener("submit", submitSearch);
elements.cancelButton.addEventListener("click", () => {
  if (!activeSession || !["VALIDATING", "INITIALIZING", "SEARCHING"].includes(activeSession.state)) return;
  activeSession.cancel();
  elements.cancelButton.disabled = true;
  elements.resultMessage.textContent = "Cancelling active requests…";
});
elements.siteSearch.addEventListener("input", refreshVisibleResults);
elements.categoryFilter.addEventListener("change", refreshVisibleResults);
elements.statusFilter.addEventListener("change", refreshVisibleResults);
elements.copyFoundLinksButton.addEventListener("click", copyFoundLinks);
elements.exportCsvButton.addEventListener("click", () => downloadResults("csv"));
elements.exportJsonButton.addEventListener("click", () => downloadResults("json"));
elements.clearHistoryButton.addEventListener("click", clearSavedSearchHistory);
elements.feedbackForm.addEventListener("submit", submitFeedback);
historyChannel?.addEventListener("message", (event) => {
  if (event.data?.type === "history-changed") {
    void refreshSearchHistory("Search history synced from another tab.");
  }
});
window.addEventListener("pagehide", () => {
  activeSession?.cancel();
  historyChannel?.close();
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch((error) => {
    console.warn("Offline shell support could not be registered.", error);
  });
}

loadSites();
