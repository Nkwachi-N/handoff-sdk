/**
 * Removes personal details before anything leaves the support system for a ticket.
 * Pass any known customer names so they are removed too.
 */
export function redact(text: string, names: string[] = []): string {
  let out = text
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]")
    .replace(/\b0x[a-fA-F0-9]{64}\b/g, "[transaction hash]")
    .replace(/\b0x[a-fA-F0-9]{40}\b/g, "[wallet address]")
    .replace(/\b(T[1-9A-HJ-NP-Za-km-z]{33}|bc1[a-z0-9]{25,62}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})\b/g, "[wallet address]")
    .replace(/(?<![\w.])\+?\d[\d\s-]{8,14}\d(?![\w.])/g, "[phone number]");
  for (const name of names) {
    if (name.trim().length < 3) continue;
    out = out.replace(new RegExp(name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "[customer]");
  }
  return out;
}
