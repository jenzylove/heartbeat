// Small display helpers: ADA amounts, times, hashes.

export const LOVELACE = 1_000_000n;

/** Lovelace as ADA text: "3 ADA", "2.5 ADA", "0.123456 ADA". */
export function ada(lovelace: bigint | number | string, unit = true): string {
  const l = BigInt(lovelace);
  const neg = l < 0n;
  const abs = neg ? -l : l;
  const whole = abs / LOVELACE;
  const frac = (abs % LOVELACE).toString().padStart(6, "0").replace(/0+$/, "");
  const text = `${neg ? "-" : ""}${whole.toLocaleString("en-US")}${frac ? "." + (frac.length < 2 ? frac.padEnd(2, "0") : frac) : ""}`;
  return unit ? `${text} ADA` : text;
}

/** ADA typed by a person, in lovelace; null when it is not a number. */
export function parseAda(text: string): bigint | null {
  const t = text.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(t)) return null;
  const [w, f = ""] = t.split(".");
  return BigInt(w!) * LOVELACE + BigInt(f.padEnd(6, "0"));
}

/** 14:02:05 in the viewer's time zone. */
export function clock(ms: number | bigint, seconds = true): string {
  return new Date(Number(ms)).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" } : {}),
  });
}

/** Mon 14 Dec, 14:02 when not today, else 14:02. */
export function when(ms: number | bigint): string {
  const d = new Date(Number(ms));
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return sameDay ? time : `${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}, ${time}`;
}

/** "in 1 min 20 s", "now", "2 min ago". */
export function countdown(targetMs: number, nowMs: number): string {
  const diff = Math.round((targetMs - nowMs) / 1000);
  const abs = Math.abs(diff);
  if (abs < 2) return "now";
  const h = Math.floor(abs / 3600);
  const m = Math.floor((abs % 3600) / 60);
  const s = abs % 60;
  const text = h > 0 ? `${h} h ${m} min` : m > 0 ? `${m} min ${s} s` : `${s} s`;
  return diff > 0 ? `in ${text}` : `${text} ago`;
}

/** A signed duration: "+12 s", "+1 min 4 s", "on time". */
export function lateness(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s <= 0) return "on time";
  const m = Math.floor(s / 60);
  return m > 0 ? `+${m} min ${s % 60} s` : `+${s} s`;
}

export function short(hash: string, head = 8, tail = 6): string {
  return hash.length <= head + tail + 1 ? hash : `${hash.slice(0, head)}…${hash.slice(-tail)}`;
}
