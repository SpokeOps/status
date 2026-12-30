// Draws status.json (the checks, check.mjs) and notes.txt (what we write by hand). Everything is set as text.

export const PARTS = [
  ["website", "Website"],
  ["api", "API"],
  ["signin", "Sign-in"],
];
const DAYS = 90;
/** GitHub starts the checks late at busy hours; past this a last check says nothing about now. */
export const OLD_MS = 45 * 60_000;

const list = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
const nameOf = (id) => PARTS.find(([p]) => p === id)?.[1] ?? id;
const time = (iso) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const date = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const dayName = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
/** "2:05 PM" today, "Dec 29, 2:05 PM" on another day. */
export const moment = (iso, now) => (date(iso) === date(now) ? time(iso) : `${date(iso)}, ${time(iso)}`);

export function isOld(status, now) {
  return Date.parse(now) - Date.parse(status.checkedAt) > OLD_MS;
}

export function headline(status, now) {
  if (!status) return "Couldn't load the checks";
  if (isOld(status, now)) return `No check since ${moment(status.checkedAt, now)}`;
  const down = PARTS.filter(([id]) => status.parts[id] && !status.parts[id].up).map(([, name]) => name);
  if (!down.length) return "SpokeOps is up";
  if (down.length === PARTS.length) return "SpokeOps isn't answering";
  return `${list(down)} ${down.length === 1 ? "isn't" : "aren't"} answering`;
}

/** One entry a day, oldest first: {day, tone, words}. A day without a check is grey. */
export function barsOf(status, id, now) {
  const kept = new Map((status.days ?? []).map((d) => [d.day, d[id]]));
  return Array.from({ length: DAYS }, (_, i) => {
    const day = new Date(Date.parse(now) - (DAYS - 1 - i) * 86_400_000).toISOString().slice(0, 10);
    const [good, bad] = kept.get(day) ?? [0, 0];
    if (!good && !bad) return { day, tone: "", words: dayName(day) };
    if (!bad) return { day, tone: "up", words: `${dayName(day)}: up` };
    // 12 checks are an hour.
    return { day, tone: bad >= 12 || !good ? "down" : "some", words: `${dayName(day)}: ${bad} of ${good + bad} checks failed` };
  });
}

/** The share of checks that passed, cut and not rounded: 100% only when none failed. */
export function share(status, id) {
  let good = 0, bad = 0;
  for (const d of status.days ?? []) {
    good += d[id]?.[0] ?? 0;
    bad += d[id]?.[1] ?? 0;
  }
  return good + bad ? `${Math.floor((good / (good + bad)) * 10_000) / 100}%` : "";
}

export function lasted(from, until) {
  const min = Math.max(1, Math.round((Date.parse(until) - Date.parse(from)) / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
}

/** Outages are kept for 90 days, so from then on that is all this can say. */
export function noneSince(status, now) {
  return Date.parse(now) - Date.parse(status.since) < DAYS * 86_400_000 ? `None since ${date(status.since)}.` : `None in ${DAYS} days.`;
}

/** notes.txt: under NOW and under BEFORE, notes with an empty line between them; the first line of each is its title. */
export function notesOf(text) {
  const out = { now: [], before: [] };
  let into = null, note = null;
  for (const raw of (text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (/^(NOW|BEFORE):?$/i.test(line)) { into = out[line.replace(":", "").toLowerCase()]; note = null; continue; }
    if (!line) { note = null; continue; }
    if (!into) continue;
    if (note) note.text.push(line);
    else into.push((note = { title: line, text: [] }));
  }
  return out;
}

// ── Drawing ──────────────────────────────────────────────────────────────────

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}
const at = (id) => document.getElementById(id);

function drawPart(status, id, name, now) {
  const li = el("li", "part");
  const row = el("div", "row");
  const old = isOld(status, now), up = status.parts[id]?.up;
  row.append(el("span", "name", name), old ? el("span", "state", time(status.checkedAt)) : el("span", `state ${up ? "up" : "down"}`, up ? "Up" : "Not answering"));
  const bars = el("div", "days");
  bars.setAttribute("role", "img");
  const days = barsOf(status, id, now);
  const bad = days.filter((d) => d.tone === "some" || d.tone === "down");
  bars.setAttribute("aria-label", bad.length ? bad.map((d) => d.words).join(". ") : "Up every day checked");
  for (const d of days) {
    const i = el("i", d.tone);
    i.title = d.words;
    bars.append(i);
  }
  const under = el("div", "under");
  under.append(el("span", "", `${DAYS} days`), el("span", "", share(status, id)), el("span", "", "Today"));
  li.append(row, bars, under);
  return li;
}

function drawNotes(box, notes) {
  const into = box.querySelector(".list") ?? box;
  into.replaceChildren(...notes.map((n) => {
    const d = el("div", "note");
    d.append(el("strong", "", n.title));
    if (n.text.length) d.append(el("p", "", n.text.join("\n")));
    return d;
  }));
  box.hidden = !notes.length;
}

export function draw(status, notes, now) {
  const head = headline(status, now);
  if (at("headline").textContent !== head) at("headline").textContent = head;
  drawNotes(at("now"), notes.now);
  drawNotes(at("before"), notes.before);
  if (!status) {
    at("checked").textContent = "Reload the page, or write to support@spokeops.cloud.";
    return;
  }
  at("checked").textContent = isOld(status, now) ? "Something wrong? Write to support@spokeops.cloud." : `Last check at ${time(status.checkedAt)}`;
  at("parts").replaceChildren(...PARTS.map(([id, name]) => drawPart(status, id, name, now)));
  const outages = [...(status.outages ?? [])].reverse().map((o) => {
    const d = el("div", "out");
    const when = !o.until ? `Since ${moment(o.from, now)}` : `${date(o.from)}, ${time(o.from)} to ${date(o.from) === date(o.until) ? "" : `${date(o.until)}, `}${time(o.until)} · ${lasted(o.from, o.until)}`;
    d.append(el("b", "", list(o.parts.map(nameOf))), el("span", "", when));
    return d;
  });
  at("outages").querySelector(".list").replaceChildren(...(outages.length ? outages : [el("p", "quiet", noneSince(status, now))]));
  at("outages").hidden = false;
}

async function read(file, as) {
  try {
    // The minute in the address, so a copy the host keeps for ten minutes isn't the one shown.
    const res = await fetch(`${file}?t=${Math.floor(Date.now() / 60_000)}`, { cache: "no-store" });
    return res.ok ? await res[as]() : null;
  } catch {
    return null;
  }
}

if (typeof document !== "undefined") {
  let status = null, notes = "";
  const go = async () => {
    const [s, n] = await Promise.all([read("status.json", "json"), read("notes.txt", "text")]);
    status = s ?? status;
    notes = n ?? notes;
    draw(status, notesOf(notes), new Date().toISOString());
  };
  await go();
  setInterval(() => document.visibilityState === "visible" && go(), 60_000);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && go());
}
