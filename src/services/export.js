function csvEscape(value) {
  const raw = Array.isArray(value) ? value.join("; ") : value == null ? "" : String(value);
  return `"${raw.replace(/"/g, '""')}"`;
}

async function exportAudit(req, res, report, format) {
  if (format === "csv") {
    const columns = ["severity", "scoreImpact", "priority", "type", "title", "pageUrl", "destination", "recommendation"];
    const rows = [columns, ...report.issues.map((item) => columns.map((column) => item[column] || ""))];
    res.type("text/csv").attachment("seo-audit-report.csv").send(rows.map((row) => row.map(csvEscape).join(",")).join("\r\n"));
    return;
  }
  if (format === "xlsx") {
    const ExcelJS = require("exceljs");
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "SiteAudit";
    const summary = workbook.addWorksheet("Overview");
    summary.addRows([["SEO Audit Report"], ["Website", report.siteUrl], ["Score", report.score], ["Pages scanned", report.pagesScanned], ["Generated", report.generatedAt]]);
    const issues = workbook.addWorksheet("Issues");
    issues.columns = [
      { header: "Severity", key: "severity", width: 14 }, { header: "Priority", key: "priority", width: 14 },
      { header: "Score impact", key: "scoreImpact", width: 14 },
      { header: "Type", key: "type", width: 24 }, { header: "Issue", key: "title", width: 36 },
      { header: "Page URL", key: "pageUrl", width: 48 }, { header: "Destination", key: "destination", width: 48 },
      { header: "Recommendation", key: "recommendation", width: 72 }
    ];
    issues.addRows(report.issues);
    issues.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    issues.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF202B42" } };
    const images = workbook.addWorksheet("Images");
    images.columns = ["Image URL", "Page URL", "Alt text", "Alt state", "Status", "Decorative"].map((header) => ({ header, key: header, width: 36 }));
    images.addRows(report.images.map((image) => ({
      "Image URL": image.url, "Page URL": image.pageUrl, "Alt text": image.alt, "Alt state": image.altState,
      Status: image.status, Decorative: image.decorative ? "Yes" : "No"
    })));
    res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").attachment("seo-audit-report.xlsx");
    await workbook.xlsx.write(res);
    res.end();
    return;
  }
  if (format === "pdf") {
    const PDFDocument = require("pdfkit");
    const doc = new PDFDocument({ margin: 48, size: "A4", bufferPages: true });
    res.type("application/pdf").attachment("seo-audit-report.pdf");
    doc.pipe(res);
    doc.fontSize(22).fillColor("#202b42").text("SEO Audit Report");
    doc.moveDown().fontSize(11).fillColor("#566176").text(`Website: ${report.siteUrl}`);
    doc.text(`Score: ${report.score}/100   |   Pages scanned: ${report.pagesScanned}`);
    doc.text(`Generated: ${report.generatedAt}`);
    doc.moveDown().fontSize(15).fillColor("#202b42").text(`Issues (${report.issues.length})`);
    report.issues.slice(0, 400).forEach((item, index) => {
      doc.moveDown(0.5).fontSize(10).fillColor(item.severity === "error" ? "#b42318" : "#b54708")
        .text(`${index + 1}. [${item.priority || "Low"} / ${item.severity} / -${item.scoreImpact} points] ${item.title}`);
      doc.fontSize(9).fillColor("#566176").text(`Page: ${item.pageUrl || "Site-wide"}`);
      if (item.destination) doc.text(`Destination: ${item.destination}`);
      doc.text(`Recommendation: ${item.recommendation}`, { lineGap: 2 });
      if (doc.y > 700) doc.addPage();
    });
    doc.end();
    return;
  }
  res.status(400).json({ error: "Choose csv, xlsx, or pdf." });
}

module.exports = { exportAudit };
