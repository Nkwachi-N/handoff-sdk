// A stand-in for a real coding agent, used to test the runner's guard rails without an API key.
// It applies a pre-written fix and test. It does NOT show an AI fixing a bug.
// Runs with sample-app/ as the working directory, like a real agent would.
import { readFileSync, writeFileSync } from "node:fs";

const mode = process.argv[2] ?? "good";
const file = "src/matchDeposits.ts";
const src = readFileSync(file, "utf8");
const fixed = src.replace("d.address === tx.to", "d.address.toLowerCase() === tx.to.toLowerCase()");

const test = `import { test } from "node:test";
import assert from "node:assert/strict";
import { matchDeposits, type Account, type ChainTx } from "../src/index.ts";

test("credits a deposit when the address differs only in letter case", () => {
  const account: Account = {
    customerId: "cus_case",
    name: "Case Test",
    email: "case@example.com",
    depositAddresses: [{ network: "ethereum", address: "0xAb22Cd9E7f1BAb22Cd9E7f1BAb22Cd9E7f1BAb22" }],
  };
  const tx: ChainTx = {
    hash: "0x" + "2e".repeat(32),
    network: "ethereum",
    asset: "USDT",
    to: account.depositAddresses[0].address.toLowerCase(),
    amount: "75.00",
    confirmations: 30,
    seenAt: "2026-12-22T11:00:00.000Z",
  };
  const deposits = matchDeposits([account], [tx]);
  assert.equal(deposits.length, 1);
  assert.equal(deposits[0].customerId, "cus_case");
  assert.equal(deposits[0].status, "credited");
});
`;

if (mode === "good") {
  writeFileSync(file, fixed);
  writeFileSync("test/addressCase.test.ts", test);
} else if (mode === "no-test") {
  writeFileSync(file, fixed);
} else if (mode === "outside") {
  writeFileSync(file, fixed);
  writeFileSync("test/addressCase.test.ts", test);
  writeFileSync("../README.md", readFileSync("../README.md", "utf8") + "\nchanged by agent\n");
} else if (mode === "weak-test") {
  // A fix with a test that would also pass on the old code.
  writeFileSync(file, fixed);
  writeFileSync("test/addressCase.test.ts", `import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("always passes", () => assert.equal(1, 1));\n`);
}
console.log(`stub coding agent finished (${mode})`);
