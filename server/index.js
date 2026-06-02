import "dotenv/config";
import express from "express";
import cors from "cors";
import XLSX from "xlsx";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ── Configurable file path ────────────────────────────────────────────────────
// Set TRADES_FILE_PATH in your environment (or a .env file) to point at your
// OneDrive-synced xlsx, e.g.:
//   TRADES_FILE_PATH=C:\Users\USERNAME\OneDrive\TradingJournal\trades.xlsx
// When the variable is not set, the local server/trades.xlsx is used.
const XLSX_PATH = process.env.TRADES_FILE_PATH
  ? path.resolve(process.env.TRADES_FILE_PATH)
  : path.join(__dirname, "trades.xlsx");

// ── Startup permission check ──────────────────────────────────────────────────
function checkFileAccess() {
  if (!fs.existsSync(XLSX_PATH)) {
    console.error(`\n❌  File not found: ${XLSX_PATH}`);
    console.error("    Check that TRADES_FILE_PATH is correct and the file exists.\n");
    process.exit(1);
  }
  try {
    fs.accessSync(XLSX_PATH, fs.constants.R_OK | fs.constants.W_OK);
  } catch {
    console.error(`\n❌  Permission denied: ${XLSX_PATH}`);
    console.error("    The process cannot read/write that file.");
    console.error("    Close the file in Excel if it is open, then retry.\n");
    process.exit(1);
  }
  console.log(`✓  Using trades file: ${XLSX_PATH}`);
}

checkFileAccess();

// ── Express setup ─────────────────────────────────────────────────────────────
const app = express();
app.use(cors());
app.use(express.json());

// Convert any date format to DD-MM-YYYY for consistent storage & display
function normalizeDate(str) {
  const s = String(str || "").trim();
  if (/^\d{1,2}-\d{1,2}-\d{4}$/.test(s)) return s;
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return `${m[3].padStart(2, "0")}-${m[2].padStart(2, "0")}-${m[1]}`;
  return s;
}

// Wrap every file operation so lock / permission errors give a clear API response
function withFileError(res, fn) {
  try {
    return fn();
  } catch (e) {
    const isLocked =
      e.code === "EBUSY" ||
      (e.message && e.message.toLowerCase().includes("lock"));
    const hint = isLocked
      ? " (file may be open in Excel — close it and try again)"
      : "";
    res.status(500).json({ success: false, error: e.message + hint });
  }
}

// ── API routes ────────────────────────────────────────────────────────────────

app.get("/api/trades", (req, res) => {
  withFileError(res, () => {
    const wb = XLSX.readFile(XLSX_PATH, { raw: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" });
    const dataRows = rows.slice(1).filter((r) => r[2]);
    const trades = dataRows.map((r, i) => ({
      id: i,
      date: r[2] || "",
      segment: r[3] || "",
      qty: r[4] || 0,
      buyPremium: r[5] || 0,
      sellPremium: r[6] || 0,
      points: r[7] || 0,
      profit: r[8] || 0,
      loss: r[9] || 0,
      tax: r[10] || 0,
      ruleFollowed: r[11] || "",
      reason: r[12] || "",
      pnl: r[13] || 0,
      result: Number(r[13]) >= 0 ? "Target Hit" : "Stop Loss Hit",
    }));
    res.json({ success: true, trades, filePath: XLSX_PATH });
  });
});

app.post("/api/add-trade", (req, res) => {
  withFileError(res, () => {
    const trade = req.body;

    const wb = XLSX.readFile(XLSX_PATH, { raw: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" });

    const newRow = new Array(15).fill("");
    newRow[2] = normalizeDate(trade.Date);
    newRow[3] = trade.Segment;
    newRow[4] = trade.Quantity;
    newRow[5] = trade.BuyPremium;
    newRow[6] = trade.SellPremium;
    newRow[7] = trade.PointsDifference;
    newRow[8] = trade.Profit;
    newRow[9] = trade.Loss;
    newRow[10] = trade.Tax;
    newRow[11] = trade.RuleFollowed;
    newRow[12] = "";
    newRow[13] = trade.PnL;
    newRow[14] = 0;

    rows.push(newRow);

    const newWs = XLSX.utils.aoa_to_sheet(rows, { raw: true });
    wb.Sheets[wb.SheetNames[0]] = newWs;
    XLSX.writeFile(wb, XLSX_PATH);

    res.json({ success: true, message: "Trade added successfully" });
  });
});

app.delete("/api/trades/:index", (req, res) => {
  withFileError(res, () => {
    const targetIdx = parseInt(req.params.index);

    const wb = XLSX.readFile(XLSX_PATH, { raw: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" });

    const header = rows[0];
    const dataRows = rows.slice(1);

    const validPositions = [];
    for (let i = 0; i < dataRows.length; i++) {
      if (dataRows[i][2]) validPositions.push(i);
    }

    if (targetIdx < 0 || targetIdx >= validPositions.length) {
      return res
        .status(400)
        .json({ success: false, error: "Invalid trade index" });
    }

    dataRows.splice(validPositions[targetIdx], 1);

    const newRows = [header, ...dataRows];
    const newWs = XLSX.utils.aoa_to_sheet(newRows, { raw: true });
    wb.Sheets[wb.SheetNames[0]] = newWs;
    XLSX.writeFile(wb, XLSX_PATH);

    res.json({ success: true, message: "Trade deleted successfully" });
  });
});

app.put("/api/trades/:index", (req, res) => {
  withFileError(res, () => {
    const targetIdx = parseInt(req.params.index);
    const trade = req.body;

    const wb = XLSX.readFile(XLSX_PATH, { raw: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" });

    const header = rows[0];
    const dataRows = rows.slice(1);

    const validPositions = [];
    for (let i = 0; i < dataRows.length; i++) {
      if (dataRows[i][2]) validPositions.push(i);
    }

    if (targetIdx < 0 || targetIdx >= validPositions.length) {
      return res
        .status(400)
        .json({ success: false, error: "Invalid trade index" });
    }

    const updatedRow = new Array(15).fill("");
    updatedRow[2] = normalizeDate(trade.Date);
    updatedRow[3] = trade.Segment;
    updatedRow[4] = trade.Quantity;
    updatedRow[5] = trade.BuyPremium;
    updatedRow[6] = trade.SellPremium;
    updatedRow[7] = trade.PointsDifference;
    updatedRow[8] = trade.Profit;
    updatedRow[9] = trade.Loss;
    updatedRow[10] = trade.Tax;
    updatedRow[11] = trade.RuleFollowed;
    updatedRow[12] = "";
    updatedRow[13] = trade.PnL;
    updatedRow[14] = 0;

    dataRows[validPositions[targetIdx]] = updatedRow;

    const newRows = [header, ...dataRows];
    const newWs = XLSX.utils.aoa_to_sheet(newRows, { raw: true });
    wb.Sheets[wb.SheetNames[0]] = newWs;
    XLSX.writeFile(wb, XLSX_PATH);

    res.json({ success: true, message: "Trade updated successfully" });
  });
});

app.get("/api/trades/download", (req, res) => {
  withFileError(res, () => {
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader("Content-Disposition", "attachment; filename=trades.xlsx");
    res.sendFile(XLSX_PATH);
  });
}); 

// Serve React build
const frontendPath = path.join(__dirname, "../dist/public");

app.use(express.static(frontendPath));

app.get(/.*/, (req, res) => {
  res.sendFile(path.join(frontendPath, "index.html"));
});

// ── Start ─────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3001;
app.listen(PORT, "localhost", () => {
  console.log(`Trade API server running on http://localhost:${PORT}`);
});
