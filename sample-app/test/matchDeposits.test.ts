import { test } from "node:test";
import assert from "node:assert/strict";
import { matchDeposits, type Account, type ChainTx } from "../src/index.ts";

const account: Account = {
  customerId: "cus_t1",
  name: "Test Customer",
  email: "test@example.com",
  depositAddresses: [{ network: "ethereum", address: "0xAb11Cd9E7f1BAb11Cd9E7f1BAb11Cd9E7f1BAb11" }],
};

const tx = (over: Partial<ChainTx> = {}): ChainTx => ({
  hash: "0x" + "1f".repeat(32),
  network: "ethereum",
  asset: "USDT",
  to: account.depositAddresses[0].address,
  amount: "50.00",
  confirmations: 25,
  seenAt: "2026-12-22T10:00:00.000Z",
  ...over,
});

test("credits a confirmed deposit sent to the customer's address", () => {
  const [deposit] = matchDeposits([account], [tx()]);
  assert.equal(deposit.customerId, "cus_t1");
  assert.equal(deposit.status, "credited");
});

test("keeps a deposit pending until it has enough confirmations", () => {
  const [deposit] = matchDeposits([account], [tx({ confirmations: 3 })]);
  assert.equal(deposit.status, "pending");
  assert.equal(deposit.requiredConfirmations, 20);
});

test("ignores a transaction sent to an unknown address", () => {
  const deposits = matchDeposits([account], [tx({ to: "0x" + "00".repeat(20) })]);
  assert.equal(deposits.length, 0);
});

test("ignores a transaction sent on a different network", () => {
  const deposits = matchDeposits([account], [tx({ network: "tron" })]);
  assert.equal(deposits.length, 0);
});
