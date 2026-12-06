export const requestIdHeader = "X-Request-ID";
export const requestIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

const browserDebug = typeof window !== "undefined" && new URLSearchParams(location.search).get("debug") === "1";

export function debug(event, fields = {}) {
  if (browserDebug) console.debug({layer: "browser", event, ...fields});
}
