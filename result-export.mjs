function getResults(snapshot) {
  if (Array.isArray(snapshot?.results)) return snapshot.results;
  if (snapshot?.results instanceof Map) return [...snapshot.results.values()];
  throw new Error("There are no search results to export.");
}

function getSiteName(result) {
  return result.site?.name || result.siteName || "";
}

function getCategory(result) {
  return result.site?.category || result.category || "";
}

function getDomain(result) {
  return result.site?.domain || result.domain || "";
}

function getSafeProfileUrl(result) {
  const domain = getDomain(result).toLowerCase();
  if (!domain || typeof result.profileUrl !== "string") return "";
  try {
    const url = new URL(result.profileUrl);
    const hostname = url.hostname.toLowerCase();
    if (
      url.protocol === "https:" &&
      (hostname === domain || hostname.endsWith(`.${domain}`)) &&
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

function resultResponseTime(result) {
  return Number.isFinite(result.startedAt) && Number.isFinite(result.finishedAt)
    ? Math.max(0, result.finishedAt - result.startedAt)
    : null;
}

function getExportResult(result) {
  return {
    website: getSiteName(result),
    category: getCategory(result),
    domain: getDomain(result),
    username: result.username || "",
    verifiedUsername: result.verifiedUsername || "",
    status: result.status || "",
    profileUrl: getSafeProfileUrl(result),
    detectionMethod: result.detectionMethod || "unknown",
    evidence: result.evidence || "",
    detail: result.detail || "",
    attempts: Number.isInteger(result.attempts) ? result.attempts : 0,
    responseTimeMs: resultResponseTime(result),
  };
}

export function getVerifiedProfileLinks(snapshot) {
  return getResults(snapshot)
    .filter((result) =>
      result.status === "FOUND" &&
      typeof result.verifiedUsername === "string" &&
      result.verifiedUsername.trim().length > 0
    )
    .map(getSafeProfileUrl)
    .filter(Boolean);
}

export function createExportPayload(snapshot, { historical = false } = {}) {
  if (!snapshot || typeof snapshot.username !== "string") {
    throw new Error("A search snapshot is required to export results.");
  }
  return {
    schemaVersion: 1,
    search: {
      id: snapshot.id || "",
      username: snapshot.username,
      state: snapshot.state || "",
      startedAt: snapshot.startedAt ?? null,
      finishedAt: snapshot.finishedAt ?? null,
      durationMs: Number.isFinite(snapshot.startedAt) && Number.isFinite(snapshot.finishedAt)
        ? Math.max(0, snapshot.finishedAt - snapshot.startedAt)
        : null,
      historical,
    },
    results: getResults(snapshot).map(getExportResult),
  };
}

export function serializeResultsJson(snapshot, options) {
  return JSON.stringify(createExportPayload(snapshot, options), null, 2);
}

function csvCell(value) {
  let text = String(value ?? "");
  if (/^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function serializeResultsCsv(snapshot, options) {
  const payload = createExportPayload(snapshot, options);
  const columns = [
    "Search username",
    "Search state",
    "Searched at",
    "Historical",
    "Website",
    "Category",
    "Domain",
    "Username",
    "Verified username",
    "Status",
    "Profile URL",
    "Detection method",
    "Evidence",
    "Detail",
    "Attempts",
    "Response time (ms)",
  ];
  const searchedAt = Number.isFinite(payload.search.startedAt)
    ? new Date(payload.search.startedAt).toISOString()
    : "";
  const rows = payload.results.map((result) => [
    payload.search.username,
    payload.search.state,
    searchedAt,
    payload.search.historical ? "yes" : "no",
    result.website,
    result.category,
    result.domain,
    result.username,
    result.verifiedUsername,
    result.status,
    result.profileUrl,
    result.detectionMethod,
    result.evidence,
    result.detail,
    result.attempts,
    result.responseTimeMs ?? "",
  ]);
  return [columns, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
}
