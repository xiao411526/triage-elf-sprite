import assert from "node:assert/strict";
import { scoreItem, auditEnvironment, buildMarkdownDigest } from "./server.mjs";

const now = Date.parse("2026-12-30T06:00:00Z");

const urgentBug = scoreItem({
  number: 42,
  title: "Crash when gateway returns 502",
  html_url: "https://github.com/example/repo/issues/42",
  user: { login: "alice" },
  comments: 0,
  labels: [{ name: "security" }, { name: "bug" }],
  created_at: "2026-12-27T06:00:00Z",
  updated_at: "2026-12-27T06:00:00Z"
}, now);
assert.ok(urgentBug.score >= 80, "security + unanswered should be urgent");
assert.equal(urgentBug.bucket, "🔥 Urgent");

const quickWin = scoreItem({
  number: 7,
  title: "Add CLI example to README",
  html_url: "https://github.com/example/repo/issues/7",
  user: { login: "bob" },
  comments: 2,
  labels: [{ name: "good first issue" }],
  created_at: "2026-12-29T12:00:00Z",
  updated_at: "2026-12-29T18:00:00Z"
}, now);
assert.equal(quickWin.bucket, "⚡ Quick Win");

const envAudit = auditEnvironment();
assert.equal(envAudit.zeroSecretVerified, true, "no GitHub secret should exist in Sprite env");

const md = buildMarkdownDigest({
  repo: "example/repo",
  generatedAt: "2026-12-30T06:00:00Z",
  repoMeta: { stars: 120, openIssues: 2, defaultBranch: "main" },
  items: [urgentBug, quickWin],
  gatewayMeta: { spritesRequestId: "test-req-1" }
});
assert.ok(md.includes("TriageElf Digest — example/repo"));
assert.ok(md.includes("Issue #42"));

console.log("ALL TESTS PASSED (4 assertions)");
