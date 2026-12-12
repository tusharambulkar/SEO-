const cheerio = require("cheerio");
const crypto = require("crypto");

const text = (value) => (value || "").replace(/\s+/g, " ").trim();
const hash = (value) => crypto.createHash("sha1").update(value).digest("hex");

function analyzePage(html, pageUrl, baseUrl) {
  const $ = cheerio.load(html);
  const title = text($("title").first().text());
  const description = text($('meta[name="description" i]').attr("content"));
  const h1s = $("h1").map((_, element) => text($(element).text())).get();
  const headings = $("h1,h2,h3,h4,h5,h6").map((_, element) => ({
    level: Number(element.tagName.slice(1)),
    text: text($(element).text())
  })).get();
  const canonical = $('link[rel~="canonical" i]').first().attr("href") || "";
  const robotsMeta = $('meta[name="robots" i],meta[name="googlebot" i]')
    .map((_, el) => ($(el).attr("content") || "").toLowerCase()).get().join(",");
  const links = [];
  $("a[href]").each((_, element) => {
    const raw = $(element).attr("href");
    try {
      const url = new URL(raw, pageUrl);
      if (["http:", "https:"].includes(url.protocol)) {
        url.hash = "";
        links.push({ url: url.href, anchor: text($(element).text()) || text($(element).attr("aria-label")) });
      }
    } catch {}
  });
  const images = [];
  $("img").each((_, element) => {
    const raw = $(element).attr("src") || $(element).attr("data-src") || $(element).attr("data-lazy-src");
    if (!raw) return;
    try {
      const url = new URL(raw, pageUrl);
      if (!["http:", "https:"].includes(url.protocol)) return;
      const altPresent = Object.prototype.hasOwnProperty.call(element.attribs, "alt");
      const alt = altPresent ? text($(element).attr("alt")) : null;
      images.push({
        url: url.href,
        pageUrl,
        alt,
        altState: !altPresent ? "missing" : alt === "" ? "empty" : "present",
        width: Number($(element).attr("width")) || null,
        height: Number($(element).attr("height")) || null,
        loading: $(element).attr("loading") || null,
        decorative: altPresent && alt === "" && (/decorative|spacer|divider|icon/i.test($(element).attr("class") || "") || $(element).attr("role") === "presentation"),
        suggestion: !altPresent ? suggestAlt(url.href) : null
      });
    } catch {}
  });
  const viewport = $('meta[name="viewport" i]').attr("content") || "";
  const ogTitle = $('meta[property="og:title"]').attr("content") || "";
  const ogDescription = $('meta[property="og:description"]').attr("content") || "";
  const twitterCard = $('meta[name="twitter:card"]').attr("content") || "";
  const structuredData = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const data = JSON.parse($(el).text());
      const types = Array.isArray(data) ? data : [data];
      types.forEach((item) => {
        const type = item && item["@type"];
        if (type) structuredData.push(...(Array.isArray(type) ? type : [type]));
      });
    } catch {
      structuredData.push("Invalid JSON-LD");
    }
  });
  const bodyText = text($("body").text());
  const headingsOutOfOrder = headings.some((heading, index) => index > 0 && heading.level > headings[index - 1].level + 1);
  const pageIssues = [];
  const parsedPageUrl = new URL(pageUrl);
  if (pageUrl.length > 120 || /_/.test(parsedPageUrl.pathname)) {
    pageIssues.push(issue("url_structure", "warning", "URL may be difficult to read", "Prefer concise, descriptive URLs; use hyphens between words and avoid unnecessary parameters.", "Low"));
  }
  if (!title) pageIssues.push(issue("missing_title", "error", "Page title is missing", "Add a unique, descriptive title tag, ideally about 30–60 characters.", "High"));
  else if (title.length > 60) pageIssues.push(issue("long_title", "warning", `Title is ${title.length} characters`, "Shorten the title to roughly 30–60 characters while keeping the main topic.", "Medium"));
  if (!description) pageIssues.push(issue("missing_description", "error", "Meta description is missing", "Add a unique summary of the page, generally 120–160 characters.", "High"));
  else if (description.length > 160) pageIssues.push(issue("long_description", "warning", `Description is ${description.length} characters`, "Tighten the description to around 120–160 characters.", "Low"));
  if (!h1s.length) pageIssues.push(issue("missing_h1", "error", "H1 heading is missing", "Add one clear H1 describing the page's main subject.", "High"));
  if (h1s.length > 1) pageIssues.push(issue("multiple_h1", "warning", `${h1s.length} H1 headings found`, "Review the heading outline and keep one primary H1 when it fits the content.", "Medium"));
  if (headingsOutOfOrder) pageIssues.push(issue("heading_hierarchy", "warning", "Heading levels skip a level", "Use headings in logical order (for example H2 then H3) to improve structure and accessibility.", "Low"));
  if (!canonical) pageIssues.push(issue("missing_canonical", "warning", "Canonical URL is missing", "Add an absolute canonical link for the preferred page URL.", "Medium"));
  if (!viewport) pageIssues.push(issue("missing_viewport", "warning", "Viewport meta tag is missing", 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.', "Medium"));
  if (!ogTitle || !ogDescription) pageIssues.push(issue("missing_open_graph", "warning", "Open Graph metadata is incomplete", "Add og:title and og:description so shared links have a clear preview.", "Low"));
  if (!twitterCard) pageIssues.push(issue("missing_twitter_card", "warning", "Twitter Card metadata is missing", "Add a twitter:card value and relevant preview metadata.", "Low"));
  if (!structuredData.length) pageIssues.push(issue("missing_schema", "warning", "Structured data was not detected", "Add valid Schema.org JSON-LD where it accurately describes this content.", "Low"));
  if (bodyText.length < 300) pageIssues.push(issue("thin_content", "warning", `Only ${bodyText.length} visible text characters detected`, "Confirm this page has enough useful, original content for its purpose.", "Medium"));

  let canonicalUrl = "";
  if (canonical) {
    try { canonicalUrl = new URL(canonical, pageUrl).href; } catch {}
  }
  return {
    url: pageUrl, status: 200, title, titleLength: title.length, description, descriptionLength: description.length,
    h1s, headings, canonical: canonicalUrl,
    noindex: /(^|,)\s*noindex\b/.test(robotsMeta), robotsMeta, viewport: Boolean(viewport),
    ogTitle: Boolean(ogTitle), ogDescription: Boolean(ogDescription), twitterCard: Boolean(twitterCard),
    structuredData, textLength: bodyText.length, contentHash: hash(bodyText.toLowerCase()),
    internalLinks: links.filter((link) => new URL(link.url).origin === baseUrl),
    externalLinks: links.filter((link) => new URL(link.url).origin !== baseUrl),
    images, issues: pageIssues,
    resources: {
      scripts: $("script[src]").length,
      stylesheets: $('link[rel="stylesheet"][href]').length,
      lazyImages: images.filter((image) => image.loading === "lazy").length
    }
  };
}

function issue(type, severity, title, recommendation, priority) {
  return { type, severity, title, recommendation, priority };
}

module.exports = { analyzePage };

function suggestAlt(imageUrl) {
  let filename = "";
  try { filename = decodeURIComponent(new URL(imageUrl).pathname.split("/").pop() || ""); } catch {}
  const words = filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\b\d+\b/g, "").replace(/\s+/g, " ").trim();
  if (words && !/^(image|img|photo|picture|dsc|screenshot)$/i.test(words)) {
    return `Filename-based draft: "${words}". Confirm it accurately describes the image and its page context.`;
  }
  return "Describe the image's subject and purpose in this page context; verify the image before writing alt text.";
}
