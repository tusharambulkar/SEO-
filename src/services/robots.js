const { safeRequest } = require("./url-safety");

async function readRobots(siteUrl) {
  const robotsUrl = new URL("/robots.txt", siteUrl).href;
  let response;
  try {
    response = await safeRequest(robotsUrl, { timeout: 8000, maxContentLength: 256 * 1024 });
  } catch (error) {
    response = { status: 0, data: null, error: error.message };
  }
  const available = response.status >= 200 && response.status < 300;
  const rules = [];
  let active = false;
  let crawlDelay = 0;
  if (available && typeof response.data === "string") {
    for (const line of response.data.split(/\r?\n/)) {
      const clean = line.split("#")[0].trim();
      const match = clean.match(/^([^:]+):\s*(.*)$/);
      if (!match) continue;
      const key = match[1].toLowerCase();
      const value = match[2].trim();
      if (key === "user-agent") {
        active = value === "*" || /siteauditbot/i.test(value);
      } else if (active && (key === "allow" || key === "disallow") && value) {
        rules.push({ type: key, path: value });
      } else if (active && key === "crawl-delay") {
        crawlDelay = Math.min(10, Math.max(crawlDelay, Number(value) || 0));
      }
    }
  }
  return {
    url: robotsUrl,
    available,
    status: response.status,
    error: response.error || null,
    rules,
    crawlDelay,
    sitemaps: available && typeof response.data === "string"
      ? [...response.data.matchAll(/^sitemap:\s*(\S+)/gim)].map((match) => match[1])
      : []
  };
}

function isAllowed(pathname, rules) {
  const applicable = rules.filter((rule) => pathname.startsWith(rule.path));
  if (!applicable.length) return true;
  applicable.sort((a, b) => b.path.length - a.path.length);
  return applicable[0].type === "allow";
}

module.exports = { readRobots, isAllowed };
