import { DiaryIcon } from "./icon";
import { calendarDate, dayOrdinal, lastDayOfMonth, weekday } from "ziran/time/calendar";
import { dateText, today } from "ziran/time/time";
import { t } from "./locale";

export function adjacentDay(date: number, offset: number): number {
  return calendarDate(dayOrdinal(date) + offset);
}

export function firstOfMonth(date: number): number {
  return Math.floor(date / 100) * 100 + 1;
}

export function adjacentMonth(date: number, offset: number): number {
  let year = Math.floor(date / 10000);
  let month = (Math.floor(date / 100) % 100) + offset;
  if (month < 1) {
    year--;
    month = 12;
  } else if (month > 12) {
    year++;
    month = 1;
  }
  return year * 10000 + month * 100 + 1;
}

export function dateTitle(date: number, locale: number, includeDay = true): string {
  const year = Math.floor(date / 10000);
  const month = Math.floor(date / 100) % 100;
  const pattern = t(locale, "month_" + month);
  const marker = pattern.indexOf("%d");
  const title = pattern.slice(0, marker) + year + pattern.slice(marker + 2);
  if (!includeDay) {
    return title;
  }
  const day = date % 100;
  if (marker === 0) {
    return title + day + (pattern.slice(-1) === "월" ? "일" : "日");
  }
  return day + " " + title;
}

function hasEntry(dates: number[], date: number): boolean {
  for (let index = 0; index < dates.length; index++) {
    if (dates[index] === date) {
      return true;
    }
  }
  return false;
}

export function DiaryCalendar(props: {
  month: number;
  selected: number;
  dates: number[];
  locale: number;
  onMonth: (month: number) => void;
  onDay: (date: number) => void;
  back: string;
  next: string;
}) {
  const year = Math.floor(props.month / 10000);
  const month = Math.floor(props.month / 100) % 100;
  const offset = weekday(dayOrdinal(props.month));
  const days = lastDayOfMonth(year, month);
  const rows: number[][] = [];
  for (let start = 0; start < offset + days; start += 7) {
    const row: number[] = [];
    for (let column = 0; column < 7; column++) {
      const day = start + column - offset + 1;
      row.push(day < 1 || day > days ? 0 : props.month + day - 1);
    }
    rows.push(row);
  }
  const weekdays = [
    "day_mon",
    "day_tue",
    "day_wed",
    "day_thu",
    "day_fri",
    "day_sat",
    "day_sun"
  ];
  return (
    <section className="diary-calendar" aria-label={t(props.locale, "focus_calendar")}>
      <div className="diary-calendar-heading">
        <button
          id="diary-previous-month"
          className="mui-text diary-icon-button"
          aria-label={props.back}
          disabled={year === 1 && month === 1}
          onClick={() => props.onMonth(adjacentMonth(props.month, -1))}
        >
          <DiaryIcon name="previous" />
        </button>
        <h2>{dateTitle(props.month, props.locale, false)}</h2>
        <button
          id="diary-next-month"
          className="mui-text diary-icon-button"
          aria-label={props.next}
          disabled={adjacentMonth(props.month, 1) > today()}
          onClick={() => props.onMonth(adjacentMonth(props.month, 1))}
        >
          <DiaryIcon name="next" />
        </button>
      </div>
      <div className="diary-calendar-weekdays">
        {weekdays.map((key) => (
          <span>{t(props.locale, key)}</span>
        ))}
      </div>
      {rows.map((row) => (
        <div className="diary-calendar-week">
          {row.map((date) =>
            date === 0 ? (
              <span />
            ) : (
              <button
                id={"diary-calendar-" + date}
                className={
                  "mui-text diary-calendar-day" +
                  (date === props.selected ? " diary-calendar-selected" : "")
                }
                disabled={date > today()}
                aria-label={dateText(date)}
                aria-pressed={date === props.selected}
                onClick={() => props.onDay(date)}
              >
                <span>{date % 100}</span>
                <span className="diary-calendar-mark" aria-hidden="true">
                  {hasEntry(props.dates, date) ? "•" : ""}
                </span>
              </button>
            )
          )}
        </div>
      ))}
    </section>
  );
}
