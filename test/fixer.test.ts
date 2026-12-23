import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Store, type IssueDraft, type IssueStatus } from "../src/index.ts";

const ROOT = resolve(import.meta.dirname, "..");

const draft: IssueDraft = {
  cause: "deposit.confirmed_not_credited",
  type: "bug",
  title: "Deposit confirmed on chain but not credited (5 customers in 24h)",
  customerCount: 5,
  firstSeen: "2026-12-22T02:15:00.000Z",
  lastSeen: "2026-12-22T06:15:00.000Z",
  expected: "A deposit sent to a customer's deposit address is credited once it has the required confirmations.",
  actual: "The transaction is confirmed on chain, but no deposit appears on the customer's account.",
  steps: ["Record a confirmed USDT transaction sent to a customer's address.", "Run deposit matching."],
  pattern: ["The transaction's destination matches the customer's deposit address only when letter case is ignored."],
  caseRefs: ["CASE-0001"],
};

/** A throwaway copy of the project in its own git repository, with one ticket in the local tracker. */
function sandbox(status: IssueStatus) {
  const dir = mkdtempSync(join(tmpdir(), "handoff-fixer-"));
  for (const item of ["src", "sample-app", "agents", "scripts", "package.json", "tsconfig.json", ".gitignore", "README.md"]) {
    cpSync(join(ROOT, item), join(dir, item), { recursive: true });
  }
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  const run = (cmd: string) => spawnSync(cmd, { shell: true, cwd: dir, encoding: "utf8" });
  run('git init -q -b main && git add -A && git -c user.name=t -c user.email=t@example.com commit -q -m "Initial commit"');
  mkdirSync(join(dir, ".handoff"));
  const store = new Store(join(dir, ".handoff/demo.db"));
  const id = store.createIssue(draft).id;
  store.setIssueStatus(id, status);
  store.close();
  const fix = (mode: string) => run(`npx tsx agents/fixer.ts --ticket ${id} --agent-cmd "node ../scripts/stub-coding-agent.mjs ${mode}"`);
  const issue = () => {
    const s = new Store(join(dir, ".handoff/demo.db"));
    const i = s.getIssue(id)!;
    s.close();
    return i;
  };
  return { dir, run, fix, issue };
}

test("an approved ticket becomes a tested fix on its own branch, with nothing merged", () => {
  const s = sandbox("approved_for_agent");
  const r = s.fix("good");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /new test fails on the old code/);
  assert.equal(s.run("git rev-parse --abbrev-ref HEAD").stdout.trim(), "main");
  assert.match(s.run("git branch --list handoff/iss-1").stdout, /handoff\/iss-1/);
  assert.equal(s.run("git diff --name-only main handoff/iss-1").stdout.trim().split("\n").sort().join(","), "sample-app/src/matchDeposits.ts,sample-app/test/addressCase.test.ts");
  assert.equal(s.run("git log main --oneline").stdout.trim().split("\n").length, 1, "main is untouched");
  assert.equal(s.issue().status, "in_review");
});

test("the coding agent does not start on a ticket nobody approved", () => {
  const s = sandbox("confirmed");
  const r = s.fix("good");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /A person must move it to "approved_for_agent"/);
  assert.equal(s.run("git branch --list 'handoff/*'").stdout.trim(), "");
});

for (const [mode, reason] of [
  ["no-test", /without adding a test/],
  ["outside", /changed files outside/],
  ["weak-test", /does not reproduce the bug/],
] as const) {
  test(`a "${mode}" change is thrown away and the ticket gets a comment`, () => {
    const s = sandbox("approved_for_agent");
    const r = s.fix(mode);
    assert.equal(r.status, 1);
    assert.match(r.stderr, reason);
    assert.equal(s.run("git branch --list 'handoff/*'").stdout.trim(), "");
    assert.equal(s.run("git status --porcelain").stdout.trim(), "");
    assert.equal(s.issue().status, "approved_for_agent");
    assert.match(s.issue().comments.join(" "), /stopped without a fix/);
  });
}
