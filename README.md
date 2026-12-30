# 🧝 TriageElf — Zero-Secret GitHub Triage Agent on Fly.io Sprites

Built for **Fly.io Hack-mas 2026**.

**Live Demo (running on a Fly.io Sprite):** https://triage-elf-cas2g.sprites.app

## What TriageElf Does

TriageElf is a persistent personal GitHub triage agent that lives on a **Fly.io Sprite** and authenticates exclusively through the **Sprites GitHub Connector** (`http://sprite.internal/v1/gateway/github/<connector_id>/...`).

- **Zero Secrets in the Sprite:** No GitHub PAT or OAuth token ever enters the Sprite's environment variables or filesystem. Every GitHub API call goes through Fly.io's Sprites gateway, scoped by a deny-by-default access policy restricted to the `triage-elf` Sprite.
- **Deterministic Priority Triage:** Scores open issues and pull requests (0–100) by urgency, security/bug labels, unanswered age, PR review latency, and discussion activity, and generates a one-click Markdown daily digest.
- **Durable Sprite Memory:** Stores watched repositories, triage snapshots, wake counts, and gateway audit trails (including `x-sprites-request-id` and `x-ratelimit-remaining`) on the Sprite's persistent `flyfs` disk so state survives sleeps and restarts.
- **Read-Only Guardrail + Festive Mode:** Enforces `GET`-only requests and includes a live **Zero-Secret Proof** panel (`/api/audit`), plus a toggleable **🧶 Ugly Sweater Mode** for Hack-mas.

## Architecture

```
Browser / CLI
   │  HTTPS
   ▼
Fly.io Sprite (triage-elf, Node.js 26, zero deps)
   ├── Persistent disk (flyfs): /home/sprite/triage-elf/data/state.json
   └── HTTP GET ──▶ http://sprite.internal/v1/gateway/github/<connector_id>/...
                         │  (Sprtites injects OAuth token outside the Sprite)
                         ▼
                   api.github.com (5,000 req/hr authenticated)
```

## Endpoints

- `GET /` — Interactive TriageElf dashboard + Zero-Secret Proof + Ugly Sweater Mode toggle
- `GET /api/triage?repo=owner/repo` — Run live prioritized triage on any public GitHub repo
- `GET /api/audit` — Verify 0 secrets in `process.env`, live GitHub connector identity, rate-limit headers, and persistent wake history
- `GET /health` — Health check

## Run Locally & Test

```bash
npm test
PORT=8080 npm start
```
