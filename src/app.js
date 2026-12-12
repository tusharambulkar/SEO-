const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { startAudit } = require("./services/audit");
const { exportAudit } = require("./services/export");
const { validateAndResolve, safeRequest } = require("./services/url-safety");

const MAX_JOBS = 30;
const JOB_TTL = 60 * 60 * 1000;
const MAX_ACTIVE_JOBS = 3;
const RATE_LIMIT_WINDOW = 10 * 60 * 1000;
const RATE_LIMIT_REQUESTS = 8;

function createApp() {
  const app = express();
  const jobs = new Map();
  const rateLimits = new Map();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "20kb" }));
  app.use("/vendor/chart.js", express.static(path.join(__dirname, "..", "node_modules", "chart.js", "dist")));
  app.use(express.static(path.join(__dirname, "..", "public")));

  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));

  app.post("/api/audits", async (req, res) => {
    const url = typeof req.body.url === "string" ? req.body.url.trim() : "";
    const scope = req.body.scope === "site" ? "site" : "page";
    const configuredLimit = Number(process.env.MAX_CRAWL_PAGES) || 200;
    const askedLimit = Number(req.body.maxPages) || 25;
    const maxPages = Math.max(1, Math.min(askedLimit, configuredLimit, 200));
    if (!url || url.length > 2048) {
      return res.status(400).json({ error: "Enter a valid website URL (maximum 2,048 characters)." });
    }
    const now = Date.now();
    const clientKey = req.ip || req.socket.remoteAddress || "unknown";
    const recent = (rateLimits.get(clientKey) || []).filter((timestamp) => now - timestamp < RATE_LIMIT_WINDOW);
    if (recent.length >= RATE_LIMIT_REQUESTS) {
      return res.status(429).json({ error: "Audit rate limit reached. Try again in a few minutes." });
    }
    const activeJobs = [...jobs.values()].filter((item) => item.status === "queued" || item.status === "running").length;
    if (activeJobs >= MAX_ACTIVE_JOBS) {
      return res.status(503).json({ error: "The audit service is busy. Please retry shortly." });
    }
    try {
      await validateAndResolve(url);
    } catch (error) {
      return res.status(error.status || 422).json({ error: error.message || "The URL could not be validated." });
    }

    const id = crypto.randomUUID();
    const renderJavaScript = req.body.renderJavaScript === true;
    const job = {
      id, status: "queued", progress: 0, pagesScanned: 0, maxPages, scope,
      renderJavaScript, startedAt: new Date().toISOString(), report: null, error: null
    };
    recent.push(now);
    rateLimits.set(clientKey, recent);
    jobs.set(id, job);
    if (jobs.size > MAX_JOBS) {
      const oldest = [...jobs.values()].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))[0];
      if (oldest && oldest.id !== id) jobs.delete(oldest.id);
      else {
        const nextOldest = [...jobs.values()].filter((item) => item.id !== id).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))[0];
        if (nextOldest) jobs.delete(nextOldest.id);
      }
    }
    startAudit({ url, scope, maxPages, renderJavaScript, job }).catch((error) => {
      job.status = "failed";
      job.error = error.message || "The audit could not be completed.";
    });
    res.status(202).json({ id });
  });

  app.get("/api/audits/:id", (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: "Audit not found or expired." });
    const { report, ...state } = job;
    res.json({ ...state, report: report || undefined });
  });

  app.get("/api/audits/:id/image-preview", async (req, res, next) => {
    try {
      const job = jobs.get(req.params.id);
      const imageUrl = typeof req.query.url === "string" ? req.query.url : "";
      if (!job || job.status !== "completed" || !job.report || !job.report.images.some((image) => image.url === imageUrl)) {
        return res.status(404).json({ error: "Image preview not found." });
      }
      const response = await safeRequest(imageUrl, { responseType: "arraybuffer", maxContentLength: 2 * 1024 * 1024 });
      const contentType = String(response.headers["content-type"] || "").split(";")[0].toLowerCase();
      if (response.status < 200 || response.status >= 300 || !/^image\/(avif|gif|jpeg|png|webp)$/.test(contentType)) {
        return res.status(422).json({ error: "Image preview is unavailable or uses an unsupported format." });
      }
      res.set({
        "Content-Type": contentType,
        "Content-Length": response.data.length,
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox"
      });
      res.send(response.data);
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/audits/:id/export/:format", async (req, res, next) => {
    try {
      const job = jobs.get(req.params.id);
      if (!job || job.status !== "completed" || !job.report) {
        return res.status(404).json({ error: "Completed audit not found." });
      }
      await exportAudit(req, res, job.report, req.params.format);
    } catch (error) {
      next(error);
    }
  });

  app.use((error, _req, res, _next) => {
    console.error(error);
    if (res.headersSent) return;
    res.status(error.status || 500).json({ error: error.status ? error.message : "An unexpected server error occurred." });
  });

  setInterval(() => {
    const cutoff = Date.now() - JOB_TTL;
    for (const [id, job] of jobs) {
      if (Date.parse(job.startedAt) < cutoff) jobs.delete(id);
    }
    for (const [client, timestamps] of rateLimits) {
      const recent = timestamps.filter((timestamp) => Date.now() - timestamp < RATE_LIMIT_WINDOW);
      if (recent.length) rateLimits.set(client, recent);
      else rateLimits.delete(client);
    }
  }, 10 * 60 * 1000).unref();
  return app;
}

module.exports = { createApp };
