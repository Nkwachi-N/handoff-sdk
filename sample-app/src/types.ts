export interface Account {
  customerId: string;
  name: string;
  email: string;
  depositAddresses: { network: string; address: string }[];
}

export interface ChainTx {
  hash: string;
  network: string;
  asset: string;
  to: string;
  amount: string;
  confirmations: number;
  seenAt: string;
}

export interface LedgerDeposit {
  id: string;
  customerId: string;
  txHash: string;
  network: string;
  asset: string;
  amount: string;
  status: "pending" | "credited";
  confirmations: number;
  requiredConfirmations: number;
  createdAt: string;
}

/** Placeholder values for the demo, not any real exchange's rules. */
export const REQUIRED_CONFIRMATIONS: Record<string, number> = {
  ethereum: 20,
  tron: 19,
  bitcoin: 3,
};
