const paths = {
  account:
    "M16 8C16 10.21 14.21 12 12 12C9.79 12 8 10.21 8 8C8 5.79 9.79 4 12 4C14.21 4 16 5.79 16 8ZM4 20C4 17 7.58 15 12 15C16.42 15 20 17 20 20",
  drag: "M8 5H9M15 5H16M8 12H9M15 12H16M8 19H9M15 19H16",
  previous: "M15 5L8 12L15 19",
  next: "M9 5L16 12L9 19",
  calendar: "M4 5H20V20H4ZM4 10H20M8 3V7M16 3V7",
  undo: "M9 14L4 9L9 4M4 9H14C17.31 9 20 11.69 20 15C20 18.31 17.31 21 14 21H11",
  redo: "M15 14L20 9L15 4M20 9H10C6.69 9 4 11.69 4 15C4 18.31 6.69 21 10 21H13",
  spelling:
    "M10 3L12.3 9.7L19 12L12.3 14.3L10 21L7.7 14.3L1 12L7.7 9.7ZM19 2V8M16 5H22M19 16V20M17 18H21",
  time: "M21 12C21 16.97 16.97 21 12 21C7.03 21 3 16.97 3 12C3 7.03 7.03 3 12 3C16.97 3 21 7.03 21 12ZM12 7V12L15.5 14",
  photo:
    "M20 11V19H3V6H13M3 16L8 11L12 15L14.5 12.5L20 17M18 2V8M15 5H21",
  gallery:
    "M3 5H21V19H3ZM3 16L8 11L13 16L16 13L21 18M17.5 8.5C17.5 9.33 16.83 10 16 10C15.17 10 14.5 9.33 14.5 8.5C14.5 7.67 15.17 7 16 7C16.83 7 17.5 7.67 17.5 8.5Z"
};

export type DiaryIconName = keyof typeof paths;

export function DiaryIcon(props: { name: DiaryIconName }) {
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
