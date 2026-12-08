const PUBLIC_API = "https://api.agentstaq.xyz";
const REPO = "Agentstaq/staq";
const DEFAULT_VAULT = "0xeE8F4eC5672F09119b96Ab6fB59C27E1b7e44b61";

const HISTORY_DAYS = 180;

const MORPHO_QUERY = `query Vault($address: String!, $chainId: Int!, $since: Int!) {
  vaultByAddress(address: $address, chainId: $chainId) {
    address name symbol
    state { apy netApy fee totalAssetsUsd }
    historicalState {
      netApy(options: { interval: DAY, startTimestamp: $since }) { x y }
      totalAssetsUsd(options: { interval: DAY, startTimestamp: $since }) { x y }
    }
  }
}`;

async function timed(work, ms = 8000) {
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

const getJson = (url, headers = {}) => timed((signal) => fetch(url, { signal, headers: { Accept: "application/json", ...headers } }));

function morpho(vault) {
  return timed((signal) =>
    fetch("https://blue-api.morpho.org/graphql", {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: MORPHO_QUERY, variables: { address: vault, chainId: 8453, since: Math.floor(Date.now() / 1000) - HISTORY_DAYS * 86400 } }),
    }),
  );
}

async function ci(token) {
  if (!token) return { configured: false };
  const result = await getJson(`https://api.github.com/repos/${REPO}/actions/runs?branch=master&per_page=12`, {
    Authorization: `Bearer ${token}`,
    "User-Agent": "staq-admin",
    "X-GitHub-Api-Version": "2022-11-28",
  });
  if (!result.ok) return { configured: true, ok: false, status: result.status, error: result.error || result.body?.message };
  const runs = (result.body.workflow_runs || []).map((run) => ({
    name: run.name,
    status: run.status,
    conclusion: run.conclusion,
    sha: String(run.head_sha || "").slice(0, 7),
    title: run.display_title,
    url: run.html_url,
    at: run.created_at,
  }));
  return { configured: true, ok: true, runs };
}

export async function onRequestGet({ env }) {
  const vault = env.MORPHO_VAULT || DEFAULT_VAULT;
  const [health, stocks, railway, vaultState, actions] = await Promise.all([
    getJson(`${PUBLIC_API}/v1/health`),
    getJson(`${PUBLIC_API}/v1/stocks`),
    env.RAILWAY_HEALTH_URL ? getJson(env.RAILWAY_HEALTH_URL) : Promise.resolve(null),
    morpho(vault),
    ci(env.GITHUB_TOKEN),
  ]);
  const body = {
    checkedAt: new Date().toISOString(),
    api: health,
    stocks,
    railway,
    morpho: { vault, ...vaultState },
    ci: actions,
  };
  return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
}
