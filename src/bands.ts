import { Band } from "./types";

/** One part is centered, two are left | right, three are left | center | right. */
export function parseBand(text: string): Band {
  const parts = text.split("|").map((part) => part.trim());
  if (parts.length === 1) {
    return ["", parts[0], ""];
  }
  if (parts.length === 2) {
    return [parts[0], "", parts[1]];
  }
  return [parts[0], parts[1], parts.slice(2).join(" | ")];
}

export function formatBand(band: Band): string {
  // "|" is the separator, so a literal one is stored as a look-alike
  const [left, center, right] = band.map((part) => part.trim().replace(/\|/g, "¦"));
  if (!left && !right) {
    return center;
  }
  return `${left} | ${center} | ${right}`;
}
