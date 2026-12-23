// Joining two versions of a day. Runs without an account, storage or window.
import { print } from "ziran";
import { mergeDiaryInk, mergeDiaryText, writtenWithout } from "../merge";

function expect(
  base: string | undefined,
  first: string,
  second: string,
  wanted: string,
  label: string
) {
  const result = mergeDiaryText(base, first, second);
  if (result !== wanted) {
    throw new Error(label + ": " + JSON.stringify(result));
  }
}

export function main() {
  expect("", "Walk", "Swim", "Walk\n\nSwim", "two new entries");
  expect(undefined, "Walk", "Swim", "Walk\n\nSwim", "two entries of unknown origin");
  expect("A\nB\nC", "A1\nB\nC", "A\nB\nC1", "A1\nB\nC1", "different lines");
  expect("A\nB", "A\nB\nC", "0\nA\nB", "0\nA\nB\nC", "added above and below");
  expect("A\nB", "A\nB\nC", "A\nB\nD", "A\nB\nC\nD", "both added below");
  expect("Good day.", "Good day. Walk", "Good day. Swim", "Good day. Walk\nSwim", "both wrote on");
  expect("A\nB\nC", "A\nC", "A\nB\nC\nD", "A\nC\nD", "a removed line stays removed");
  expect("A\nB\nC", "A\nC", "A\nB2\nC", "A\nB2\nC", "removed here, changed there");
  expect("A\nB\nC", "A\nB1\nC", "A\nB2\nC", "A\nB1\nB2\nC", "the same line changed twice");
  expect("A", "A\nX\nY\nZ", "A\nY\nQ\nX", "A\nX\nY\nZ\nQ", "joined in another order");
  expect(undefined, "A\nB\nX", "A\nB\nY", "A\nB\nX\nY", "shared lines stay once");
  expect(undefined, "A\nB", "A\nB\nC", "A\nB\nC", "one holds the other");
  expect(undefined, "no", "I know", "no\n\nI know", "a word inside another is no copy");
  expect("A", "", "A", "", "an emptied day stays empty");
  expect("A", "", "A\nB", "A\nB", "emptied here, written on there");
  expect("A", "A\nB", "A\nB", "A\nB", "the same change");
  let long = "";
  for (let i = 0; i < 1500; i++) {
    long += "line " + i + "\n";
  }
  const started = Date.now();
  expect(long, "top\n" + long, long + "end", "top\n" + long + "end", "a long day");
  if (Date.now() - started > 2000) {
    throw new Error("a long day takes " + (Date.now() - started) + " ms");
  }
  if (
    !writtenWithout("A\nold", "A", "A\nnew") ||
    writtenWithout("A\nnew\nold", "A", "A\nnew") ||
    writtenWithout("A", "A", "A\nnew") ||
    writtenWithout("", "A", "A\nnew") ||
    writtenWithout("B", "A\nB", "B")
  ) {
    throw new Error("an older app that didn't know a version");
  }
  // Joined again with either side, a result stays as it is.
  const texts = ["", "A", "A\nB", "B\nA\nC", "A\n\nC", "X", "A\nX\nC"];
  for (const base of texts) {
    for (const first of texts) {
      for (const second of texts) {
        const joined = mergeDiaryText(base, first, second);
        for (const line of (first + "\n" + second).split("\n")) {
          if (line !== "" && base.split("\n").indexOf(line) < 0 && joined.split("\n").indexOf(line) < 0) {
            throw new Error("lost " + JSON.stringify([line, base, first, second, joined]));
          }
        }
        if (mergeDiaryText(first, first, joined) !== joined) {
          throw new Error("changes again " + JSON.stringify([base, first, second]));
        }
      }
    }
  }
  const one = { width: 10, height: 10, paths: ["M1 1L2 2"] },
    two = { width: 20, height: 10, paths: ["M1 1L3 3"] },
    three = { width: 30, height: 10, paths: ["M1 1L4 4"] };
  const inks = mergeDiaryInk([one], [one, two], [three]);
  if (JSON.stringify(inks) !== JSON.stringify([two, three])) {
    throw new Error("drawings " + JSON.stringify(inks));
  }
  print("PASS two versions of a day are joined and nothing is lost");
}
