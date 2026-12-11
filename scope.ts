import { isObject } from "ziran/json/json";
import type { AccountScope } from "ziran/storage/accounts";

export interface DiaryScope extends AccountScope {
  localUser?: string;
}

export function diaryScope(value: unknown): DiaryScope | undefined {
  if (
    !isObject(value) ||
    typeof value.owner !== "string" ||
    typeof value.node !== "string"
  ) {
    return undefined;
  }
  const owner = value.owner,
    node = value.node,
    localUser = value.localUser;
  if (owner !== "" && node !== "" && localUser === undefined) {
    return { owner: owner as string, node: node as string };
  }
  if (
    owner === "" &&
    node === "" &&
    typeof localUser === "string" &&
    localUser.length > 0 &&
    localUser.length <= 128
  ) {
    return { owner: "", node: "", localUser };
  }
  return undefined;
}

export function sameDiaryScope(a: DiaryScope, b: DiaryScope): boolean {
  return a.owner === b.owner && a.node === b.node && a.localUser === b.localUser;
}
