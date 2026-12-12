const state = { report: null, auditId: null, view: "overview", chart: null, filtered: [] };
const viewTitles = {
  overview: ["Website overview", "Understand your website's SEO health at a glance."],
  images: ["Image alt tags", "Inspect missing, empty, repeated and potentially weak image descriptions."],
  links: ["Broken links", "Review verified link failures, restricted destinations and redirect paths."],
  meta: ["Meta tags", "Review title and description quality across the pages we crawled."],
  headings: ["Headings", "Inspect page heading structure, hierarchy and page content signals."],
  technical: ["Technical SEO", "Review indexability, HTTPS, mobile metadata and resource signals."],
  performance: ["Performance", "PageSpeed scores are verified through Google's API when configured."],
  sitemap: ["Sitemap & robots", "Inspect crawl directives and sitemap availability."],
  recommendations: ["Recommendations", "Prioritized, developer-ready actions based on the audit."],
  exports: ["Export reports", "Download this audit as CSV, Excel or PDF."]
};
const $ = (selector) => document.querySelector(selector);
const escapeHtml = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));

$("#auditForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("#scanButton");
  button.disabled = true;
  button.innerHTML = 'Starting scan <span class="spinner">◌</span>';
  $("#errorBanner").hidden = true;
  $("#progressWrap").hidden = false;
  $("#progressBar").style.width = "0%";
  $("#progressLabel").textContent = "Preparing secure crawl…";
  $("#progressCount").textContent = "0 pages";
  try {
    const response = await fetch("/api/audits", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: $("#siteUrl").value,
        scope: document.querySelector('input[name="scope"]:checked').value,
        maxPages: Number($("#pageLimit").value),
        renderJavaScript: $("#renderJavaScript").checked
      })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not start the audit.");
    state.auditId = data.id;
    await pollAudit();
  } catch (error) {
    showError(error.message);
  } finally {
    button.disabled = false;
    button.innerHTML = 'Start SEO audit <span>→</span>';
  }
});

async function pollAudit() {
  for (;;) {
    const response = await fetch(`/api/audits/${state.auditId}`);
    const job = await response.json();
    if (!response.ok) throw new Error(job.error || "Could not retrieve audit status.");
    $("#progressBar").style.width = `${job.progress || 0}%`;
    $("#progressCount").textContent = `${job.pagesScanned || 0} ${job.pagesScanned === 1 ? "page" : "pages"} scanned`;
    $("#progressLabel").textContent = job.status === "queued" ? "Waiting to start…" : job.status === "running" ? "Crawling and checking links…" : "Finalizing SEO report…";
    if (job.status === "failed") throw new Error(job.error || "The audit failed.");
    if (job.status === "completed") {
      state.report = job.report;
      $("#progressLabel").textContent = "Audit complete";
      renderReport();
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 900));
  }
}

function showError(message) {
  $("#errorBanner").textContent = message;
  $("#errorBanner").hidden = false;
  $("#progressWrap").hidden = true;
}

$("#newAuditButton").addEventListener("click", () => {
  $("#siteUrl").focus();
  window.scrollTo({ top: 0, behavior: "smooth" });
});
$("#mobileMenu").addEventListener("click", () => $("#sidebar").classList.toggle("open"));
$("#themeToggle").addEventListener("click", () => {
  document.body.classList.toggle("dark");
  localStorage.setItem("siteaudit-theme", document.body.classList.contains("dark") ? "dark" : "light");
  if (state.report) renderCharts();
});
if (localStorage.getItem("siteaudit-theme") === "dark") document.body.classList.add("dark");
$("#scoringInfo").addEventListener("click", () => toast("Score starts at 100: each error deducts 5 points and each warning deducts 2, per occurrence, with a floor of 0. Findings are unweighted and each deduction is shown in recommendations/exports. Checks passed counts verified page, image, link and technical checks; this is a crawl heuristic, not a Google ranking score."));

document.querySelectorAll(".nav-item").forEach((button) => button.addEventListener("click", () => {
  document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item === button));
  $("#sidebar").classList.remove("open");
  showView(button.dataset.view);
}));
document.querySelectorAll(".jump-view").forEach((button) => button.addEventListener("click", () => showView(button.dataset.target)));

function showView(view) {
  state.view = view;
  const [title, subtitle] = viewTitles[view];
  $("#breadcrumb").textContent = title;
  $("#pageTitle").textContent = title;
  $("#pageSubtitle").textContent = subtitle;
  const overview = view === "overview";
  $("#overviewContent").hidden = !overview;
  $("#tableView").hidden = overview || !state.report;
  if (!overview && state.report) renderTable(view);
}

function renderReport() {
  const report = state.report;
  $("#emptyState").hidden = true;
  $("#reportArea").hidden = false;
  $("#reportDomain").textContent = new URL(report.siteUrl).hostname;
  $("#reportDetails").textContent = `${report.scope === "site" ? "Entire website" : "Single page"} · ${report.pagesScanned} pages`;
  $("#reportDate").textContent = new Date(report.generatedAt).toLocaleString();
  $("#scoreValue").textContent = report.score;
  $("#scoreRing").style.setProperty("--score", `${report.score * 3.6}deg`);
  $("#scoreLabel").textContent = report.score >= 90 ? "Excellent health" : report.score >= 70 ? "Good foundation" : report.score >= 45 ? "Needs attention" : "Critical issues found";
  $("#scoreDescription").textContent = report.issues.length ? `${report.issues.length} opportunities found in this crawl.` : "No issues were found in this crawl.";
  $("#pagesValue").textContent = report.pagesScanned;
  $("#imagesValue").textContent = report.summary.totalImages;
  $("#missingAltCaption").textContent = `${report.summary.missingAlt} missing alt attributes`;
  $("#brokenLinksValue").textContent = report.summary.brokenLinks;
  $("#criticalValue").textContent = report.issueCounts.critical;
  $("#missingTitlesValue").textContent = report.summary.missingTitles;
  $("#missingDescriptionsValue").textContent = report.summary.missingDescriptions;
  $("#passedValue").textContent = report.issueCounts.passed;
  $("#warningsValue").textContent = report.issueCounts.warnings;
  renderCharts();
  renderChecklist();
  renderRecommendations();
  if (state.view !== "overview") showView(state.view);
  else { $("#overviewContent").hidden = false; $("#tableView").hidden = true; }
}

function renderCharts() {
  if (!window.Chart || !state.report) return;
  if (state.chart) state.chart.destroy();
  const errors = state.report.issueCounts.critical;
  const warnings = state.report.issueCounts.warnings;
  state.chart = new Chart($("#issuesChart"), {
    type: "doughnut",
    data: { labels: ["Errors", "Warnings", "Passed"], datasets: [{ data: [errors, warnings, state.report.issueCounts.passed], backgroundColor: ["#e87570", "#f0b354", "#47bd91"], borderWidth: 0, hoverOffset: 4 }] },
    options: { maintainAspectRatio: false, cutout: "72%", plugins: { legend: { position: "right", labels: { usePointStyle: true, pointStyle: "circle", boxWidth: 7, boxHeight: 7, padding: 18, color: getComputedStyle(document.body).getPropertyValue("--muted"), font: { family: "DM Sans", size: 10 } } } } }
  });
}

function renderChecklist() {
  const report = state.report;
  const checks = [
    ["Page titles", report.pages.filter((page) => page.title).length, report.pages.length],
    ["Meta descriptions", report.pages.filter((page) => page.description).length, report.pages.length],
    ["H1 headings", report.pages.filter((page) => page.h1s.length === 1).length, report.pages.length],
    ["Mobile viewport", report.pages.filter((page) => page.viewport).length, report.pages.length],
    ["Secure protocol", report.siteUrl.startsWith("https:") ? 1 : 0, 1]
  ];
  $("#checklist").innerHTML = checks.map(([label, passed, total]) => {
    const status = passed === total ? "pass" : passed ? "warn" : "fail";
    return `<div class="check-row"><span class="check-status ${status}">${status === "pass" ? "✓" : status === "warn" ? "!" : "×"}</span><span>${label}</span><strong>${passed}/${total}</strong></div>`;
  }).join("");
}

function renderRecommendations() {
  const issues = [...state.report.issues].sort((a, b) => ({ High: 0, Medium: 1, Low: 2 }[a.priority] - ({ High: 0, Medium: 1, Low: 2 }[b.priority])));
  const top = issues.slice(0, 5);
  $("#topRecommendations").innerHTML = top.length ? top.map((issue) => recommendationHtml(issue)).join("") : `<p class="muted">No recommendations in this crawl.</p>`;
}

function recommendationHtml(issue) {
  const priorityClass = `priority-${(issue.priority || "Low").toLowerCase()}`;
  return `<div class="recommendation-item"><span class="priority-pill ${priorityClass}">${escapeHtml(issue.priority || "Low")}</span><div class="recommendation-text"><strong>${escapeHtml(issue.title)} <span class="muted">−${escapeHtml(issue.scoreImpact)} score points</span></strong><p>${escapeHtml(issue.recommendation)}${issue.pageUrl ? ` <a href="${escapeHtml(issue.pageUrl)}" target="_blank" rel="noopener">View page ↗</a>` : ""}</p></div></div>`;
}

function renderTable(view) {
  const report = state.report;
  let title = "Audit results";
  let description = "Search, filter and inspect crawl findings.";
  let rows = [];
  let columns = [];
  if (view === "images") {
    title = "Image alt tag analysis";
    description = `${report.images.length} image references. Empty alt text can be correct for decorative images.`;
    columns = ["Preview", "Image URL", "Page URL", "Alt text", "Finding", "Status"];
    rows = report.images.map((item) => ({ ...item, finding: [item.altState === "missing" ? "Missing alt" : item.altState === "empty" ? item.decorative ? "Decorative (empty alt)" : "Empty alt (may be decorative)" : "", item.duplicateAlt ? "Duplicate text" : "", item.poorAlt ? "Potentially weak" : ""].filter(Boolean).join(" · ") || "Alt present" }));
  } else if (view === "links") {
    title = "Link status";
    description = "403 responses and timeouts are separated from confirmed broken links.";
    columns = ["Severity", "Source page", "Destination URL", "Anchor text", "HTTP status", "Classification"];
    rows = report.links;
  } else if (view === "meta") {
    title = "Meta tags by page";
    description = "Title, description, canonical and social preview signals.";
    columns = ["Page URL", "Title", "Title length", "Description", "Description length", "Canonical"];
    rows = report.pages;
  } else if (view === "headings") {
    title = "Heading structure";
    description = "H1 counts, outline and visible text signals for each page.";
    columns = ["Page URL", "H1 headings", "Heading outline", "Text characters", "Finding"];
    rows = report.pages;
  } else if (view === "technical") {
    renderTechnical(report);
    return;
  } else if (view === "performance") {
    renderPerformance(report);
    return;
  } else if (view === "sitemap") {
    renderSitemap(report);
    return;
  } else if (view === "recommendations") {
    title = "Prioritized recommendations";
    description = "Actionable fixes, grouped by suggested implementation priority.";
    columns = ["Priority", "Severity", "Score impact", "Issue", "Page URL", "Recommendation"];
    rows = [...report.issues].sort((a, b) => ({ High: 0, Medium: 1, Low: 2 }[a.priority] - ({ High: 0, Medium: 1, Low: 2 }[b.priority])));
  } else if (view === "exports") {
    renderExports();
    return;
  }
  $("#tableTitle").textContent = title;
  $("#tableDescription").textContent = description;
  document.querySelector(".filters").hidden = false;
  $("#tableHead").innerHTML = `<tr>${columns.map((column) => `<th>${escapeHtml(column)}</th>`).join("")}</tr>`;
  $("#tableBody").dataset.kind = view;
  state.filtered = rows;
  const rowTypes = (row) => {
    if (view === "links") return [row.classification];
    if (view === "images") return [
      row.altState === "missing" ? "missing_alt" : row.altState === "empty" ? "empty_alt" : "alt_present",
      row.duplicateAlt ? "duplicate_alt" : null,
      row.poorAlt ? "poor_alt" : null,
      row.broken ? "broken_image" : null,
      row.sizeBytes >= 500 * 1024 ? "oversized_image" : null
    ].filter(Boolean);
    return [row.type || row.finding].filter(Boolean);
  };
  const types = [...new Set(rows.flatMap(rowTypes))].sort();
  $("#typeFilter").innerHTML = `<option value="">All issue types</option>${types.map((type) => `<option value="${escapeHtml(type)}">${escapeHtml(type.replace(/_/g, " "))}</option>`).join("")}`;
  $("#tableSearch").value = "";
  $("#severityFilter").value = "";
  $("#typeFilter").value = "";
  $("#severityFilter").hidden = !["links", "recommendations"].includes(view);
  $("#typeFilter").hidden = !["images", "links", "recommendations"].includes(view);
  $("#tableView").hidden = false;
  renderRows(rows, view);
}

function renderRows(rows, view) {
  const query = $("#tableSearch").value.toLowerCase();
  const severity = $("#severityFilter").value;
  const type = $("#typeFilter").value;
  const rowSeverity = (row) => row.severity || (view === "links" ? row.classification === "broken" || row.classification === "redirect_loop" ? "error" : "warning" : "");
  const filtered = rows.filter((row) => {
    if (severity && rowSeverity(row) !== severity) return false;
    if (type && !(
      view === "links" ? [row.classification].includes(type) :
      view === "images" ? [
        row.altState === "missing" ? "missing_alt" : row.altState === "empty" ? "empty_alt" : "alt_present",
        row.duplicateAlt ? "duplicate_alt" : null, row.poorAlt ? "poor_alt" : null,
        row.broken ? "broken_image" : null, row.sizeBytes >= 500 * 1024 ? "oversized_image" : null
      ].includes(type) : [row.type || row.finding].includes(type)
    )) return false;
    return !query || JSON.stringify(row).toLowerCase().includes(query);
  });
  $("#noRows").hidden = filtered.length !== 0;
  $("#tableFoot").textContent = `${filtered.length} result${filtered.length === 1 ? "" : "s"} · ${rows.length} total`;
  $("#tableBody").innerHTML = filtered.slice(0, 500).map((row) => {
    const cell = (value, className = "") => `<td class="${className}">${escapeHtml(value || "—")}</td>`;
    if (view === "images") {
      const previewUrl = `/api/audits/${encodeURIComponent(state.auditId)}/image-preview?url=${encodeURIComponent(row.url)}`;
      return `<tr><td><button class="preview-button" data-image="${escapeHtml(row.url)}" data-preview="${escapeHtml(previewUrl)}" data-page="${escapeHtml(row.pageUrl)}" data-alt="${escapeHtml(row.alt || "")}" data-suggestion="${escapeHtml(row.suggestion || "")}"><img class="alt-preview" src="${escapeHtml(previewUrl)}" alt="" loading="lazy" onerror="this.style.opacity='.25'"></button></td>${cell(row.url, "url-cell")}${cell(row.pageUrl, "url-cell")}${cell(row.alt, "")}${cell(`${row.finding}${row.suggestion ? ` · ${row.suggestion}` : ""}`)}${cell([row.status || "Not checked", row.sizeBytes ? `${Math.round(row.sizeBytes / 1024)} KB` : ""].filter(Boolean).join(" · "))}</tr>`;
    }
    if (view === "links") return `<tr>${severityCell(row.classification === "broken" || row.classification === "redirect_loop" ? "error" : row.classification === "ok" ? "pass" : "warning", row.classification)}${cell(row.source, "url-cell")}${cell(row.url, "url-cell")}${cell(row.anchor)}${cell(row.status || "—")}${cell(row.classification)}</tr>`;
    if (view === "meta") return `<tr>${cell(row.url, "url-cell")}${cell(row.title)}${cell(row.titleLength)}${cell(row.description)}${cell(row.descriptionLength)}${cell(row.canonical, "url-cell")}</tr>`;
    if (view === "headings") return `<tr>${cell(row.url, "url-cell")}${cell(row.h1s.map((heading) => heading).join(" | "))}${cell(row.headings.map((heading) => `H${heading.level} ${heading.text}`).join(" → "))}${cell(row.textLength)}${cell(row.issues.map((item) => item.title).join(" · "))}</tr>`;
    if (view === "recommendations") return `<tr>${cell(row.priority)}${severityCell(row.severity, row.severity)}${cell(`-${row.scoreImpact} points`)}${cell(row.title)}${cell(row.pageUrl, "url-cell")}${cell(row.recommendation, "recommendation-cell")}</tr>`;
    return "";
  }).join("");
  document.querySelectorAll(".preview-button").forEach((button) => button.addEventListener("click", () => openImage(button)));
}

function severityCell(severity, label) {
  return `<td><span class="severity-pill ${escapeHtml(severity)}">${escapeHtml(label)}</span></td>`;
}

$("#tableSearch").addEventListener("input", () => renderRows(state.filtered, state.view));
$("#severityFilter").addEventListener("change", () => renderRows(state.filtered, state.view));
$("#typeFilter").addEventListener("change", () => renderRows(state.filtered, state.view));

function openImage(button) {
  const url = button.dataset.image;
  $("#modalImage").src = button.dataset.preview;
  $("#modalImage").alt = button.dataset.alt;
  $("#modalDetails").innerHTML = `<dt>Image URL</dt><dd>${escapeHtml(url)}</dd><dt>Page URL</dt><dd>${escapeHtml(button.dataset.page)}</dd><dt>Alt text</dt><dd>${escapeHtml(button.dataset.alt || "Empty or missing")}</dd>${button.dataset.suggestion ? `<dt>Alt suggestion</dt><dd>${escapeHtml(button.dataset.suggestion)}</dd>` : ""}`;
  $("#imageModal").hidden = false;
}
document.querySelectorAll("[data-close-modal]").forEach((element) => element.addEventListener("click", () => {
  $("#imageModal").hidden = true;
  $("#modalImage").src = "";
}));

function renderTechnical(report) {
  $("#tableView").hidden = false;
  $("#tableTitle").textContent = "Technical SEO signals";
  $("#tableDescription").textContent = "Signals available from fetched HTML and server-side checks; no browser simulation is performed.";
  document.querySelector(".filters").hidden = true;
  $("#tableHead").innerHTML = "";
  $("#tableBody").innerHTML = `<tr><td colspan="5"><div class="technical-grid">${[
    ["HTTPS", report.siteUrl.startsWith("https:") ? "Enabled" : "Not enabled", report.siteUrl.startsWith("https:")],
    ["SSL/TLS certificate", report.tlsVerified ? "HTTPS response completed with certificate verification" : report.siteUrl.startsWith("https:") ? "Unable to verify from successful page response" : "Not applicable (HTTP)", Boolean(report.tlsVerified)],
    ["Robots.txt", `${report.robots.available ? "Available" : "Not found"} (HTTP ${report.robots.status || "—"})`, report.robots.available],
    ["Sitemap", report.sitemap.some((item) => item.available) ? "Available" : "Not detected", report.sitemap.some((item) => item.available)],
    ["Indexability", report.pages.filter((page) => page.noindex).length ? `${report.pages.filter((page) => page.noindex).length} noindex page(s)` : "No noindex directives detected", !report.pages.some((page) => page.noindex)],
    ["Mobile viewport", `${report.pages.filter((page) => page.viewport).length}/${report.pages.length} pages`, report.pages.every((page) => page.viewport)],
    ["Image lazy loading", `${report.images.filter((image) => image.loading === "lazy").length}/${report.images.length} images`, report.images.some((image) => image.loading === "lazy")],
    ["JavaScript resources", report.pages.reduce((sum, page) => sum + (page.resources ? page.resources.scripts : 0), 0), null],
    ["Stylesheets", report.pages.reduce((sum, page) => sum + (page.resources ? page.resources.stylesheets : 0), 0), null],
    ["Mixed content", "Not assessed (browser-level check unavailable)", null]
  ].map(([label, value, pass]) => `<article class="card technical-card"><h3>${escapeHtml(label)}</h3><p><strong>${escapeHtml(value)}</strong></p><p>${pass === null ? "Estimated from HTML" : pass ? "Passed" : "Review recommended"}</p></article>`).join("")}</div></td></tr>`;
  $("#tableFoot").textContent = "Crawler-observed signals are verified; mixed content, SSL certificate quality and browser performance require browser-level testing.";
}

function renderPerformance(report) {
  const perf = report.performance;
  $("#tableView").hidden = false;
  $("#tableTitle").textContent = "Page performance";
  $("#tableDescription").textContent = "Google PageSpeed Insights is optional and requires a server-side API key.";
  document.querySelector(".filters").hidden = true;
  $("#tableHead").innerHTML = "";
  const cards = perf.available
    ? [...Object.entries(perf.scores), ...Object.entries(perf.coreWebVitals)].map(([key, value]) => `<article class="card technical-card"><h3>${escapeHtml(key.replace(/-/g, " "))}</h3><p><strong>${escapeHtml(value)}${typeof value === "number" ? "/100" : ""}</strong></p><p>Google PageSpeed Insights</p></article>`).join("")
    : `<article class="card technical-card"><h3>PageSpeed Insights unavailable</h3><p>${escapeHtml(perf.note)}</p><p>Configure PAGESPEED_API_KEY on the server to enable Lighthouse metrics and Core Web Vitals.</p></article>`;
  $("#tableBody").innerHTML = `<tr><td colspan="5"><div class="technical-grid">${cards}</div></td></tr>`;
  $("#tableFoot").textContent = perf.available ? "Metrics fetched from Google PageSpeed Insights (mobile strategy)." : "Performance scores were not estimated.";
}

function renderSitemap(report) {
  $("#tableView").hidden = false;
  $("#tableTitle").textContent = "Sitemap & robots.txt";
  $("#tableDescription").textContent = "Robots directives are respected when crawling. A missing robots.txt is treated as no disallow rules.";
  document.querySelector(".filters").hidden = true;
  $("#tableHead").innerHTML = `<tr><th>Resource</th><th>URL</th><th>Status</th><th>Details</th></tr>`;
  const sitemapRows = report.sitemap.map((item) => `<tr><td>Sitemap</td><td class="url-cell">${escapeHtml(item.url)}</td><td>${item.status || "—"}</td><td>${item.available ? "Available" : "Not found or inaccessible"}</td></tr>`).join("");
  const ruleRows = report.robots.rules.map((rule) => `<tr><td>Robots rule</td><td>${escapeHtml(rule.path)}</td><td>—</td><td>${escapeHtml(rule.type)}</td></tr>`).join("");
  $("#tableBody").innerHTML = `<tr><td>robots.txt</td><td class="url-cell">${escapeHtml(report.robots.url)}</td><td>${report.robots.status || "—"}</td><td>${report.robots.available ? `${report.robots.rules.length} applicable directives` : "Unavailable"}</td></tr>${sitemapRows}${ruleRows}`;
  $("#tableFoot").textContent = `${report.robots.rules.length} parsed robots directives · crawl delay ${report.robots.crawlDelay || 0}s`;
}

function renderExports() {
  $("#tableView").hidden = false;
  $("#tableTitle").textContent = "Export your audit";
  $("#tableDescription").textContent = "Download the current report for sharing, remediation planning or offline analysis.";
  document.querySelector(".filters").hidden = true;
  $("#tableHead").innerHTML = "";
  $("#tableBody").innerHTML = `<tr><td colspan="5"><div class="technical-grid">${[
    ["CSV report", "A portable issue list for spreadsheets and ticket imports.", "csv"],
    ["Excel workbook", "Overview, issue details and image findings on separate sheets.", "xlsx"],
    ["PDF report", "A shareable summary with prioritized recommendations.", "pdf"]
  ].map(([label, description, format]) => `<article class="card technical-card"><h3>${escapeHtml(label)}</h3><p>${escapeHtml(description)}</p><button class="button button-primary compact download-format" data-format="${format}">Download ${format.toUpperCase()}</button></article>`).join("")}</div></td></tr>`;
  $("#tableFoot").textContent = `${state.report.issues.length} findings included in downloads.`;
  document.querySelectorAll(".download-format").forEach((button) => button.addEventListener("click", () => download(button.dataset.format)));
}

function download(format) {
  if (!state.auditId) return;
  window.location.href = `/api/audits/${state.auditId}/export/${format}`;
}
$("#tableExport").addEventListener("click", () => showView("exports"));
function toast(message) {
  $("#toast").textContent = message;
  $("#toast").classList.add("show");
  window.clearTimeout(toast.timer);
  toast.timer = window.setTimeout(() => $("#toast").classList.remove("show"), 3200);
}
