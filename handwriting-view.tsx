import type { DiaryInk } from "./handwriting";
import { viewport } from "ziran";

export function HandwritingView(props: { ink: DiaryInk[]; label: string }) {
  return (
    <div className="diary-handwriting">
      {props.ink.map((ink) => (
        <svg
          role="img"
          aria-label={props.label}
          viewBox={"0 0 " + ink.width + " " + ink.height}
          width={Math.min(608, viewport().width - 64, ink.width)}
          height={
            (Math.min(608, viewport().width - 64, ink.width) * ink.height) / ink.width
          }
        >
          {ink.paths.map((path) => (
            <path
              d={path}
              fill="none"
              stroke="currentColor"
              stroke-width={1.5}
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          ))}
        </svg>
      ))}
    </div>
  );
}
