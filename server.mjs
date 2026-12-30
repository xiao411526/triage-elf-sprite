import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { URL } from "node:url";

const PORT = Number(process.env.PORT || 8080);
const CONNECTOR_ID = process.env.SPRITES_GITHUB_CONNECTOR_ID || "YOUR_GITHUB_CONNECTOR_ID";
const GATEWAY_BASE = (process.env.SPRITES_GATEWAY_BASE || `http://sprite.internal/v1/gateway/github/${CONNECTOR_ID}`).replace(/\/+$/, "");
const DATA_DIR = process.env.TRIAGE_DATA_DIR || path.join(process.cwd(), "data");
const STATE_FILE = path.join(DATA_DIR, "state.json");
const SPRITE_NAME = process.env.SPRITE_NAME || process.env.FLY_COMPUTE_ID || "local-dev";

const DEFAULT_REPOS = [
  "xiao411526/shadeline",
  "superfly/flyctl",
  "superfly/sprites-js"
];

fs.mkdirSync(DATA_DIR, { recursive: true });

function loadState() {
  try {
    const raw = fs.readFileSync(STATE_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return {
      wakeCount: Number(parsed.wakeCount || 0) + 1,
      firstStartedAt: parsed.firstStartedAt || new Date().toISOString(),
      lastStartedAt: new Date().toISOString(),
      watchedRepos: Array.isArray(parsed.watchedRepos) && parsed.watchedRepos.length ? parsed.watchedRepos : [...DEFAULT_REPOS],
      pinned: Array.isArray(parsed.pinned) ? parsed.pinned : [],
      snapshots: Array.isArray(parsed.snapshots) ? parsed.snapshots.slice(0, 25) : [],
      auditLog: Array.isArray(parsed.auditLog) ? parsed.auditLog.slice(0, 40) : []
    };
  } catch {
    return {
      wakeCount: 1,
      firstStartedAt: new Date().toISOString(),
      lastStartedAt: new Date().toISOString(),
      watchedRepos: [...DEFAULT_REPOS],
      pinned: [],
      snapshots: [],
      auditLog: []
    };
  }
}

let state = loadState();
function saveState() {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}
saveState();

export function auditEnvironment() {
  const suspicious = Object.keys(process.env).filter((k) =>
    /(GITHUB_TOKEN|GH_TOKEN|GITHUB_PAT|_PAT$|API_KEY|SECRET|ACCESS_TOKEN|OAUTH_TOKEN)/i.test(k)
  );
  return {
    spriteName: SPRITE_NAME,
    connectorId: CONNECTOR_ID,
    gatewayHost: new URL(GATEWAY_BASE).host,
    secretsInEnvCount: suspicious.length,
    secretsInEnvKeys: suspicious,
    zeroSecretVerified: suspicious.length === 0,
    readOnlyGuardrail: "GET-only enforced before gateway call"
  };
}

export async function githubGatewayGet(apiPath, { fetchImpl = fetch } = {}) {
  if (!apiPath.startsWith("/")) {
    throw new Error("Gateway path must start with /");
  }
  const url = `${GATEWAY_BASE}${apiPath}`;
  const started = Date.now();
  const res = await fetchImpl(url, {
    method: "GET",
    headers: {
      "Accept": "application/vnd.github+json",
      "User-Agent": "TriageElf-Sprite/1.0"
    }
  });
  const latencyMs = Date.now() - started;
  const entry = {
    at: new Date().toISOString(),
    method: "GET",
    path: apiPath,
    status: res.status,
    latencyMs,
    spritesRequestId: res.headers.get("x-sprites-request-id") || null,
    rateLimitLimit: res.headers.get("x-ratelimit-limit") || null,
    rateLimitRemaining: res.headers.get("x-ratelimit-remaining") || null
  };
  state.auditLog.unshift(entry);
  state.auditLog = state.auditLog.slice(0, 40);
  saveState();

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`GitHub gateway ${res.status} on ${apiPath}: ${errText.slice(0, 200)}`);
  }
  const data = await res.json();
  return { data, meta: entry };
}

export function scoreItem(item, nowMs = Date.now()) {
  const isPr = Boolean(item.pull_request);
  const createdMs = Date.parse(item.created_at || new Date(nowMs).toISOString());
  const updatedMs = Date.parse(item.updated_at || item.created_at || new Date(nowMs).toISOString());
  const ageDays = Math.max(0, (nowMs - createdMs) / 86400000);
  const staleDays = Math.max(0, (nowMs - updatedMs) / 86400000);
  const comments = Number(item.comments || 0);
  const labels = (item.labels || []).map((l) => (typeof l === "string" ? l : l.name || "").toLowerCase());

  let score = 30;
  const reasons = [];

  if (labels.some((l) => /security|critical|p0|crash|urgent/.test(l))) {
    score += 35;
    reasons.push("critical/security label");
  } else if (labels.some((l) => /bug|regression|error/.test(l))) {
    score += 20;
    reasons.push("bug report");
  }

  if (labels.some((l) => /good first issue|help wanted|bounty/.test(l))) {
    score += 12;
    reasons.push("actionable/community label");
  }

  if (comments === 0 && ageDays >= 1) {
    score += 18;
    reasons.push("unanswered");
  } else if (comments >= 5) {
    score += 10;
    reasons.push(`active discussion (${comments} comments)`);
  }

  if (isPr && staleDays >= 3) {
    score += 16;
    reasons.push(`PR waiting ${Math.round(staleDays)}d for review`);
  } else if (staleDays >= 30) {
    score += 8;
    reasons.push(`stale ${Math.round(staleDays)}d`);
  }

  score = Math.min(100, Math.round(score));

  let bucket = "👀 Needs Review";
  if (score >= 70) bucket = "🔥 Urgent";
  else if (labels.some((l) => /good first issue|help wanted|docs|bounty/.test(l))) bucket = "⚡ Quick Win";
  else if (staleDays >= 30) bucket = "🧊 Stale";

  return {
    number: item.number,
    type: isPr ? "PR" : "Issue",
    title: item.title,
    url: item.html_url,
    author: item.user?.login || "unknown",
    comments,
    labels,
    ageDays: Math.round(ageDays * 10) / 10,
    staleDays: Math.round(staleDays * 10) / 10,
    score,
    bucket,
    reasons: reasons.length ? reasons : ["standard triage queue"]
  };
}

export function buildMarkdownDigest(report) {
  const lines = [
    `# TriageElf Digest — ${report.repo}`,
    `Generated: ${report.generatedAt} | Sprite: ${SPRITE_NAME} | Zero-secret Gateway: ${report.gatewayMeta?.spritesRequestId || "verified"}`,
    `Stars: ${report.repoMeta.stars} | Open Issues: ${report.repoMeta.openIssues} | Default Branch: ${report.repoMeta.defaultBranch}`,
    "",
    "## Top Priority Queue"
  ];
  if (!report.items.length) {
    lines.push("- All clear! Zero open issues or PRs in this repository.");
  } else {
    for (const it of report.items.slice(0, 8)) {
      lines.push(`- [${it.score}/100] ${it.bucket} **${it.type} #${it.number}**: ${it.title} (${it.reasons.join(", ")}) — ${it.url}`);
    }
  }
  return lines.join("\n");
}

function validateRepoSlug(slug) {
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug);
}

async function runRepoTriage(repoSlug) {
  if (!validateRepoSlug(repoSlug)) {
    throw new Error("Invalid repository format. Use owner/repo.");
  }
  const [repoRes, issuesRes] = await Promise.all([
    githubGatewayGet(`/repos/${repoSlug}`),
    githubGatewayGet(`/repos/${repoSlug}/issues?state=open&per_page=20&sort=updated`)
  ]);
  const r = repoRes.data;
  if (r.private) {
    throw new Error("Private repositories are hidden on the public TriageElf demo endpoint.");
  }
  const scored = (Array.isArray(issuesRes.data) ? issuesRes.data : [])
    .map((it) => scoreItem(it))
    .sort((a, b) => b.score - a.score);

  const report = {
    repo: r.full_name,
    generatedAt: new Date().toISOString(),
    repoMeta: {
      description: r.description || "",
      stars: r.stargazers_count || 0,
      forks: r.forks_count || 0,
      openIssues: r.open_issues_count || 0,
      language: r.language || "N/A",
      defaultBranch: r.default_branch || "main",
      htmlUrl: r.html_url
    },
    summary: {
      totalScanned: scored.length,
      urgent: scored.filter((x) => x.bucket.startsWith("🔥")).length,
      quickWins: scored.filter((x) => x.bucket.startsWith("⚡")).length,
      stale: scored.filter((x) => x.bucket.startsWith("🧊")).length,
      prs: scored.filter((x) => x.type === "PR").length
    },
    items: scored,
    gatewayMeta: issuesRes.meta
  };
  report.markdownDigest = buildMarkdownDigest(report);

  state.snapshots.unshift({
    repo: report.repo,
    generatedAt: report.generatedAt,
    totalScanned: report.summary.totalScanned,
    urgent: report.summary.urgent,
    topScore: scored[0]?.score || 0,
    spritesRequestId: issuesRes.meta.spritesRequestId
  });
  state.snapshots = state.snapshots.slice(0, 25);
  if (!state.watchedRepos.includes(report.repo)) {
    state.watchedRepos = [report.repo, ...state.watchedRepos].slice(0, 10);
  }
  saveState();
  return report;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

const HTML_PAGE = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    try {
      if (req.method !== "GET" && req.method !== "HEAD") {
        return sendJson(res, 405, {
          error: "TriageElf enforces read-only GET access.",
          guardrail: "read-only"
        });
      }
      if (url.pathname === "/" || url.pathname === "/index.html") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        return res.end(HTML_PAGE);
      }
      if (url.pathname === "/health") {
        return sendJson(res, 200, { ok: true, sprite: SPRITE_NAME, wakeCount: state.wakeCount });
      }
      if (url.pathname === "/api/audit") {
        let githubIdentity = null;
        try {
          const who = await githubGatewayGet("/user");
          githubIdentity = {
            login: who.data.login,
            publicRepos: who.data.public_repos,
            rateLimitRemaining: who.meta.rateLimitRemaining
          };
        } catch (err) {
          githubIdentity = { error: err.message };
        }
        return sendJson(res, 200, {
          env: auditEnvironment(),
          githubIdentity,
          persistence: {
            wakeCount: state.wakeCount,
            firstStartedAt: state.firstStartedAt,
            lastStartedAt: state.lastStartedAt,
            watchedRepos: state.watchedRepos,
            snapshotCount: state.snapshots.length,
            recentSnapshots: state.snapshots.slice(0, 10)
          },
          recentGatewayCalls: state.auditLog.slice(0, 10)
        });
      }
      if (url.pathname === "/api/triage") {
        const repo = (url.searchParams.get("repo") || state.watchedRepos[0] || "superfly/sprites-js").trim();
        const report = await runRepoTriage(repo);
        return sendJson(res, 200, report);
      }
      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      return sendJson(res, 400, { error: err?.message || String(err) });
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const server = createServer();
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`TriageElf listening on :${PORT} (sprite=${SPRITE_NAME}, wake=${state.wakeCount})`);
  });
}
