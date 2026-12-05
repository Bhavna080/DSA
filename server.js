/*
 * SecureScan local web server.
 * Serves the frontend and sends analysis requests to the compiled C program.
 * Uses only Node.js built-in modules; no npm packages are required.
 */
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const FRONTEND_DIR = path.join(PROJECT_ROOT, "frontend");
const BIN_DIR = path.join(__dirname, "bin");
const IS_WINDOWS = process.platform === "win32";
const ANALYZER_PATH = path.join(BIN_DIR, IS_WINDOWS ? "analyzer.exe" : "analyzer");
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const MAX_BODY_BYTES = 64 * 1024;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon"
};

function compileAnalyzer() {
  fs.mkdirSync(BIN_DIR, { recursive: true });

  const args = [
    "-std=c11",
    "-O2",
    "-Wall",
    "-Wextra",
    path.join(__dirname, "analyzer.c"),
    "-o",
    ANALYZER_PATH
  ];

  const result = spawnSync("gcc", args, {
    cwd: PROJECT_ROOT,
    encoding: "utf8",
    windowsHide: true
  });

  if (result.error) {
    if (result.error.code === "ENOENT") {
      throw new Error(
        "GCC was not found. Install a C compiler (GCC) and make sure `gcc --version` works in this terminal."
      );
    }
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(
      `C compilation failed.\n${result.stderr || result.stdout || "No compiler details were returned."}`
    );
  }

  console.log("C analyzer compiled successfully.");
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    let byteCount = 0;

    req.setEncoding("utf8");
    req.on("data", chunk => {
      byteCount += Buffer.byteLength(chunk, "utf8");
      if (byteCount > MAX_BODY_BYTES) {
        reject(new Error("Request is too large."));
        req.destroy();
        return;
      }
      body += chunk;
    });

    req.on("end", () => {
      try {
        resolve(JSON.parse(body || "{}"));
      } catch {
        reject(new Error("Request body must be valid JSON."));
      }
    });

    req.on("error", reject);
  });
}

function runCAnalyzer(message) {
  return new Promise((resolve, reject) => {
    const child = spawn(ANALYZER_PATH, [], {
      cwd: PROJECT_ROOT,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      child.kill();
      if (!settled) {
        settled = true;
        reject(new Error("The C analyzer took too long to respond."));
      }
    }, 5000);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });

    child.on("error", error => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(new Error(`Could not start the C analyzer: ${error.message}`));
      }
    });

    child.on("close", code => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;

      let result;
      try {
        result = JSON.parse(stdout);
      } catch {
        reject(new Error(stderr.trim() || "The C analyzer returned invalid output."));
        return;
      }

      if (code !== 0 || result.error) {
        reject(new Error(result.error || stderr.trim() || "C analysis failed."));
        return;
      }

      resolve(result);
    });

    child.stdin.on("error", error => {
      if (!settled) {
        clearTimeout(timer);
        settled = true;
        reject(new Error(`Could not send the message to the C analyzer: ${error.message}`));
      }
    });

    /* The message is sent through standard input, never as a shell command. */
    child.stdin.end(message, "utf8");
  });
}

async function handleAnalyze(req, res) {
  try {
    const body = await readJsonBody(req);
    if (!body || typeof body.message !== "string") {
      sendJson(res, 400, { error: "Send a message field containing text." });
      return;
    }

    const message = body.message.trim();
    if (!message) {
      sendJson(res, 400, { error: "Please enter a message to analyze." });
      return;
    }

    if (Buffer.byteLength(message, "utf8") > 30000) {
      sendJson(res, 413, { error: "Message is too long. Please shorten it and try again." });
      return;
    }

    const result = await runCAnalyzer(message);
    sendJson(res, 200, result);
  } catch (error) {
    sendJson(res, 400, { error: error.message || "Unable to analyze this message." });
  }
}

function serveStatic(req, res, pathname) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400);
    res.end("Bad request");
    return;
  }

  if (decodedPath === "/") decodedPath = "/index.html";

  const requestedPath = path.resolve(FRONTEND_DIR, `.${decodedPath}`);
  const safePrefix = FRONTEND_DIR.endsWith(path.sep)
    ? FRONTEND_DIR
    : FRONTEND_DIR + path.sep;

  if (requestedPath !== path.join(FRONTEND_DIR, "index.html") &&
      !requestedPath.startsWith(safePrefix)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.readFile(requestedPath, (error, content) => {
    if (error) {
      res.writeHead(error.code === "ENOENT" ? 404 : 500);
      res.end(error.code === "ENOENT" ? "Not found" : "Unable to read file");
      return;
    }

    const contentType = MIME_TYPES[path.extname(requestedPath).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": content.length,
      "X-Content-Type-Options": "nosniff"
    });
    res.end(content);
  });
}

function requestHandler(req, res) {
  const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (requestUrl.pathname === "/api/health" && req.method === "GET") {
    sendJson(res, 200, { status: "online", analyzer: "C" });
    return;
  }

  if (requestUrl.pathname === "/api/analyze" && req.method === "POST") {
    handleAnalyze(req, res);
    return;
  }

  if (requestUrl.pathname.startsWith("/api/")) {
    sendJson(res, 404, { error: "API endpoint not found." });
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "Allow": "GET, HEAD" });
    res.end("Method not allowed");
    return;
  }

  serveStatic(req, res, requestUrl.pathname);
}

try {
  compileAnalyzer();
  const server = http.createServer(requestHandler);

  server.listen(PORT, HOST, () => {
    console.log(`SecureScan is running at http://${HOST}:${PORT}`);
    console.log("Use Ctrl+C in this terminal to stop the server.");
  });

  server.on("error", error => {
    console.error(`Server error: ${error.message}`);
    process.exitCode = 1;
  });
} catch (error) {
  console.error(`\nSecureScan could not start:\n${error.message}\n`);
  process.exit(1);
}
