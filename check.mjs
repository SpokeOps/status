// The outside check of SpokeOps, run by GitHub every 5 minutes (.github/workflows/check.yml). No packages, no secret.
// It asks the website, the API and sign-in; asks a part that didn't answer again after 2 minutes; and for one that failed
// both times it opens an issue (GitHub mails whoever watches this repository) and closes it when everything answers again. What
// it saw goes into status.json: the last state, a count a day for 90 days, and the outages. That file lives alone on the
// branch `data`, one commit a day, and is copied into the page.
import { copyFile, mkdir, readdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export const DAYS = 90;
const WAIT_MS = 15_000;
const AGAIN_MS = 120_000;
const DATA_BRANCH = "data";
const DATA_FILE = "status.json";
const TITLE = "Outage: ";

const page = (url, words) => ({
  url,
  good: async (res) => res.status === 200 && (await res.text()).includes(words),
});

export const PARTS = [
  { id: "website", name: "Website", asks: [page("https://www.spokeops.cloud/", "SpokeOps")] },
  { id: "api", name: "API", asks: [{ url: "https://api.spokeops.cloud/healthz", good: async (res) => res.status === 200 }] },
  {
    // The sign-in page, then the accounts themselves: a confirm link nobody has is looked up in the database and refused by
    // name. No account, no mail and no session is touched. 429 is the same service saying it was asked often.
    id: "signin",
    name: "Sign-in",
    asks: [
      page("https://www.spokeops.cloud/auth", "SpokeOps"),
      {
        url: "https://api.spokeops.cloud/api/auth/local/verify-email/preview",
        init: { method: "POST", headers: { "Content-Type": "application/json", "X-Daas-Csrf": "1" }, body: '{"token":"status-check"}' },
        good: async (res) => res.status === 429 || (res.status === 400 && (await res.text()).includes("VERIFY_INVALID")),
      },
    ],
  },
];
const nameOf = (id) => PARTS.find((p) => p.id === id)?.name ?? id;
const inOrder = (ids) => PARTS.map((p) => p.id).filter((id) => ids.includes(id));

// ── Asking ───────────────────────────────────────────────────────────────────

/** Null when the part answers as it should, else {why, answered}: what came back, and whether anything did. */
export async function askPart(part, get = fetch) {
  for (const ask of part.asks) {
    try {
      const res = await get(ask.url, {
        ...ask.init,
        headers: { "User-Agent": "SpokeOps-status", "Cache-Control": "no-cache", ...ask.init?.headers },
        redirect: "manual",
        signal: AbortSignal.timeout(WAIT_MS),
      });
      const status = res.status;
      if (!(await ask.good(res))) return { why: `${ask.url} answered HTTP ${status}`, answered: true };
    } catch (e) {
      const why = e?.name === "TimeoutError" ? `no answer in ${WAIT_MS / 1000} seconds` : e?.cause?.code ?? e?.cause?.message ?? e?.message ?? String(e);
      return { why: `${ask.url}: ${why}`, answered: false };
    }
  }
  return null;
}

async function askAll(parts, get) {
  const found = await Promise.all(parts.map(async (part) => [part.id, await askPart(part, get)]));
  return Object.fromEntries(found.filter(([, bad]) => bad));
}

/** What failed two checks in a row, by part. Null when this machine itself has no way out: then nothing was learned. */
export async function look({ get = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const first = await askAll(PARTS, get);
  if (!Object.keys(first).length) return {};
  await sleep(AGAIN_MS);
  const second = await askAll(PARTS.filter((p) => first[p.id]), get);
  const nothingAnswered = PARTS.every((p) => second[p.id] && !second[p.id].answered);
  if (nothingAnswered) {
    try {
      await get("https://www.githubstatus.com/", { signal: AbortSignal.timeout(WAIT_MS) });
    } catch {
      return null;
    }
  }
  return second;
}

// ── What is kept ─────────────────────────────────────────────────────────────

const dayOf = (iso) => iso.slice(0, 10);
const daysBefore = (iso, n) => new Date(Date.parse(iso) - n * 86_400_000).toISOString();

/** The next status.json. `from` is when the check began (an outage starts there), `at` when it ended. */
export function nextState(before, down, from, at) {
  const ids = inOrder(Object.keys(down));
  const parts = Object.fromEntries(PARTS.map((p) => [p.id, { up: !down[p.id] }]));

  const oldest = dayOf(daysBefore(at, DAYS - 1));
  const days = (before?.days ?? []).filter((d) => d.day >= oldest).map((d) => structuredClone(d));
  if (days.at(-1)?.day !== dayOf(at)) days.push({ day: dayOf(at) });
  for (const p of PARTS) {
    const [good, bad] = days.at(-1)[p.id] ?? [0, 0];
    days.at(-1)[p.id] = down[p.id] ? [good, bad + 1] : [good + 1, bad];
  }

  const outages = (before?.outages ?? []).filter((o) => !o.until || o.until >= daysBefore(at, DAYS)).map((o) => ({ ...o }));
  const open = outages.find((o) => !o.until);
  if (ids.length && open) open.parts = inOrder([...open.parts, ...ids]);
  else if (ids.length) outages.push({ from, until: null, parts: ids });
  else if (open) open.until = from;

  return { checkedAt: at, since: before?.since ?? at, parts, days, outages };
}

// ── GitHub ───────────────────────────────────────────────────────────────────

/** GitHub's REST API for this repository. A 404 is null; any other refusal is an error. */
export function github({ api = "https://api.github.com", repo, token, get = fetch }) {
  return async (method, path, body) => {
    const res = await get(`${api}/repos/${repo}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "SpokeOps-status" },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 404) return null;
    const text = await res.text();
    if (!res.ok) throw Object.assign(new Error(`GitHub ${method} ${path}: ${res.status} ${text.slice(0, 300)}`), { status: res.status });
    return text ? JSON.parse(text) : {};
  };
}

const clock = (iso) =>
  new Date(iso).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });

/** One open issue while something is down: opened, retitled when the parts change, closed when all is well. */
export async function tell(gh, down, from, at, { people = [], repo = "" } = {}) {
  const ids = inOrder(Object.keys(down));
  const open = ((await gh("GET", "/issues?state=open&per_page=100")) ?? []).find(
    (i) => i.user?.login === "github-actions[bot]" && !i.pull_request && i.title.startsWith(TITLE),
  );
  if (!ids.length) {
    if (!open) return;
    await gh("POST", `/issues/${open.number}/comments`, { body: `Everything answers again. ${clock(at)}.` });
    await gh("PATCH", `/issues/${open.number}`, { state: "closed", state_reason: "completed" });
    return;
  }
  const title = `${TITLE}${ids.map(nameOf).join(", ")}`;
  const seen = ids.map((id) => `- ${nameOf(id)}: ${down[id].why}`).join("\n");
  if (open) {
    if (open.title === title) return;
    await gh("PATCH", `/issues/${open.number}`, { title });
    await gh("POST", `/issues/${open.number}/comments`, { body: `${clock(at)}:\n${seen}` });
    return;
  }
  const issue = {
    title,
    body: `Two checks in a row failed. First at ${clock(from)}.\n\n${seen}\n\nTell customers more: https://github.com/${repo}/edit/main/site/notes.txt\nThis issue closes itself when everything answers.`,
  };
  try {
    await gh("POST", "/issues", { ...issue, assignees: people });
  } catch (e) {
    // A login GitHub can't assign must not keep the issue from being opened.
    if (e.status !== 422 || !people.length) throw e;
    await gh("POST", "/issues", { ...issue, body: `${issue.body}\n\n${people.map((p) => `@${p}`).join(" ")}` });
  }
}

export async function readState(gh) {
  const file = await gh("GET", `/contents/${DATA_FILE}?ref=${DATA_BRANCH}`);
  return file ? JSON.parse(Buffer.from(file.content, "base64").toString("utf8")) : null;
}

/** The file as the branch's whole content: a new commit each day, replaced by the later checks of that day. */
export async function keepState(gh, state) {
  const ref = await gh("GET", `/git/ref/heads/${DATA_BRANCH}`);
  const last = ref && (await gh("GET", `/git/commits/${ref.object.sha}`));
  const sameDay = last && dayOf(new Date(last.committer.date).toISOString()) === dayOf(state.checkedAt);
  const tree = await gh("POST", "/git/trees", { tree: [{ path: DATA_FILE, mode: "100644", type: "blob", content: JSON.stringify(state) + "\n" }] });
  const commit = await gh("POST", "/git/commits", {
    message: `Checks of ${dayOf(state.checkedAt)}`,
    tree: tree.sha,
    parents: !last ? [] : sameDay ? last.parents.map((p) => p.sha) : [ref.object.sha],
  });
  if (ref) await gh("PATCH", `/git/refs/heads/${DATA_BRANCH}`, { sha: commit.sha, force: true });
  else await gh("POST", "/git/refs", { ref: `refs/heads/${DATA_BRANCH}`, sha: commit.sha });
  return !sameDay;
}

// ── One run ──────────────────────────────────────────────────────────────────

export async function run({ gh, repo, people, out, get, sleep, now = () => new Date().toISOString(), log = console.log }) {
  const from = now();
  const down = await look({ get, sleep });
  const at = now();
  log(down === null ? "This machine has no way out: nothing was learned." : Object.keys(down).length ? down : "Everything answers.");

  // First the issue, so a trouble with the page or the file below never keeps the alarm back.
  const troubles = [];
  if (down) await tell(gh, down, from, at, { people, repo }).catch((e) => troubles.push(e));

  let state = await readState(gh);
  if (down) {
    state = nextState(state, down, from, at);
    const newDay = await keepState(gh, state);
    // GitHub switches a public repository's schedule off after 60 quiet days: once a day it is switched on again.
    if (newDay) await gh("PUT", "/actions/workflows/check.yml/enable").catch((e) => log(`Couldn't renew the schedule: ${e.message}`));
  }
  if (state) await writeFile(`${out}/${DATA_FILE}`, JSON.stringify(state));
  return troubles;
}

async function main() {
  const { GITHUB_REPOSITORY: repo, GITHUB_TOKEN: token, GITHUB_API_URL: api, TELL = "" } = process.env;
  const people = TELL.split(/[\s,]+/).map((p) => p.replace(/^@/, "")).filter(Boolean);
  const out = "_site";
  await mkdir(`${out}/fonts`, { recursive: true });
  for (const f of await readdir("site", { recursive: true, withFileTypes: true })) {
    if (f.isFile()) await copyFile(`${f.parentPath}/${f.name}`, `${out}${f.parentPath.slice("site".length)}/${f.name}`);
  }
  const troubles = await run({ gh: github({ api, repo, token }), repo, people, out });
  for (const e of troubles) console.log(`::error::${e.message}`);
  // The page still goes out; the run is marked failed at its end, and GitHub mails that too.
  if (troubles.length) await writeFile("trouble", troubles.map((e) => e.message).join("\n"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
