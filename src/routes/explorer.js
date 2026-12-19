/**
 * Authenticated read-only database explorer.
 *
 * The response shapes remain compatible with the existing UI. SQL is lexed
 * before execution, SQLite runs in a read-only child process that can be
 * terminated on timeout, and PostgreSQL uses a read-only transaction with a
 * statement timeout. Audit events record user, source IP, operation, outcome,
 * row count, and a query hash (never raw SQL).
 */
import { createHash, randomUUID } from "node:crypto";
import express from "express";
import { requireAuth } from "../middleware/auth.js";
import { rawQuery, recordExplorerAudit, nowSec } from "../db.js";
import { config } from "../config.js";
import { inspectReadOnlySql, maskSensitiveColumns } from "../services/sql-readonly.js";

const router = express.Router();
const MAX_ROWS = Number.isFinite(config.explorer.maxRows)
  ? Math.max(1, Math.floor(config.explorer.maxRows))
  : 1000;
const QUERY_TIMEOUT_MS = Number.isFinite(config.explorer.queryTimeoutMs)
  ? Math.max(100, Math.floor(config.explorer.queryTimeoutMs))
  : 2000;
const TABLE_ROW_LIMIT = Math.min(100, MAX_ROWS);

function listTablesSql() {
  if (config.dbDriver === "pg") {
    return "SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename";
  }
  return "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name";
}

function queryHash(sql) {
  return createHash("sha256").update(String(sql)).digest("hex");
}

async function writeAudit(req, { requestId, action, sql, outcome, rowCount = null }) {
  await recordExplorerAudit({
    id: randomUUID(),
    requestId,
    actorId: String(req.user?.sub || "unknown"),
    action,
    queryHash: queryHash(sql),
    sourceIp: req.ip || null,
    outcome,
    rowCount,
    createdAt: nowSec(),
  });
}

async function startAudit(req, res, requestId, action, sql) {
  try {
    await writeAudit(req, { requestId, action, sql, outcome: "started" });
    return true;
  } catch {
    res.status(503).json({ error: "query audit is unavailable" });
    return false;
  }
}

async function finishAudit(req, res, requestId, action, sql, outcome, rowCount = null) {
  try {
    await writeAudit(req, { requestId, action, sql, outcome, rowCount });
    return true;
  } catch {
    res.status(503).json({ error: "query audit is unavailable" });
    return false;
  }
}

function readOptions(maxRows = MAX_ROWS) {
  return { timeoutMs: QUERY_TIMEOUT_MS, maxRows };
}

router.get("/tables", requireAuth, async (req, res) => {
  const requestId = randomUUID();
  const sql = listTablesSql();
  if (!await startAudit(req, res, requestId, "table_list", sql)) return;
  try {
    const listed = await rawQuery(sql, readOptions());
    const names = (listed.rows || []).map((row) => row.name);
    const tables = await Promise.all(names.map(async (name) => {
      let rowCount = null;
      try {
        const quotedName = `"${String(name).replaceAll('"', '""')}"`;
        const result = await rawQuery(`SELECT COUNT(*) AS n FROM ${quotedName}`, readOptions(1));
        rowCount = result.rows?.[0]?.n != null ? Number(result.rows[0].n) : result.rowCount;
      } catch {
        rowCount = null;
      }
      return { name, rowCount };
    }));
    if (!await finishAudit(req, res, requestId, "table_list", sql, "succeeded", tables.length)) return;
    res.json({ tables, count: tables.length });
  } catch {
    if (!await finishAudit(req, res, requestId, "table_list", sql, "failed")) return;
    res.status(400).json({ error: "could not list database tables" });
  }
});

router.get("/table/:name", requireAuth, async (req, res) => {
  const requestId = randomUUID();
  const { name } = req.params;
  const auditSql = `SELECT * FROM ${name}`;
  if (!await startAudit(req, res, requestId, "table_view", auditSql)) return;
  try {
    const listed = await rawQuery(listTablesSql(), readOptions());
    const names = (listed.rows || []).map((row) => row.name);
    if (!names.includes(name)) {
      if (!await finishAudit(req, res, requestId, "table_view", auditSql, "rejected")) return;
      return res.status(400).json({ error: `unknown table: ${name}` });
    }

    const quotedName = `"${String(name).replaceAll('"', '""')}"`;
    const result = maskSensitiveColumns(await rawQuery(
      `SELECT * FROM ${quotedName} LIMIT ${TABLE_ROW_LIMIT}`,
      readOptions(TABLE_ROW_LIMIT),
    ));
    if (!await finishAudit(req, res, requestId, "table_view", auditSql, "succeeded", result.rows.length)) return;
    res.json({
      columns: result.columns,
      rows: result.rows.slice(0, TABLE_ROW_LIMIT),
      rowCount: result.rowCount,
      truncated: result.rows.length > TABLE_ROW_LIMIT,
    });
  } catch {
    if (!await finishAudit(req, res, requestId, "table_view", auditSql, "failed")) return;
    res.status(400).json({ error: "could not read database table" });
  }
});

router.post("/query", requireAuth, async (req, res) => {
  const requestId = randomUUID();
  const sql = (req.body && req.body.sql) || "";
  if (!await startAudit(req, res, requestId, "query", sql)) return;

  const inspection = inspectReadOnlySql(sql);
  if (inspection.error) {
    if (!await finishAudit(req, res, requestId, "query", sql, "rejected")) return;
    return res.status(400).json({ error: inspection.error });
  }

  try {
    const result = maskSensitiveColumns(await rawQuery(inspection.sql, {
      ...readOptions(),
      statementType: inspection.statementType,
    }));
    const truncated = result.rows.length > MAX_ROWS;
    if (!await finishAudit(req, res, requestId, "query", sql, "succeeded", result.rows.length)) return;
    res.json({
      columns: result.columns,
      rows: result.rows.slice(0, MAX_ROWS),
      rowCount: result.rowCount,
      truncated,
    });
  } catch (error) {
    if (!await finishAudit(req, res, requestId, "query", sql, "failed")) return;
    const isTimeout = /timeout|timed out/i.test(error?.message || "");
    res.status(400).json({
      error: isTimeout ? "query timed out" : "query could not be completed",
    });
  }
});

export default router;
