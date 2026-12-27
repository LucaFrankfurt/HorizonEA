type Numbers = number[];

const NUMBER = String.raw`\d+(?:\.\d+)*`;
const LIMIT = new RegExp(`^(\\^|~=|~>|~|>=|<=|>|<|={0,3})v?(${NUMBER})`);

/** The leading number of a text: "v22.11.0-alpine" → "22.11.0". */
export const leadingNumber = (text: string) => text.trim().match(new RegExp(`^v?(${NUMBER})`, "i"))?.[1] ?? null;

/** What the highest version below `limit` starts with: 5.0 → 4, 3.12 → 3.11. */
function below(limit: Numbers): Numbers {
  const start = limit.slice(0, limit.findLastIndex((n) => n > 0) + 1);
  return start.map((n, i) => (i === start.length - 1 ? n - 1 : n));
}

/** The lowest version of a range without "or", and what its highest version starts with (undefined = open). */
function bounds(range: string): { lowest: string; highest?: Numbers } | undefined {
  let lowest: string | undefined;
  let highest: Numbers | undefined;
  for (const part of range.replace(/([<>=~^])\s+/g, "$1").split(/[\s,]+/).filter(Boolean)) {
    const [, operator, version] = part.match(LIMIT) ?? [];
    if (!version) continue;
    const numbers = version.split(".").map(Number);
    if (operator === "<") highest = below(numbers);
    else if (operator === "<=") highest = numbers;
    else {
      lowest = version;
      // Below 1.0 the second number stands for the breaking changes: ^0.85.1 ends before 0.86.
      if (operator === "^") highest = numbers.slice(0, numbers.findIndex((n) => n > 0) + 1 || numbers.length);
      else if (operator === "~=") highest = numbers.slice(0, Math.max(1, numbers.length - 1));
      else if (operator.startsWith("~")) highest = numbers.slice(0, 2);
      else if (!operator.startsWith(">")) highest = numbers;
    }
  }
  return lowest ? { lowest, highest } : undefined;
}

/**
 * The leading numbers that all versions of a range share, in the notation of npm
 * or pip: "^16.4.6" is some 16. The lowest version would be an answer too, but
 * usually an old one with an earlier end of support than the one in use. Null
 * when the range leaves everything open: ">=20" is a minimum, and "^17 || ^18"
 * can be either. `least` says how many numbers must be shared, 2 for languages
 * that are supported per minor version.
 */
export function fixedVersion(range: string, least: 1 | 2 = 1): string | null {
  // "18 - 22" is a range as well.
  const ranges = range.replace(/\s-\s+/g, " <=").split(/\|\|?/).map(bounds);
  const ends = ranges.flatMap((r) => (r?.highest ? [r.lowest.split(".").map(Number), r.highest] : [[]]));
  const numbers = ranges[0]?.lowest.split(".") ?? [];
  const differs = numbers.findIndex((number, i) => ends.some((end) => end[i] !== Number(number)));
  const shared = differs < 0 ? numbers : numbers.slice(0, differs);
  return shared.length >= least ? shared.join(".") : null;
}
