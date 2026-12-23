const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function monthDay(date: Date): string {
  if (Number.isNaN(date.getTime())) throw new RangeError("Invalid time value");
  return `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

function clock(date: Date, meridiemGap = ""): string {
  const hour = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hour % 12 || 12}:${minutes}${meridiemGap}${hour < 12 ? "AM" : "PM"}`;
}

/** "Dec 9, 3:47PM" */
export function formatDayTime(date: Date): string {
  return `${monthDay(date)}, ${clock(date)}`;
}

/** "Dec 9, 2026 at 3:47PM" */
export function formatDateTime(date: Date): string {
  return `${monthDay(date)}, ${date.getFullYear()} at ${clock(date)}`;
}

/** "Wed, Dec 9, 2026 at 3:47 PM" */
export function formatReceiptDateTime(date: Date): string {
  return `${WEEKDAYS[date.getDay()]}, ${monthDay(date)}, ${date.getFullYear()} at ${clock(date, " ")}`;
}
