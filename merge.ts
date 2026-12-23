// Joins two versions of a day that were written on different devices without
// knowing each other. Nothing either of them wrote is dropped, and both devices
// come to the same result, whichever of them joins them.
import type { DiaryInk } from "./handwriting";

// Longer texts are compared as a whole between their first and last difference.
const comparedCells = 4000000;

/** For each line of A its partner in B, or -1. Partners keep their order. */
function partners(a: string[], b: string[]): number[] {
  const found: number[] = [];
  for (let i = 0; i < a.length; i++) {
    found.push(-1);
  }
  let start = 0,
    endA = a.length,
    endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) {
    found[start] = start;
    start++;
  }
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
    found[endA] = endB;
  }
  const rows = endA - start,
    columns = endB - start;
  if (rows === 0 || columns === 0 || rows * columns > comparedCells) {
    return found;
  }
  const width = columns + 1,
    lengths: number[] = [];
  for (let i = 0; i < (rows + 1) * width; i++) {
    lengths.push(0);
  }
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = columns - 1; j >= 0; j--) {
      lengths[i * width + j] =
        a[start + i] === b[start + j]
          ? lengths[(i + 1) * width + j + 1] + 1
          : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
    }
  }
  let i = 0,
    j = 0;
  while (i < rows && j < columns) {
    if (a[start + i] === b[start + j]) {
      found[start + i] = start + j;
      i++;
      j++;
    } else if (lengths[(i + 1) * width + j] >= lengths[i * width + j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return found;
}

function same(a: string[], b: string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function blank(lines: string[]): boolean {
  for (const line of lines) {
    if (line.trim() !== "") {
      return false;
    }
  }
  return true;
}

/** Whether LONG has every line of SHORT in the same order. */
function holds(long: string[], short: string[]): boolean {
  let at = 0;
  for (let i = 0; i < long.length && at < short.length; i++) {
    if (long[i] === short[at]) {
      at++;
    }
  }
  return at === short.length;
}

function both(base: string[], first: string[], second: string[]): string[] {
  if (blank(first) || holds(second, first)) {
    return second;
  }
  if (blank(second) || holds(first, second)) {
    return first;
  }
  if (first.length === 1 && second.length === 1) {
    // One device had written further in the same line.
    if (second[0].startsWith(first[0])) {
      return second;
    }
    if (first[0].startsWith(second[0])) {
      return first;
    }
    // Both had: the line stays once, with both endings.
    if (
      base.length === 1 &&
      base[0] !== "" &&
      first[0].startsWith(base[0] + " ") &&
      second[0].startsWith(base[0] + " ")
    ) {
      return [first[0], second[0].slice(base[0].length).trim()];
    }
  }
  return together(first, second);
}

/** All lines of both. One that both have stays once, also where two devices had
    joined the same lines in a different order. */
function together(first: string[], second: string[]): string[] {
  const found = partners(first, second),
    taken: boolean[] = second.map(() => false);
  for (const at of found) {
    if (at >= 0) {
      taken[at] = true;
    }
  }
  for (let i = 0; i < first.length; i++) {
    if (found[i] >= 0 || first[i].trim() === "") {
      continue;
    }
    for (let j = 0; j < second.length; j++) {
      if (!taken[j] && second[j] === first[i]) {
        taken[j] = true;
        break;
      }
    }
  }
  const result: string[] = [];
  let at = 0;
  for (let i = 0; i <= first.length; i++) {
    const until = i === first.length ? second.length : found[i];
    if (until < 0) {
      result.push(first[i]);
      continue;
    }
    for (; at < until; at++) {
      if (!taken[at]) {
        result.push(second[at]);
      }
    }
    if (i < first.length) {
      result.push(first[i]);
      at = until + 1;
    }
  }
  return result;
}

/** The lines both have, as a stand-in where the common origin is not known. */
function shared(a: string[], b: string[]): string[] {
  const found = partners(a, b),
    lines: string[] = [];
  for (let i = 0; i < a.length; i++) {
    if (found[i] >= 0) {
      lines.push(a[i]);
    }
  }
  return lines;
}

/** Whether TEXT, from an app that doesn't say so, was written without knowing AFTER:
    it has nothing of what AFTER added to BEFORE, and more than an earlier state. */
export function writtenWithout(text: string, before: string, after: string): boolean {
  const old = before.split("\n"),
    lines = text.split("\n");
  let added = false,
    own = false;
  for (const line of after.split("\n")) {
    if (line.trim() !== "" && !old.includes(line)) {
      if (lines.includes(line)) {
        return false;
      }
      added = true;
    }
  }
  for (const line of lines) {
    own = own || (line.trim() !== "" && !old.includes(line));
  }
  return added && own;
}

/**
 * The text with the changes of FIRST and SECOND, the earlier one first. BASE is
 * the text both were written from, where it is known. A line that only one of them
 * removed is gone; where both changed the same lines, both versions stay.
 */
export function mergeDiaryText(
  base: string | undefined,
  first: string,
  second: string
): string {
  if (first === second || second.trim() === "") {
    return base !== undefined && second === "" && first === base ? second : first;
  }
  if (first.trim() === "") {
    return base !== undefined && first === "" && second === base ? first : second;
  }
  const a = first.split("\n"),
    b = second.split("\n");
  const origin = base === undefined || base === "" ? shared(a, b) : base.split("\n");
  if (blank(origin)) {
    // Two entries of their own.
    return holds(b, a) || second.startsWith(first)
      ? second
      : holds(a, b) || first.startsWith(second)
        ? first
        : first + "\n\n" + second;
  }
  const inA = partners(origin, a),
    inB = partners(origin, b);
  let result: string[] = [],
    from = 0,
    fromA = 0,
    fromB = 0;
  for (let at = 0; at <= origin.length; at++) {
    const end = at === origin.length;
    if (!end && (inA[at] < 0 || inB[at] < 0)) {
      continue;
    }
    const untilA = end ? a.length : inA[at],
      untilB = end ? b.length : inB[at];
    const old = origin.slice(from, at),
      partA = a.slice(fromA, untilA),
      partB = b.slice(fromB, untilB);
    result = result.concat(
      same(partA, old)
        ? partB
        : same(partB, old) || same(partA, partB)
          ? partA
          : both(old, partA, partB)
    );
    if (!end) {
      result.push(origin[at]);
      from = at + 1;
      fromA = untilA + 1;
      fromB = untilB + 1;
    }
  }
  return result.join("\n");
}

function hasInk(list: DiaryInk[], encoded: string): boolean {
  for (const ink of list) {
    if (JSON.stringify(ink) === encoded) {
      return true;
    }
  }
  return false;
}

/** The drawings of both; one that only one of them removed is gone. */
export function mergeDiaryInk(
  base: DiaryInk[] | undefined,
  first: DiaryInk[],
  second: DiaryInk[]
): DiaryInk[] {
  const result: DiaryInk[] = [];
  for (const ink of first) {
    const encoded = JSON.stringify(ink);
    if (hasInk(second, encoded) || base === undefined || !hasInk(base, encoded)) {
      result.push(ink);
    }
  }
  for (const ink of second) {
    const encoded = JSON.stringify(ink);
    if (!hasInk(first, encoded) && (base === undefined || !hasInk(base, encoded))) {
      result.push(ink);
    }
  }
  return result;
}
