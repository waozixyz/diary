export type DiaryIconName =
  | "print"
  | "camera"
  | "settings"
  | "lists"
  | "previous"
  | "next"
  | "calendar"
  | "undo"
  | "redo"
  | "spelling"
  | "time"
  | "attachment"
  | "gallery";

export function DiaryIcon(props: { name: DiaryIconName }) {
  const paths: Record<string, string> = {
    print: "M6 9V3H18V9M6 17H3V9H21V17H18M6 14H18V21H6ZM17 11H18",
    camera: "M3 6H7L9 3H15L17 6H21V21H3ZM16 13A4 4 0 1 1 8 13A4 4 0 1 1 16 13",
    settings: "M4 7H20M4 17H20M8 4V10M16 14V20",
    lists: "M3 4H7V8H3ZM10 6H21M3 11H7V15H3ZM10 13H21M3 18H7V22H3ZM10 20H21",
    previous: "M15 5L8 12L15 19",
    next: "M9 5L16 12L9 19",
    calendar: "M4 5H20V20H4ZM4 10H20M8 3V7M16 3V7",
    undo: "M9 14L4 9L9 4M4 9H14C17.31 9 20 11.69 20 15C20 18.31 17.31 21 14 21H11",
    redo: "M15 14L20 9L15 4M20 9H10C6.69 9 4 11.69 4 15C4 18.31 6.69 21 10 21H13",
    spelling:
      "M10 3L12.3 9.7L19 12L12.3 14.3L10 21L7.7 14.3L1 12L7.7 9.7ZM19 2V8M16 5H22M19 16V20M17 18H21",
    time: "M21 12C21 16.97 16.97 21 12 21C7.03 21 3 16.97 3 12C3 7.03 7.03 3 12 3C16.97 3 21 7.03 21 12ZM12 7V12L15.5 14",
    attachment:
      "M21 11L12 20C9.8 22.2 6.2 22.2 4 20C1.8 17.8 1.8 14.2 4 12L14 2C15.66 0.34 18.34 0.34 20 2C21.66 3.66 21.66 6.34 20 8L10 18C8.9 19.1 7.1 19.1 6 18C4.9 16.9 4.9 15.1 6 14L15 5",
    gallery:
      "M3 5H21V19H3ZM3 16L8 11L13 16L16 13L21 18M17.5 8.5C17.5 9.33 16.83 10 16 10C15.17 10 14.5 9.33 14.5 8.5C14.5 7.67 15.17 7 16 7C16.83 7 17.5 7.67 17.5 8.5Z"
  };
  return (
    <svg width={24} height={24} viewBox="0 0 24 24" aria-hidden={true}>
      <path
        d={paths[props.name]}
        fill="none"
        stroke="currentColor"
        stroke-width={1.8}
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}
