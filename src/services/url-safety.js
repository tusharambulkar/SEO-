const dns = require("dns").promises;
const ipaddr = require("ipaddr.js");
const axios = require("axios");
const http = require("http");
const https = require("https");

function isPublicAddress(address) {
  try {
    let parsed = ipaddr.parse(address);
    if (parsed.kind() === "ipv6" && parsed.isIPv4MappedAddress()) parsed = parsed.toIPv4Address();
    return parsed.range() === "unicast";
  } catch {
    return false;
  }
}

async function validateAndResolve(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    const error = new Error("Enter a valid absolute URL.");
    error.status = 400;
    throw error;
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    const error = new Error("Only public HTTP/HTTPS URLs without embedded credentials are supported.");
    error.status = 400;
    throw error;
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    const error = new Error("Private, local, and reserved hosts cannot be scanned.");
    error.status = 400;
    throw error;
  }

  let addresses;
  if (ipaddr.isValid(hostname)) {
    addresses = [{ address: hostname, family: ipaddr.parse(hostname).kind() === "ipv4" ? 4 : 6 }];
  } else {
    try {
      addresses = await dns.lookup(hostname, { all: true, verbatim: true });
    } catch {
      const error = new Error("The website hostname could not be resolved.");
      error.status = 422;
      throw error;
    }
  }
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
    const error = new Error("Private or reserved IP addresses cannot be scanned.");
    error.status = 400;
    throw error;
  }
  return { url, address: addresses[0] };
}

async function safeRequest(rawUrl, options = {}) {
  let current = rawUrl;
  const redirects = [];
  const visited = new Set();
  const timeout = Number(process.env.REQUEST_TIMEOUT_MS) || 12000;
  for (let hop = 0; hop <= 8; hop += 1) {
    const safe = await validateAndResolve(current);
    const normalized = safe.url.href;
    if (visited.has(normalized)) {
      return { status: 0, url: normalized, redirects, error: "redirect_loop", headers: {}, data: null };
    }
    visited.add(normalized);
    const lookup = (_hostname, _opts, callback) => {
      callback(null, safe.address.address, safe.address.family);
    };
    const agentOptions = { lookup };
    const response = await axios.request({
      url: normalized,
      method: options.method || "GET",
      headers: {
        "User-Agent": process.env.USER_AGENT || "SiteAuditBot/1.0",
        Accept: options.accept || "text/html,application/xhtml+xml,*/*;q=0.8"
      },
      timeout: options.timeout || timeout,
      maxRedirects: 0,
      validateStatus: () => true,
      responseType: options.responseType || "text",
      maxContentLength: options.maxContentLength || 2 * 1024 * 1024,
      proxy: false,
      httpAgent: new http.Agent(agentOptions),
      httpsAgent: new https.Agent(agentOptions)
    }).catch((error) => {
      if (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT") {
        return { status: 0, data: null, headers: {}, requestError: "timeout" };
      }
      return { status: 0, data: null, headers: {}, requestError: error.code || "network_error" };
    });

    if (response.status >= 300 && response.status < 400 && response.headers.location) {
      const next = new URL(response.headers.location, normalized).href;
      redirects.push({ url: normalized, status: response.status, destination: next });
      current = next;
      continue;
    }
    return {
      status: response.status,
      url: normalized,
      redirects,
      headers: response.headers,
      data: response.data,
      error: response.requestError || null
    };
  }
  return { status: 0, url: current, redirects, error: "too_many_redirects", headers: {}, data: null };
}

module.exports = { safeRequest, validateAndResolve, isPublicAddress };
