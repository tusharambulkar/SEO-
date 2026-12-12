const { safeRequest, validateAndResolve } = require("./url-safety");
const { readRobots, isAllowed } = require("./robots");
const { analyzePage } = require("./analyze");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failureStatus = (status) => status >= 400 && status !== 0;

async function startAudit({ url: rawUrl, scope, maxPages, renderJavaScript, job }) {
  const { url: initial } = await validateAndResolve(rawUrl);
  initial.hash = "";
  const startUrl = initial.href;
  const origin = initial.origin;
  const robots = await readRobots(startUrl);
  const queue = [startUrl];
  const queued = new Set(queue);
  const pages = [];
  const targets = new Map();
  const canonicalCounts = new Map();
  const renderer = renderJavaScript ? await createRenderer() : null;
  job.status = "running";

  while (queue.length && pages.length < (scope === "page" ? 1 : maxPages)) {
    const pageUrl = queue.shift();
    let parsed;
    try {
      parsed = new URL(pageUrl);
      if (parsed.origin !== origin || !isAllowed(parsed.pathname, robots.rules)) continue;
    } catch { continue; }
    if (robots.crawlDelay) await sleep(robots.crawlDelay * 1000);
    let response;
    try {
      response = await safeRequest(pageUrl, { maxContentLength: 3 * 1024 * 1024 });
    } catch (error) {
      response = { status: 0, url: pageUrl, redirects: [], error: error.message, data: null };
    }
    if (response.status < 200 || response.status >= 400 || typeof response.data !== "string") {
      pages.push({
        url: pageUrl, status: response.status, title: "", titleLength: 0, description: "", descriptionLength: 0,
        h1s: [], headings: [], canonical: "", noindex: false, robotsMeta: "", viewport: false,
        ogTitle: false, ogDescription: false, twitterCard: false, structuredData: [], textLength: 0,
        contentHash: "", internalLinks: [], externalLinks: [], images: [], issues: [{
          type: response.error === "timeout" ? "page_timeout" : "page_unavailable",
          severity: response.error === "timeout" ? "warning" : "error",
          title: response.error === "timeout" ? "Page request timed out" : `Page returned HTTP ${response.status || "network error"}`,
          recommendation: "Check that the page is publicly reachable and responds with HTML.", priority: "High"
        }]
      });
      job.pagesScanned = pages.length;
      job.progress = Math.min(85, Math.round(pages.length / (scope === "page" ? 1 : maxPages) * 70));
      continue;
    }

    const html = renderer ? await renderer.render(response.url, response.data) : response.data;
    const page = analyzePage(html, response.url, origin);
    page.status = response.status;
    page.redirects = response.redirects;
    pages.push(page);
    if (page.canonical) canonicalCounts.set(page.canonical, (canonicalCounts.get(page.canonical) || 0) + 1);
    for (const link of [...page.internalLinks, ...page.externalLinks]) {
      const key = `link:${link.url}`;
      if (!targets.has(key)) targets.set(key, { url: link.url, type: "link", source: page.url, anchor: link.anchor });
    }
    if (renderer) await renderer.close();
    for (const image of page.images) {
      const key = `image:${image.url}`;
      if (!targets.has(key)) targets.set(key, { url: image.url, type: "image", source: page.url, anchor: "" });
      else if (targets.get(key).type === "image" && !targets.get(key).source.includes(page.url)) {
        targets.get(key).source += `, ${page.url}`;
      }
    }
    if (scope === "site") {
      for (const link of page.internalLinks) {
        if (new URL(link.url).origin === origin && !queued.has(link.url) && queue.length + pages.length < maxPages * 4) {
          queued.add(link.url);
          queue.push(link.url);
        }
      }
    }
    job.pagesScanned = pages.length;
    job.progress = Math.min(80, Math.round(pages.length / (scope === "page" ? 1 : maxPages) * 65));
  }

  job.progress = 82;
  const duplicateTitles = new Map();
  const duplicateDescriptions = new Map();
  const duplicateContent = new Map();
  for (const page of pages) {
    if (page.title) duplicateTitles.set(page.title.toLowerCase(), (duplicateTitles.get(page.title.toLowerCase()) || 0) + 1);
    if (page.description) duplicateDescriptions.set(page.description.toLowerCase(), (duplicateDescriptions.get(page.description.toLowerCase()) || 0) + 1);
    if (page.contentHash) duplicateContent.set(page.contentHash, (duplicateContent.get(page.contentHash) || 0) + 1);
  }
  for (const page of pages) {
    if (page.title && duplicateTitles.get(page.title.toLowerCase()) > 1) addIssue(page, "duplicate_title", "warning", "Duplicate page title", "Write a distinct title that reflects this page's content.", "Medium");
    if (page.description && duplicateDescriptions.get(page.description.toLowerCase()) > 1) addIssue(page, "duplicate_description", "warning", "Duplicate meta description", "Write a unique description for this page.", "Medium");
    if (page.contentHash && duplicateContent.get(page.contentHash) > 1) addIssue(page, "duplicate_content", "warning", "Identical visible text detected on another page", "Review duplicate pages and consolidate or differentiate their content.", "Medium");
    if (page.canonical && canonicalCounts.get(page.canonical) > 1) addIssue(page, "duplicate_canonical", "warning", "Canonical URL is shared by multiple pages", "Confirm these pages are true duplicates and point canonical tags to the intended preferred page.", "Low");
  }

  const targetList = [...targets.values()].slice(0, 500);
  const checks = [];
  for (let i = 0; i < targetList.length; i += 1) {
    const target = targetList[i];
    let response;
    try {
      response = await safeRequest(target.url, { method: "HEAD", timeout: 8000 });
      if (response.status === 405 || response.status === 501) {
        const fallback = await safeRequest(target.url, { timeout: 8000, maxContentLength: 256 * 1024 });
        response = { ...fallback, redirects: [...(response.redirects || []), ...(fallback.redirects || [])] };
      }
    } catch (error) {
      response = { status: 0, redirects: [], error: error.message };
    }
    checks.push({
      ...target,
      status: response.status,
      contentLength: Number(response.headers && response.headers["content-length"]) || null,
      redirects: response.redirects || [],
      networkError: response.error || null
    });
    if (i % 20 === 0) job.progress = 82 + Math.round((i / Math.max(1, targetList.length)) * 13);
  }

  job.progress = 96;
  const images = pages.flatMap((page) => page.images.map((image) => {
    const check = checks.find((item) => item.type === "image" && item.url === image.url);
    return {
      ...image,
      status: check ? check.status : null,
      sizeBytes: check ? check.contentLength : null,
      restricted: Boolean(check && check.status === 403),
      broken: Boolean(check && failureStatus(check.status) && check.status !== 403)
    };
  }));
  const duplicatedAlts = new Map();
  for (const image of images) if (image.alt) duplicatedAlts.set(image.alt.toLowerCase(), (duplicatedAlts.get(image.alt.toLowerCase()) || 0) + 1);
  for (const image of images) {
    image.duplicateAlt = Boolean(image.alt && duplicatedAlts.get(image.alt.toLowerCase()) > 1);
    image.poorAlt = Boolean(image.alt && (image.alt.length < 3 || image.alt.length > 160 || /^(image|img|photo|picture)[\s_-]*\d*$/i.test(image.alt)));
    image.suggestion = image.altState === "missing" && !image.decorative
      ? `Describe the image's subject and context${image.width && image.height ? ` (${image.width} × ${image.height})` : ""}.`
      : null;
  }
  const linkResults = checks.filter((check) => check.type === "link").map((check) => ({
    ...check,
    classification: check.status === 0
      ? check.networkError === "timeout" ? "timeout" : check.networkError === "redirect_loop" ? "redirect_loop" : "network_error"
      : check.status === 403 ? "restricted" : failureStatus(check.status) ? "broken" : "ok",
    redirectChain: check.redirects.length > 1
  }));
  const issues = pages.flatMap((page) => page.issues.map((item) => ({ ...item, pageUrl: page.url })));
  if (!pages.length) {
    issues.push({
      type: "no_pages_scanned",
      severity: "error",
      title: "No pages were scanned",
      pageUrl: startUrl,
      recommendation: "Check the submitted URL and robots.txt rules, then confirm the website is publicly reachable.",
      priority: "High"
    });
  }
  for (const image of images) {
    if (image.altState === "missing") issues.push({ type: "missing_alt", severity: "error", title: "Image alt attribute is missing", pageUrl: image.pageUrl, recommendation: "Add concise, contextual alt text for informative images. Decorative images may use alt=\"\".", priority: "High" });
    if (image.broken) issues.push({ type: "broken_image", severity: "error", title: "Image request failed", pageUrl: image.pageUrl, recommendation: "Restore the image, correct its URL, or remove the broken reference.", priority: "High" });
    if (image.restricted) issues.push({ type: "restricted_image", severity: "warning", title: "Image request was access-restricted (HTTP 403)", pageUrl: image.pageUrl, recommendation: "Verify the image is publicly available; it is not counted as a confirmed broken image.", priority: "Low" });
    if (image.sizeBytes >= 500 * 1024) issues.push({ type: "oversized_image", severity: "warning", title: `Image is large (${Math.round(image.sizeBytes / 1024)} KB)`, pageUrl: image.pageUrl, recommendation: "Resize to the rendered dimensions and compress or convert to a modern image format; verify visual quality.", priority: "Medium" });
    if (image.duplicateAlt) issues.push({ type: "duplicate_alt", severity: "warning", title: "Alt text is repeated on multiple images", pageUrl: image.pageUrl, recommendation: "Make each informative image's alt text specific to its content; keep decorative images empty.", priority: "Low" });
    if (image.poorAlt) issues.push({ type: "poor_alt", severity: "warning", title: "Alt text may be low quality", pageUrl: image.pageUrl, recommendation: "Replace generic or excessively long text with a concise description of the image's purpose.", priority: "Medium" });
  }
  for (const link of linkResults) {
    if (link.classification === "broken") issues.push({ type: "broken_link", severity: "error", title: `Link returned HTTP ${link.status}`, pageUrl: link.source, destination: link.url, recommendation: "Update the destination URL, remove the link, or restore the target page.", priority: "High" });
    if (link.classification === "timeout") issues.push({ type: "link_timeout", severity: "warning", title: "Link check timed out", pageUrl: link.source, destination: link.url, recommendation: "Retry manually; this is not counted as a confirmed broken link.", priority: "Low" });
    if (link.classification === "restricted") issues.push({ type: "restricted_link", severity: "warning", title: "Destination access is restricted (HTTP 403)", pageUrl: link.source, destination: link.url, recommendation: "Verify the destination in a normal browser; restricted access is not confirmed as a broken page.", priority: "Low" });
    if (link.classification === "redirect_loop") issues.push({ type: "redirect_loop", severity: "error", title: "Redirect loop detected", pageUrl: link.source, destination: link.url, recommendation: "Remove the circular redirect and point the URL to a final destination.", priority: "High" });
    if (link.classification === "network_error") issues.push({ type: "link_network_error", severity: "warning", title: "Destination could not be checked", pageUrl: link.source, destination: link.url, recommendation: "Retry this destination manually; DNS, TLS or network filtering may have prevented a status check.", priority: "Low" });
    if (link.redirects.length === 1) issues.push({ type: "redirect", severity: "warning", title: "Link redirects to another URL", pageUrl: link.source, destination: link.url, recommendation: "Update the source link to point directly to the final destination.", priority: "Low" });
    if (link.redirects.length > 1) issues.push({ type: "redirect_chain", severity: "warning", title: `${link.redirects.length} redirects detected`, pageUrl: link.source, destination: link.url, recommendation: "Update the source to link directly to the final destination and reduce redirect hops.", priority: "Medium" });
  }

  const performance = await getPageSpeed(startUrl);
  const siteHttps = initial.protocol === "https:";
  const tlsVerified = siteHttps && pages.some((page) => page.status >= 200 && page.status < 400);
  if (!siteHttps) issues.push({ type: "not_https", severity: "error", title: "Website is not using HTTPS", pageUrl: startUrl, recommendation: "Serve the site over HTTPS and redirect HTTP URLs to their secure equivalents.", priority: "High" });
  const issueCounts = {
    critical: issues.filter((item) => item.severity === "error").length,
    warnings: issues.filter((item) => item.severity === "warning").length,
    passed: Math.max(0, pages.length * 8 - issues.length)
  };
  issues.forEach((item) => { item.scoreImpact = item.severity === "error" ? 5 : 2; });
  const score = Math.max(0, Math.min(100, 100 - issues.reduce((total, item) => total + item.scoreImpact, 0)));
  const sitemapUrls = [...new Set([...robots.sitemaps, new URL("/sitemap.xml", startUrl).href])];
  const sitemapResults = [];
  for (const sitemapUrl of sitemapUrls.slice(0, 3)) {
    try {
      const response = await safeRequest(sitemapUrl, { timeout: 7000, maxContentLength: 512 * 1024 });
      sitemapResults.push({ url: sitemapUrl, status: response.status, available: response.status >= 200 && response.status < 300 });
    } catch (error) {
      sitemapResults.push({ url: sitemapUrl, status: 0, available: false, error: error.message });
    }
    if (sitemapResults.some((result) => result.available)) break;
  }
  const passedPageChecks = pages.reduce((total, page) => total + [
    Boolean(page.title && page.titleLength <= 60),
    Boolean(page.description && page.descriptionLength <= 160),
    page.h1s.length === 1,
    Boolean(page.canonical),
    page.viewport,
    page.ogTitle && page.ogDescription,
    page.twitterCard,
    page.structuredData.length > 0,
    page.textLength >= 300
  ].filter(Boolean).length, 0);
  const passedImageChecks = images.reduce((total, image) => total + [
    image.altState !== "missing",
    !image.broken && !image.restricted,
    image.sizeBytes !== null && image.sizeBytes < 500 * 1024
  ].filter(Boolean).length, 0);
  const passedLinkChecks = linkResults.filter((link) => link.classification === "ok" && !link.redirects.length).length;
  const passedTechnicalChecks = [robots.available, sitemapResults.some((item) => item.available), tlsVerified].filter(Boolean).length;
  const report = {
    siteUrl: startUrl, scope, generatedAt: new Date().toISOString(), score, pagesScanned: pages.length, tlsVerified,
    requestedPageLimit: maxPages, robots, sitemap: sitemapResults,
    pages, images, links: linkResults, issues,
    issueCounts: {
      ...issueCounts,
      passed: passedPageChecks + passedImageChecks + passedLinkChecks + passedTechnicalChecks
    },
    summary: {
      totalImages: images.length, missingAlt: images.filter((image) => image.altState === "missing").length,
      emptyAlt: images.filter((image) => image.altState === "empty").length,
      brokenImages: images.filter((image) => image.broken).length,
      brokenLinks: linkResults.filter((link) => link.classification === "broken").length,
      timeouts: linkResults.filter((link) => link.classification === "timeout").length,
      restricted: linkResults.filter((link) => link.classification === "restricted").length,
      missingTitles: pages.filter((page) => !page.title).length,
      missingDescriptions: pages.filter((page) => !page.description).length
    },
    performance
  };
  job.report = report;
  job.progress = 100;
  job.status = "completed";
}

function addIssue(page, type, severity, title, recommendation, priority) {
  page.issues.push({ type, severity, title, recommendation, priority });
}

async function getPageSpeed(url) {
  if (!process.env.PAGESPEED_API_KEY) return { available: false, note: "Set PAGESPEED_API_KEY to request Google PageSpeed Insights." };
  try {
    const { data } = await require("axios").get("https://www.googleapis.com/pagespeedonline/v5/runPagespeed", {
      params: { url, key: process.env.PAGESPEED_API_KEY, category: ["PERFORMANCE", "ACCESSIBILITY", "SEO"], strategy: "MOBILE" },
      timeout: 25000
    });
    const categories = data.lighthouseResult && data.lighthouseResult.categories || {};
    const audits = data.lighthouseResult && data.lighthouseResult.audits || {};
    return {
      available: true,
      scores: Object.fromEntries(Object.entries(categories).map(([key, value]) => [key, Math.round(value.score * 100)])),
      coreWebVitals: Object.fromEntries(["largest-contentful-paint", "cumulative-layout-shift", "total-blocking-time"].map((key) => [key, audits[key] && audits[key].displayValue || "Not reported"]))
    };
  } catch (error) {
    return { available: false, note: `PageSpeed Insights request failed: ${error.response && error.response.status || error.code || "request error"}` };
  }
}

module.exports = { startAudit };

async function createRenderer() {
  let chromium;
  try {
    ({ chromium } = require("playwright"));
  } catch {
    const error = new Error("JavaScript rendering requires Playwright. Run `npx playwright install chromium` after npm install.");
    error.status = 503;
    throw error;
  }
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (cause) {
    const error = new Error("The Playwright Chromium browser is unavailable. Run `npx playwright install chromium`.");
    error.status = 503;
    throw error;
  }
  const context = await browser.newContext({ serviceWorkers: "block" });
  let resources = 0;
  await context.route("**/*", async (route) => {
    resources += 1;
    if (resources > 120) return route.abort();
    const requestUrl = route.request().url();
    if (!/^https?:\/\//i.test(requestUrl)) return route.abort();
    try {
      const response = await safeRequest(requestUrl, {
        responseType: "arraybuffer",
        accept: route.request().headers().accept || "*/*",
        timeout: 8000,
        maxContentLength: 2 * 1024 * 1024
      });
      if (!response.status || response.status >= 400) return route.abort();
      const headers = {};
      if (response.headers["content-type"]) headers["content-type"] = response.headers["content-type"];
      await route.fulfill({ status: response.status, headers, body: response.data });
    } catch {
      await route.abort();
    }
  });
  return {
    async render(url, fallbackHtml) {
      resources = 0;
      const page = await context.newPage();
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25000 });
        await page.waitForTimeout(1000);
        return await page.content();
      } catch {
        return fallbackHtml;
      } finally {
        await page.close();
      }
    },
    async close() {
      await browser.close();
    }
  };
}
