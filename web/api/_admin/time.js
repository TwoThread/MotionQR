// Calendar days and hours in the organisation's time zone.
const formats = new Map();

export function validZone(zone) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return typeof zone === "string" && zone.length < 60;
  } catch {
    return false;
  }
}

/** { day: "YYYY-MM-DD", weekday: 0 (Sunday)..6, minutes: since midnight } */
export function local(at, zone) {
  if (!formats.has(zone)) {
    formats.set(zone, new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }));
  }
  const part = Object.fromEntries(formats.get(zone).formatToParts(at).map(({ type, value }) => [type, value]));
  const day = `${part.year}-${part.month}-${part.day}`;
  return { day, weekday: new Date(`${day}T00:00:00Z`).getUTCDay(), minutes: part.hour * 60 + Number(part.minute) };
}

export const addDays = (day, count) => new Date(Date.parse(`${day}T00:00:00Z`) + count * 864e5).toISOString().slice(0, 10);

/** The moment a local clock shows `minutes` on `day`. */
export function moment(day, minutes, zone) {
  const target = Date.parse(`${day}T00:00:00Z`) + minutes * 60000;
  let at = target;
  for (let i = 0; i < 2; i++) { // the second pass settles daylight-saving changes
    const seen = local(at, zone);
    at += target - (Date.parse(`${seen.day}T00:00:00Z`) + seen.minutes * 60000);
  }
  return at;
}
