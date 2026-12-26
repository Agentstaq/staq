export async function timed(work, ms = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  const started = Date.now();
  try {
    const response = await work(controller.signal);
    const text = await response.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text.slice(0, 200) };
    }
    const servedBy = response.headers.get("x-railway-request-id") || /railway/i.test(response.headers.get("server") || "") ? "railway" : response.headers.get("cf-ray") ? "cloudflare" : "unknown";
    return { ok: response.ok, status: response.status, ms: Date.now() - started, servedBy, body };
  } catch (error) {
    return { ok: false, status: 0, ms: Date.now() - started, error: error.name === "AbortError" ? "timed out" : String(error.message || error) };
  } finally {
    clearTimeout(timer);
  }
}

export const getJson = (url, headers = {}, fetchImpl = fetch, ms = 8000) => timed((signal) => fetchImpl(url, { signal, headers: { Accept: "application/json", ...headers } }), ms);
