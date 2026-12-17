import { parseJson } from "ziran";

/** Original pen geometry; colors belong to the current display theme. */
export interface DiaryInk {
  width: number;
  height: number;
  paths: string[];
}

function validPath(path: string): boolean {
  let command = "",
    count = 0,
    arity = 0,
    index = 0;
  while (index < path.length) {
    const character = path[index];
    if (" ,\n\r\t".includes(character)) {
      index++;
      continue;
    }
    if ("MLQZmlqz".includes(character)) {
      if (command !== "" && arity > 0 && (count === 0 || count % arity !== 0))
        return false;
      command = character;
      count = 0;
      arity =
        character === "Q" || character === "q"
          ? 4
          : character === "Z" || character === "z"
            ? 0
            : 2;
      index++;
      continue;
    }
    if (command === "" || arity === 0) return false;
    const start = index;
    if (path[index] === "-") index++;
    let digits = 0;
    while (index < path.length && path[index] >= "0" && path[index] <= "9") {
      index++;
      digits++;
    }
    if (path[index] === ".") {
      index++;
      while (index < path.length && path[index] >= "0" && path[index] <= "9") {
        index++;
        digits++;
      }
    }
    if (digits === 0 || Math.abs(Number(path.slice(start, index))) > 32768)
      return false;
    count++;
  }
  return command !== "" && (arity === 0 || (count > 0 && count % arity === 0));
}

export function validDiaryInk(value: unknown): value is DiaryInk[] {
  if (!Array.isArray(value) || value.length > 64) return false;
  let characters = 0;
  for (const item of value) {
    if (item === null || typeof item !== "object") return false;
    const ink = item as Record<string, unknown>;
    if (
      typeof ink.width !== "number" ||
      typeof ink.height !== "number" ||
      !(ink.width > 0 && ink.width <= 8192 && ink.height > 0 && ink.height <= 8192) ||
      !Array.isArray(ink.paths) ||
      ink.paths.length < 1 ||
      ink.paths.length > 5000
    )
      return false;
    for (const path of ink.paths) {
      if (
        typeof path !== "string" ||
        path.length < 4 ||
        (path[0] !== "M" && path[0] !== "m")
      )
        return false;
      characters += path.length;
      if (characters > 2000000) return false;
      for (let index = 0; index < path.length; index++) {
        // Restrict persisted vectors to geometry, without arbitrary SVG/XML,
        // URLs, style declarations, external resources or executable markup.
        if (!"MLQZmlqz0123456789., -\n\r\t".includes(path[index])) return false;
      }
      if (!validPath(path)) return false;
    }
  }
  return true;
}

export function diaryInk(document: string): DiaryInk[] {
  const parsed = parseJson(document);
  if (!parsed.ok || parsed.value === null || typeof parsed.value !== "object")
    return [];
  const value = (parsed.value as Record<string, unknown>).handwriting;
  return validDiaryInk(value) ? value : [];
}

/** Export the same editable vector geometry as a standalone, color-neutral SVG. */
export function diaryInkSvg(ink: DiaryInk): string {
  if (!validDiaryInk([ink])) return "";
  let result =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
    ink.width +
    " " +
    ink.height +
    '" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">';
  for (const path of ink.paths) result += '<path d="' + path + '"/>';
  return result + "</svg>";
}
