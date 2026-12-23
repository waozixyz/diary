/** Where a time belongs when it needs a space, or undefined where it already reads well.
 * \p before and \p after are the entry without and with the inserted bold \p time. */
export function spacedTime(before: string, after: string, time: string): string | undefined {
  let at = after.lastIndexOf(time);
  while (at >= 0) {
    const left = after.slice(0, at);
    const right = after.slice(at + time.length);
    const opened = left.endsWith("**") ? left.slice(0, -2) : left;
    const closed = right.startsWith("**") ? right.slice(2) : right;
    // The time joins bold text beside it. Where it replaced a selection neither fits.
    if (before === opened + closed || before === left + right) {
      const previous = opened.slice(-1);
      const next = closed.slice(0, 1);
      const lead = previous === "" || previous.trim() === "" ? "" : " ";
      const trail = next === "" || next.trim() === "" ? "" : " ";
      return lead || trail ? lead + "**" + time + "**" + trail : undefined;
    }
    at = at > 0 ? after.lastIndexOf(time, at - 1) : -1;
  }
  return undefined;
}
