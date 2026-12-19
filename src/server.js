import express from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import { constants, existsSync, mkdirSync } from "fs";
import { access } from "fs/promises";
import { config } from "./config.js";
import { tokenVaultStatus } from "./services/token-vault.js";
import { initDb, db, queries, nowSec } from "./db.js";
import authRouter from "./routes/auth.js";
import jobsRouter from "./routes/jobs.js";
import sessionRouter from "./routes/session.js";
import explorerRouter from "./routes/explorer.js";
import analyticsRouter from "./routes/analytics.js";
import { foldersRouter, rulesRouter, rotationRouter } from "./routes/folders.js";
import instagramRouter from "./routes/instagram.js";
import facebookRouter from "./routes/facebook.js";
import mediaLibraryRouter from "./routes/media-library.js";
import reviewsRouter from "./routes/reviews.js";
import orchestratorRouter from "./routes/orchestrator.js";
import { requireAuth } from "./middleware/auth.js";
import { currentUser, seedDefaultUser } from "./services/auth.js";
import { verifySignedMediaUrl } from "./services/media-url.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const STARTED_AT = Date.now();

app.use(cors());
app.use(express.json());

// Frontend
app.get("/", (req, res, next) => {
  // If auth is on and there's no valid session, send them to log in.
  if (config.auth.require && !currentUser(req)) return res.redirect("/login");
  next();
});
app.use("/", express.static(path.join(__dirname, "..", "public")));

// Login / register page (served when no auth cookie).
app.get("/login", (_req, res) => res.sendFile(path.join(__dirname, "..", "public", "login.html")));
app.get("/register", (_req, res) => res.sendFile(path.join(__dirname, "..", "public", "login.html")));
// Instagram fetches staged media using a short-lived, signed URL. Direct file
// paths are not public, even though the media must be reachable by Instagram.
app.get("/media/:filename", (req, res, next) => {
  const filename = req.params.filename;
  if (filename !== path.basename(filename) || filename.includes("\\")) return res.sendStatus(404);
  if (!verifySignedMediaUrl(filename, req.query.expires, req.query.signature)) return res.sendStatus(403);
  res.sendFile(filename, { root: config.storageRoot, acceptRanges: true, maxAge: "1h" }, (error) => {
    if (error && !res.headersSent) {
      if (error.status === 404) return res.sendStatus(404);
      next(error);
    }
  });
});

// Mount the remote platform library before the filename catch-all below.
app.use("/api/media", mediaLibraryRouter);

// The Studio media library is for signed-in users; keep it separate from the
// short-lived signed URL above, which is used by Instagram's remote fetcher.
app.get("/api/media/:filename", requireAuth, (req, res, next) => {
  const filename = req.params.filename;
  if (filename !== path.basename(filename) || filename.includes("\\")) return res.sendStatus(404);
  res.sendFile(filename, { root: config.storageRoot, acceptRanges: true }, (error) => {
    if (error && !res.headersSent) {
      if (error.status === 404) return res.sendStatus(404);
      next(error);
    }
  });
});

// API
const liveness = (_req, res) => {
  res.json({
    status: "ok",
    time: new Date().toISOString(),
    uptime: Math.round((Date.now() - STARTED_AT) / 1000),
  });
};
app.get("/health", liveness);
app.get("/api/health", async (_req, res) => {
  let row;
  try {
    row = await db.prepare("SELECT COUNT(*) AS n FROM channels").get();
  } catch {
    return res.status(503).json({ status: "unhealthy", reason: "database_unavailable" });
  }
  res.json({
    status: "ok",
    time: new Date().toISOString(),
    dryRun: config.dryRun,
    dbDriver: config.dbDriver,
    channels: Number(row?.n) || 0,
    uptime: Math.round((Date.now() - STARTED_AT) / 1000),
  });
});
app.get("/ready", async (_req, res) => {
  const checks = {
    database: { status: "unavailable" },
    assetStore: { status: "unavailable" },
    worker: { status: "unavailable" },
    tokenVault: tokenVaultStatus(),
  };

  try {
    await db.prepare("SELECT 1 AS ok").get();
    checks.database = { status: "ready" };
  } catch {
    checks.database = { status: "unavailable" };
  }

  try {
    await access(config.storageRoot, constants.R_OK | constants.W_OK);
    checks.assetStore = { status: "ready" };
  } catch {
    checks.assetStore = { status: "unavailable" };
  }

  try {
    const heartbeat = await queries.latestRunningWorkerHeartbeat.get();
    const ageSeconds = heartbeat ? Math.max(0, nowSec() - Number(heartbeat.last_seen_at)) : null;
    const staleAfterSeconds = Math.ceil(config.worker.heartbeatStaleMs / 1000);
    checks.worker = heartbeat && ageSeconds <= staleAfterSeconds
      ? { status: "ready", workerId: heartbeat.worker_id, heartbeatAgeSeconds: ageSeconds }
      : { status: "unavailable", heartbeatAgeSeconds: ageSeconds, staleAfterSeconds };
  } catch {
    checks.worker = { status: "unavailable" };
  }

  const ready = Object.values(checks).every((check) => check.status === "ready");
  res.status(ready ? 200 : 503).json({
    status: ready ? "ready" : "not_ready",
    time: new Date().toISOString(),
    checks,
  });
});
app.use("/api/auth", sessionRouter);   // /register /login /logout /profile (profile gated internally)
app.use("/api/auth", authRouter);      // /connect /callback /channels (channels gated)
app.use("/api/videos", config.auth.require ? [requireAuth, jobsRouter] : jobsRouter);
app.use("/api/instagram", instagramRouter);
app.use("/api/facebook", facebookRouter);
app.use("/api/folders", foldersRouter); // Phase 1: folder scan + rotation rules (self-gated)
app.use("/api/rules", rulesRouter);     // Phase 1: PATCH/DELETE/assignments for rotation rules
app.use("/api/rotation", rotationRouter); // Phase 2 core: POST /plan (assignment planner)
app.use("/api/explorer", requireAuth, explorerRouter); // admin read-only DB query UI
app.use("/api/analytics", requireAuth, analyticsRouter);
app.use("/api/reviews", reviewsRouter);
app.use("/api/orchestrator", orchestratorRouter);

// OAuth callback is a public GET (Google redirects here with a query string)
app.use("/auth", authRouter);

if (!existsSync(config.storageRoot)) mkdirSync(config.storageRoot, { recursive: true });
await initDb();
await seedDefaultUser();

const port = config.port;
app.listen(port, config.host, () => {
  console.log(`🎬 YouTube video scheduler API on http://localhost:${port}`);
  console.log(`   dbDriver=${config.dbDriver}  dryRun=${config.dryRun}  storage=${config.storageRoot}`);
  console.log(`   connect a channel: http://localhost:${port}/api/auth/connect`);
});

export default app;
