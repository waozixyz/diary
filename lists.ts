/** Host supplies lists only for the currently selected journal scope. */
export interface DiaryPrintList {
  title: string;
  items: { text: string; checked: boolean }[];
}
export interface DiaryHostLists {
  read: () => DiaryPrintList[];
  habits?: () => DiaryPrintList[] | undefined;
  open: () => void;
}
