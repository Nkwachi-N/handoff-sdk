import { REQUIRED_CONFIRMATIONS, type Account, type ChainTx, type LedgerDeposit } from "./types.ts";

/** Finds the account that owns the address a transaction was sent to. */
export function findAccountForDeposit(accounts: Account[], tx: ChainTx): Account | undefined {
  return accounts.find((account) =>
    account.depositAddresses.some((d) => d.network === tx.network && d.address === tx.to),
  );
}

/**
 * Turns incoming chain transactions into ledger deposits.
 * A transaction that matches no account is left out and stays uncredited.
 */
export function matchDeposits(accounts: Account[], txs: ChainTx[]): LedgerDeposit[] {
  const deposits: LedgerDeposit[] = [];
  for (const tx of txs) {
    const account = findAccountForDeposit(accounts, tx);
    if (!account) continue;
    const required = REQUIRED_CONFIRMATIONS[tx.network] ?? 20;
    deposits.push({
      id: `dep_${tx.hash.slice(2, 10)}`,
      customerId: account.customerId,
      txHash: tx.hash,
      network: tx.network,
      asset: tx.asset,
      amount: tx.amount,
      status: tx.confirmations >= required ? "credited" : "pending",
      confirmations: tx.confirmations,
      requiredConfirmations: required,
      createdAt: tx.seenAt,
    });
  }
  return deposits;
}
