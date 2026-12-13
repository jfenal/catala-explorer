import {debug, requestIdHeader} from "./diagnostics.mjs";

export async function api(url, options = {}) {
  const target = new URL(url, location.origin);
  if (!url.startsWith("/api/") || !target.pathname.startsWith("/api/")) {
    throw new Error("Explorer data requests must target the local Python API.");
  }
  const requestId = crypto.randomUUID();
  const headers = new Headers(options.headers);
  headers.set(requestIdHeader, requestId);
  const started = performance.now();
  const context = {
    request_id: requestId, method: options.method ?? "GET", path: target.pathname,
    scope: target.searchParams.get("scope"), file: target.searchParams.get("file"),
  };
  debug("api.started", context);
  try {
    const response = await fetch(target, {...options, headers});
    debug("api.response", {...context, status: response.status, duration_ms: Math.round(performance.now() - started)});
    const payload = await response.json();
    if (!response.ok) throw Object.assign(new Error(payload.error || `Request returned ${response.status}.`), {
      inputs: payload.inputs ?? [],
      sources: payload.sources ?? [],
    });
    return payload;
  } catch (error) {
    debug(error.name === "AbortError" ? "api.cancelled" : "api.failed",
      {...context, error_type: error.name, duration_ms: Math.round(performance.now() - started)});
    throw error;
  }
}

export function dependencies(id, file, whole = false) {
  const query = new URLSearchParams();
  if (file) query.set("file", file);
  if (whole) query.set("whole", "1");
  return api(`/api/dependencies/${id}?${query}`);
}

export function scopeRoute(id, file, scope) {
  return `/api/scope/${id}?${new URLSearchParams({file, scope})}`;
}

export function exceptionsRoute(id, file, scope, variable) {
  return `/api/exceptions/${id}?${new URLSearchParams({file, scope, variable})}`;
}

export async function prepareReplay(id, file, scope) {
  const route = scopeRoute(id, file, scope);
  const discovery = await api(route);
  return {route, discovery, file, scopes: discovery.scopes};
}
