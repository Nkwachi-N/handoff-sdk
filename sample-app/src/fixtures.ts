import type { Account, ChainTx } from "./types.ts";

/** Made-up, mixed-case address for customer n. Not a real wallet. */
export const addr = (n: number): string =>
  "0x" + `Ab${n.toString(16).padStart(2, "0")}Cd9E7f1B`.repeat(4).slice(0, 40);

/** Made-up transaction hash n. */
export const hash = (n: number): string =>
  "0x" + `${n.toString(16).padStart(2, "0")}c4f19a7be2d3`.repeat(5).slice(0, 64);

const names = [
  "Ada Obi", "Tunde Bello", "Ngozi Eze", "Musa Ibrahim", "Kemi Ade",
  "Chidi Okoro", "Zainab Sule", "Femi Ojo", "Amaka Nwosu", "Bola Hassan",
];

export const customerId = (n: number): string => `cus_${String(n).padStart(3, "0")}`;

/** Ten made-up customers, each with one Ethereum deposit address. */
export const accounts: Account[] = names.map((name, i) => ({
  customerId: customerId(i + 1),
  name,
  email: `${name.toLowerCase().replace(" ", ".")}@example.com`,
  depositAddresses: [{ network: "ethereum", address: addr(i + 1) }],
}));

const tx = (n: number, to: string, confirmations: number, network = "ethereum"): ChainTx => ({
  hash: hash(n),
  network,
  asset: "USDT",
  to,
  amount: `${100 + n * 10}.00`,
  confirmations,
  seenAt: `2026-12-22T0${n % 10}:15:00.000Z`,
});

/**
 * Made-up chain activity.
 * - Customer 1: still confirming.
 * - Customers 2 to 7: confirmed, sent by wallets that write the address in lowercase.
 * - Customer 8: sent on the wrong network.
 * - Customer 9: nothing on chain.
 * - Customer 10: confirmed and credited.
 */
export const chainTxs: ChainTx[] = [
  tx(1, addr(1), 8),
  ...[2, 3, 4, 5, 6, 7].map((n) => tx(n, addr(n).toLowerCase(), 40 + n)),
  tx(8, addr(8), 55, "tron"),
  tx(10, addr(10), 64),
];
