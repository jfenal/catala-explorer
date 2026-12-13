import {randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {createServer, request} from "node:http";
import {extname} from "node:path";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {requestIdHeader, requestIdPattern} from "./diagnostics.mjs";

const [frontendPort, apiPort] = process.argv.slice(2).map(Number);
if (![frontendPort, apiPort].every(Number.isInteger) || frontendPort < 0 ||
    frontendPort > 65535 || apiPort < 1 || apiPort > 65535) {
  console.error("Usage: node web/server.mjs FRONTEND_PORT API_PORT");
  process.exit(2);
}

const debugEnabled = process.env.CATALA_EXPLORER_LOG_LEVEL?.toUpperCase() === "DEBUG";
function log(level, event, fields = {}) {
  if (level !== "debug" || debugEnabled) {
    console.error(JSON.stringify({timestamp: new Date().toISOString(), layer: "node", level, event, ...fields}));
  }
}

const buildStarted = performance.now();
const {outputFiles: [bundle]} = await build({
  entryPoints: [fileURLToPath(new URL("app.jsx", import.meta.url))],
  bundle: true,
  format: "esm",
  jsx: "automatic",
  minify: true,
  write: false,
  define: {"process.env.NODE_ENV": JSON.stringify("production")},
});

log("debug", "frontend.bundled", {duration_ms: Math.round(performance.now() - buildStarted)});

const backend = `127.0.0.1:${apiPort}`;
const staticFiles = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", [bundle.contents, "text/javascript; charset=utf-8"]],
  ["/graph.css", ["graph.css", "text/css; charset=utf-8"]],
  ["/input-editor.css", ["input-editor.css", "text/css; charset=utf-8"]],
  ...["patternfly.min.css", "patternfly-addons.css"].map(name => [
    `/patternfly/${name}`, [`../node_modules/@patternfly/patternfly/${name}`, "text/css; charset=utf-8"],
  ]),
]);
const assetTypes = new Map([[".woff2", "font/woff2"], [".svg", "image/svg+xml"]]);
const securityHeaders = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'",
  "X-Content-Type-Options": "nosniff",
};

function jsonError(response, status, message) {
  response.writeHead(status, {...securityHeaders, "Content-Type": "application/json; charset=utf-8"});
  response.end(JSON.stringify({error: message}));
}

function proxyApi(incoming, response, path, requestId) {
  const headers = {host: backend, [requestIdHeader]: requestId};
  if (incoming.headers.origin) headers.origin = `http://${backend}`;
  for (const name of ["content-type", "content-length"]) {
    if (incoming.headers[name] !== undefined) headers[name] = incoming.headers[name];
  }
  const proxy = request({
    hostname: "127.0.0.1", port: apiPort, path, method: incoming.method, headers,
  }, upstream => {
    response.writeHead(upstream.statusCode, upstream.headers);
    upstream.pipe(response);
  });
  proxy.on("error", error => {
    if (!response.destroyed) log("warn", "proxy.failed", {request_id: requestId, error_type: error.code});
    if (response.headersSent) response.destroy();
    else jsonError(response, 502, "The Python API is unavailable.");
  });
  response.on("close", () => proxy.destroy());
  incoming.pipe(proxy);
}

const server = createServer(async (incoming, response) => {
  const incomingId = incoming.headers[requestIdHeader.toLowerCase()];
  const requestId = typeof incomingId === "string" && requestIdPattern.test(incomingId) ? incomingId : randomUUID();
  const started = performance.now();
  response.setHeader(requestIdHeader, requestId);
  let path = null;
  response.on("close", () => {
    const level = response.writableFinished && response.statusCode < 400 ? (path?.startsWith("/api/") ? "info" : "debug") : "warn";
    log(level, response.writableFinished ? "http.finished" : "http.aborted", {
      request_id: requestId, method: incoming.method, path, status: response.statusCode,
      duration_ms: Math.round(performance.now() - started),
    });
  });
  const port = server.address().port;
  const host = incoming.headers.host;
  if (![ `127.0.0.1:${port}`, `localhost:${port}` ].includes(host) ||
      (incoming.headers.origin && incoming.headers.origin !== `http://${host}`)) {
    jsonError(response, 403, "Open the explorer from its localhost URL.");
    return;
  }
  const origin = `http://${host}`;
  let url;
  try {
    url = new URL(incoming.url, origin);
  } catch {
    jsonError(response, 400, "Invalid request URL.");
    return;
  }
  if (url.origin !== origin) {
    jsonError(response, 400, "Use a local request URL.");
    return;
  }
  path = url.pathname;
  if (path.startsWith("/api/")) {
    if (incoming.method !== "GET" && incoming.method !== "POST") {
      jsonError(response, 405, "Use GET or POST for the Python API.");
      return;
    }
    proxyApi(incoming, response, path + url.search, requestId);
    return;
  }
  if (incoming.method !== "GET" && incoming.method !== "HEAD") {
    jsonError(response, 405, "Use GET or HEAD to read frontend assets.");
    return;
  }
  if (url.pathname === "/favicon.ico") {
    response.writeHead(204, securityHeaders).end();
    return;
  }

  let asset = staticFiles.get(url.pathname);
  const localAsset = url.pathname.match(/^\/patternfly\/(assets\/[\w./-]+)$/);
  if (!asset && localAsset && !localAsset[1].split("/").includes("..")) {
    const mediaType = assetTypes.get(extname(localAsset[1]));
    if (mediaType) asset = [`../node_modules/@patternfly/patternfly/${localAsset[1]}`, mediaType];
  }
  if (!asset) {
    jsonError(response, 404, "Page not found.");
    return;
  }
  try {
    const body = typeof asset[0] === "string" ? await readFile(new URL(asset[0], import.meta.url)) : asset[0];
    response.writeHead(200, {
      ...securityHeaders, "Content-Type": asset[1], "Content-Length": body.length,
    });
    response.end(incoming.method === "HEAD" ? undefined : body);
  } catch {
    const message = url.pathname.startsWith("/patternfly/") ?
      "PatternFly asset missing. Run npm ci in the project directory." : "Page not found.";
    jsonError(response, 404, message);
  }
});

server.on("error", error => {
  log("error", "frontend.failed", {error_type: error.code});
  process.exitCode = 1;
});
server.listen(frontendPort, "127.0.0.1", () => {
  console.log(`Catala Explorer frontend at http://127.0.0.1:${server.address().port}`);
});
