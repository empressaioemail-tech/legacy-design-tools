/**
 * An optional machine-readable `test` on a conditional setback branch: `{ on, op, value }`.
 *
 * Added ONLY when the branch's own condition text states it as a number ("2 stories or fewer", "height over 35 ft",
 * "lot width >= 50 ft"). It is never inferred from a label, a citation or a number word ("one story"), and any text that
 * could be read two ways (two numbers, two subjects, two directions, no unit where one is needed) gives no test: the
 * words stay in `condition` and the reader decides. A `test` the door itself already carries is passed through when it is
 * well formed.
 */
export type BranchTest = { on: string; op: "<=" | "<" | ">=" | ">" | "=="; value: number };

const OPS = new Set(["<=", "<", ">=", ">", "=="]);

const SUBJECTS: Array<{ on: string; re: RegExp; unit: RegExp | null }> = [
  { on: "stories", re: /\b(stor(?:y|ies)|floors?)\b/i, unit: null },
  { on: "heightFt", re: /\b(height|tall)\b/i, unit: /\b(?:ft|feet|foot)\b|'/i },
  { on: "lotWidthFt", re: /\b(lot width|lot frontage|frontage)\b/i, unit: /\b(?:ft|feet|foot)\b|'/i },
  { on: "lotAreaSqFt", re: /\b(lot area|lot size)\b/i, unit: /\b(?:sq\.?\s?ft|sf|square feet|square foot)\b/i },
];

const WORD_OPS: Array<{ op: BranchTest["op"]; re: RegExp }> = [
  { op: "<=", re: /\b(?:up to|no more than|not more than|not exceeding|at most|maximum|max\.?)\b|\bor (?:fewer|less)\b/i },
  { op: "<", re: /\b(?:under|less than|below|fewer than)\b/i },
  { op: ">=", re: /\b(?:at least|minimum|min\.?)\b|\bor (?:more|greater)\b/i },
  { op: ">", re: /\b(?:more than|over|exceeding|greater than|above|taller than)\b/i },
];

export function validBranchTest(t: unknown): BranchTest | null {
  if (!t || typeof t !== "object" || Array.isArray(t)) return null;
  const r = t as Record<string, unknown>;
  if (typeof r.on !== "string" || !r.on.trim() || typeof r.op !== "string" || !OPS.has(r.op) || typeof r.value !== "number" || !Number.isFinite(r.value)) return null;
  return { on: r.on.trim(), op: r.op as BranchTest["op"], value: r.value };
}

export function branchTestFromCondition(condition: string | null): BranchTest | null {
  if (!condition) return null;
  const text = condition.replace(/\s+/g, " ").trim();
  const numbers = text.match(/\d+(?:\.\d+)?/g);
  if (!numbers || numbers.length !== 1) return null;
  const subjects = SUBJECTS.filter((s) => s.re.test(text));
  if (subjects.length !== 1) return null;
  const subject = subjects[0]!;
  if (subject.unit && !subject.unit.test(text)) return null;
  const value = Number(numbers[0]);
  if (!Number.isFinite(value)) return null;
  // symbols first: "<=", "≤", "<", ">=", "≥", ">", "=="
  const sym = text.match(/<=|≤|>=|≥|==|<|>/g);
  let op: BranchTest["op"] | null = null;
  if (sym) {
    if (sym.length !== 1) return null;
    op = sym[0] === "<=" || sym[0] === "≤" ? "<=" : sym[0] === ">=" || sym[0] === "≥" ? ">=" : sym[0] === "<" ? "<" : sym[0] === ">" ? ">" : "==";
  } else {
    const hits = WORD_OPS.filter((w) => w.re.test(text));
    if (hits.length > 1) return null;
    if (hits.length === 1) op = hits[0]!.op;
    else if (subject.on === "stories" && /^\d+(?:\.\d+)?[- ]stor(?:y|ies)\b/i.test(text)) op = "==";
  }
  return op ? { on: subject.on, op, value } : null;
}
