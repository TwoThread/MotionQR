// May this person open this screen now? Everything is refused unless a rule
// allows it. No storage here, so the dashboard's checker and the door use
// exactly the same decision.
import { local } from "./time.js";

const minutes = clock => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));

function onTime(rule, now) {
  const from = minutes(rule.from), to = minutes(rule.to);
  const today = rule.days.includes(now.weekday), yesterday = rule.days.includes((now.weekday + 6) % 7);
  if (from < to) return today && now.minutes >= from && now.minutes < to;
  // Past midnight: the hours after it belong to the day the window began.
  return (today && now.minutes >= from) || (yesterday && now.minutes < to);
}

export const coversPerson = ({ who }, person) =>
  who.all || who.people.includes(person.id) || who.groups.some(group => person.groups.includes(group));
export const coversScreen = ({ where }, screen) =>
  where.all || where.screens.includes(screen.id) || where.sites.includes(screen.site);

/** { ok, reason, rule } */
export function decide({ person, screen, rules, settings, at = Date.now() }) {
  const no = reason => ({ ok: false, reason });
  if (settings.lockdown) return no("lockdown");
  if (!screen || screen.status !== "active") return no("screen_disabled");
  if (!person || person.status !== "active") return no("person_suspended");
  const now = local(at, settings.zone);
  if (person.from && now.day < person.from) return no("not_started");
  if (person.until && now.day > person.until) return no("ended");
  const reaching = rules.filter(rule => rule.enabled && coversPerson(rule, person) && coversScreen(rule, screen));
  if (!reaching.length) return no("no_rule");
  const rule = reaching.find(candidate => onTime(candidate, now));
  return rule ? { ok: true, reason: "allowed", rule: rule.name } : no("wrong_time");
}
