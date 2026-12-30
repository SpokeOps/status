import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PARTS, github, nextState, readState, run } from "../check.mjs";

// SpokeOps as the check sees it: each address answers what `sick` says, else what it answers when well.
const WELL = {
  "https://www.spokeops.cloud/": [200, "<title>SpokeOps</title>"],
  "https://www.spokeops.cloud/auth": [200, "<title>SpokeOps</title>"],
  "https://api.spokeops.cloud/healthz": [200, "{}"],
  "https://api.spokeops.cloud/api/auth/local/verify-email/preview": [400, '{"detail":{"code":"VERIFY_INVALID"}}'],
  "https://www.githubstatus.com/": [200, ""],
};
const answers = (sick = {}) => async (url) => {
  const a = sick[url] ?? WELL[url];
  if (a === "silent") throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
  return new Response(a[1] ?? "", { status: a[0] });
};

/** GitHub's few addresses the check uses, with what they keep. */
function fakeGitHub({ refuseAssignees = false } = {}) {
  const kept = { issues: [], comments: [], commits: {}, trees: {}, head: null, enabled: 0 };
  let n = 0;
  const get = async (url, { method, body }) => {
    const path = url.replace("https://gh.test/repos/SpokeOps/status", "");
    const b = body && JSON.parse(body);
    const say = (status, x) => new Response(x === undefined ? null : JSON.stringify(x), { status });
    if (path.startsWith("/issues?")) return say(200, kept.issues.filter((i) => i.state === "open"));
    if (method === "POST" && path === "/issues") {
      if (refuseAssignees && b.assignees?.length) return say(422, { message: "Validation Failed" });
      const issue = { number: kept.issues.length + 1, state: "open", user: { login: "github-actions[bot]" }, ...b };
      kept.issues.push(issue);
      return say(201, issue);
    }
    let m = /^\/issues\/(\d+)(\/comments)?$/.exec(path);
    if (m?.[2]) return kept.comments.push(b.body), say(201, {});
    if (m) return Object.assign(kept.issues[m[1] - 1], b), say(200, {});
    if (path.startsWith("/contents/status.json")) {
      if (!kept.head) return say(404, {});
      return say(200, { content: Buffer.from(kept.trees[kept.commits[kept.head].tree]).toString("base64") });
    }
    if (path === "/git/ref/heads/data") return kept.head ? say(200, { object: { sha: kept.head } }) : say(404, {});
    if (method === "POST" && path === "/git/trees") return (kept.trees[`t${++n}`] = b.tree[0].content), say(201, { sha: `t${n}` });
    if (method === "POST" && path === "/git/commits") return (kept.commits[`c${++n}`] = { ...b, committer: { date: kept.now } }), say(201, { sha: `c${n}` });
    m = /^\/git\/commits\/(\w+)$/.exec(path);
    if (m) return say(200, { ...kept.commits[m[1]], parents: kept.commits[m[1]].parents.map((sha) => ({ sha })) });
    if (path === "/git/refs" || path === "/git/refs/heads/data") return (kept.head = b.sha), say(200, {});
    if (method === "PUT" && path === "/actions/workflows/check.yml/enable") return kept.enabled++, say(204);
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { kept, get, gh: github({ api: "https://gh.test", repo: "SpokeOps/status", token: "t", get }) };
}

async function check(world, at, get, { sleep = async () => {} } = {}) {
  world.kept.now = at;
  const out = await mkdtemp(join(tmpdir(), "status-"));
  const troubles = await run({ gh: world.gh, repo: "SpokeOps/status", people: ["owner"], out, get, sleep, now: () => at, log: () => {} });
  const file = await readFile(join(out, "status.json"), "utf8").catch(() => null);
  return { troubles, state: file && JSON.parse(file) };
}

test("a well SpokeOps is up in every part and opens no issue", async () => {
  const w = fakeGitHub();
  const { state } = await check(w, "2026-12-30T16:03:00.000Z", answers());
  assert.deepEqual(state.parts, { website: { up: true }, api: { up: true }, signin: { up: true } });
  assert.deepEqual(state.days, [{ day: "2026-12-30", website: [1, 0], api: [1, 0], signin: [1, 0] }]);
  assert.equal(w.kept.issues.length, 0);
});

test("one failed check that passes the second time is no outage", async () => {
  const w = fakeGitHub();
  let sick = { "https://api.spokeops.cloud/healthz": [503] };
  const { state } = await check(w, "2026-12-30T16:03:00.000Z", (u, i) => answers(sick)(u, i), { sleep: async () => { sick = {}; } });
  assert.equal(state.parts.api.up, true);
  assert.equal(w.kept.issues.length, 0);
});

test("two failed checks open one assigned issue, and it closes when they pass", async () => {
  const w = fakeGitHub();
  const down = answers({ "https://api.spokeops.cloud/healthz": [503], "https://api.spokeops.cloud/api/auth/local/verify-email/preview": "silent" });
  const first = await check(w, "2026-12-30T16:03:00.000Z", down);
  assert.deepEqual([first.state.parts.website.up, first.state.parts.api.up, first.state.parts.signin.up], [true, false, false]);
  assert.equal(w.kept.issues[0].title, "Outage: API, Sign-in");
  assert.deepEqual(w.kept.issues[0].assignees, ["owner"]);
  assert.match(w.kept.issues[0].body, /healthz answered HTTP 503/);
  assert.match(w.kept.issues[0].body, /ECONNREFUSED/);

  await check(w, "2026-12-30T16:08:00.000Z", down);
  assert.equal(w.kept.issues.length, 1);
  assert.equal(w.kept.comments.length, 0);

  const back = await check(w, "2026-12-30T16:38:00.000Z", answers());
  assert.equal(w.kept.issues[0].state, "closed");
  assert.deepEqual(back.state.outages, [{ from: "2026-12-30T16:03:00.000Z", until: "2026-12-30T16:38:00.000Z", parts: ["api", "signin"] }]);
  assert.deepEqual(back.state.days[0].api, [1, 2]);
});

test("another part that goes down retitles the open issue and stays in the same outage", async () => {
  const w = fakeGitHub();
  await check(w, "2026-12-30T16:03:00.000Z", answers({ "https://api.spokeops.cloud/healthz": [503] }));
  const { state } = await check(w, "2026-12-30T16:08:00.000Z", answers({ "https://www.spokeops.cloud/": [500], "https://api.spokeops.cloud/healthz": [503] }));
  assert.equal(w.kept.issues.length, 1);
  assert.equal(w.kept.issues[0].title, "Outage: Website, API");
  assert.equal(w.kept.comments.length, 1);
  assert.deepEqual(state.outages.map((o) => o.parts), [["website", "api"]]);
});

test("somebody else's issue with that title is left alone", async () => {
  const w = fakeGitHub();
  w.kept.issues.push({ number: 1, state: "open", title: "Outage: mine", user: { login: "stranger" } });
  await check(w, "2026-12-30T16:03:00.000Z", answers());
  assert.equal(w.kept.issues[0].state, "open");
});

test("a login GitHub can't assign still gets the issue opened, with the name in it", async () => {
  const w = fakeGitHub({ refuseAssignees: true });
  const { troubles } = await check(w, "2026-12-30T16:03:00.000Z", answers({ "https://www.spokeops.cloud/": [500] }));
  assert.deepEqual(troubles, []);
  assert.match(w.kept.issues[0].body, /@owner/);
});

test("a machine with no way out learns nothing: no issue, no count", async () => {
  const w = fakeGitHub();
  const none = answers(Object.fromEntries(Object.keys(WELL).map((u) => [u, "silent"])));
  const { state } = await check(w, "2026-12-30T16:03:00.000Z", none);
  assert.equal(state, null);
  assert.equal(w.kept.issues.length, 0);
  assert.equal(w.kept.head, null);
});

test("everything silent while the rest of the world answers is an outage", async () => {
  const w = fakeGitHub();
  const sick = Object.fromEntries(Object.keys(WELL).filter((u) => u.includes("spokeops")).map((u) => [u, "silent"]));
  const { state } = await check(w, "2026-12-30T16:03:00.000Z", answers(sick));
  assert.ok(PARTS.every((p) => !state.parts[p.id].up));
  assert.equal(w.kept.issues.length, 1);
});

test("the sign-in check reads the accounts: a 500 there is down, 'asked often' is up", async () => {
  const at = "https://api.spokeops.cloud/api/auth/local/verify-email/preview";
  assert.equal((await check(fakeGitHub(), "2026-12-30T16:03:00.000Z", answers({ [at]: [500, "{}"] }))).state.parts.signin.up, false);
  assert.equal((await check(fakeGitHub(), "2026-12-30T16:03:00.000Z", answers({ [at]: [429, "{}"] }))).state.parts.signin.up, true);
});

test("a trouble with the issue is handed back, and the page is still written", async () => {
  const w = fakeGitHub();
  const gh = (m, p, b) => (p.startsWith("/issues") ? Promise.reject(new Error("issues are off")) : w.gh(m, p, b));
  const { troubles, state } = await check({ ...w, gh }, "2026-12-30T16:03:00.000Z", answers({ "https://www.spokeops.cloud/": [500] }));
  assert.equal(troubles[0].message, "issues are off");
  assert.equal(state.parts.website.up, false);
});

test("the branch keeps one commit a day, and the schedule is renewed with each", async () => {
  const w = fakeGitHub();
  await check(w, "2026-12-30T16:03:00.000Z", answers());
  const first = w.kept.head;
  await check(w, "2026-12-30T16:08:00.000Z", answers());
  assert.notEqual(w.kept.head, first);
  assert.deepEqual(w.kept.commits[w.kept.head].parents, []);
  const lastOfDay = w.kept.head;
  await check(w, "2026-12-31T00:03:00.000Z", answers());
  assert.deepEqual(w.kept.commits[w.kept.head].parents, [lastOfDay]);
  assert.equal(w.kept.enabled, 2);
  assert.deepEqual((await readState(w.gh)).days.map((d) => d.api), [[2, 0], [1, 0]]);
});

test("90 days are kept, and an open outage outlives them", () => {
  const days = Array.from({ length: 95 }, (_, i) => ({ day: new Date(Date.UTC(2026, 8, 26 + i)).toISOString().slice(0, 10), api: [288, 0] }));
  const outages = [
    { from: "2026-01-01T00:00:00Z", until: "2026-01-01T01:00:00Z", parts: ["api"] },
    { from: "2026-12-29T00:00:00Z", until: "2026-12-29T01:00:00Z", parts: ["api"] },
  ];
  const s = nextState({ since: "2026-01-01T00:00:00Z", days, outages }, {}, "2026-12-30T16:03:00.000Z", "2026-12-30T16:03:00.000Z");
  assert.equal(s.days.length, 90);
  assert.equal(s.days.at(-1).day, "2026-12-30");
  assert.equal(s.outages.length, 1);
  assert.equal(s.since, "2026-01-01T00:00:00Z");
});
