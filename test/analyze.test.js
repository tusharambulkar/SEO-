const test = require("node:test");
const assert = require("node:assert/strict");
const { analyzePage } = require("../src/services/analyze");

test("distinguishes missing and empty alt attributes and detects page SEO signals", () => {
  const html = `<!doctype html><html><head><title>Example page</title>
    <meta name="description" content="A useful page"><meta name="viewport" content="width=device-width">
    <link rel="canonical" href="/preferred"></head><body>
    <h1>Primary subject</h1><h3>Skipped level</h3>
    <img src="/summer-sale-product.jpg"><img src="/decoration.svg" alt="">
    <p>${"Useful original page content. ".repeat(20)}</p></body></html>`;
  const page = analyzePage(html, "https://example.com/page", "https://example.com");

  assert.equal(page.images[0].altState, "missing");
  assert.equal(page.images[1].altState, "empty");
  assert.equal(page.images[1].decorative, false);
  assert.match(page.images[0].suggestion, /summer sale product/i);
  assert.equal(page.canonical, "https://example.com/preferred");
  assert.equal(page.viewport, true);
  assert.equal(page.h1s.length, 1);
  assert.equal(page.issues.some((item) => item.type === "heading_hierarchy"), true);
  assert.equal(page.issues.some((item) => item.type === "missing_title"), false);
});

test("does not fail when a page has a malformed canonical URL", () => {
  const page = analyzePage('<link rel="canonical" href="http://[invalid">', "https://example.com/", "https://example.com");
  assert.equal(page.canonical, "");
});
