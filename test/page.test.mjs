import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import * as check from "../check.mjs";
import { PARTS, barsOf, headline, lasted, noneSince, notesOf, share } from "../site/status.js";

const NOW = "2026-12-30T16:05:00.000Z";
const state = (down = [], checkedAt = NOW) => ({
  checkedAt, since: "2026-12-01T00:00:00Z", outages: [],
  parts: Object.fromEntries(PARTS.map(([id]) => [id, { up: !down.includes(id) }])),
  days: [{ day: "2026-12-29", website: [288, 0], api: [280, 3], signin: [200, 88] }, { day: "2026-12-30", website: [1, 0], api: [1, 0], signin: [1, 0] }],
});

test("the page and the check name the same parts", () => {
  assert.deepEqual(PARTS, check.PARTS.map((p) => [p.id, p.name]));
});

test("the headline says what answers", () => {
  assert.equal(headline(state(), NOW), "SpokeOps is up");
  assert.equal(headline(state(["signin"]), NOW), "Sign-in isn't answering");
  assert.equal(headline(state(["website", "api"]), NOW), "Website and API aren't answering");
  assert.equal(headline(state(["website", "api", "signin"]), NOW), "SpokeOps isn't answering");
  assert.equal(headline(null, NOW), "Couldn't load the checks");
});

test("an old check is never shown as up", () => {
  assert.match(headline(state([], "2026-12-30T15:15:00.000Z"), NOW), /^No check since /);
});

test("90 bars: grey without a check, orange for a few failures, red from an hour on", () => {
  const tones = (id) => barsOf(state(), id, NOW).slice(-3).map((d) => d.tone);
  assert.equal(barsOf(state(), "api", NOW).length, 90);
  assert.deepEqual(tones("website"), ["", "up", "up"]);
  assert.deepEqual(tones("api"), ["", "some", "up"]);
  assert.deepEqual(tones("signin"), ["", "down", "up"]);
  assert.equal(barsOf(state(), "api", NOW).at(-2).words, "Dec 29: 3 of 283 checks failed");
});

test("100% only when no check failed", () => {
  assert.equal(share(state(), "website"), "100%");
  assert.equal(share({ days: [{ api: [99_999, 1] }] }, "api"), "99.99%");
});

test("no outages is said for as long as they are kept", () => {
  assert.equal(noneSince(state(), NOW).startsWith("None since "), true);
  assert.equal(noneSince({ since: "2026-01-01T00:00:00Z" }, NOW), "None in 90 days.");
});

test("how long an outage lasted", () => {
  assert.equal(lasted("2026-12-30T16:03:00Z", "2026-12-30T16:38:00Z"), "35 min");
  assert.equal(lasted("2026-12-30T16:00:00Z", "2026-12-30T18:05:00Z"), "2 h 5 min");
});

test("notes are read from under NOW and BEFORE", () => {
  assert.deepEqual(notesOf("NOW\n\nSign-in is slow\nWe're on it.\n\nBEFORE\n\nOne\n\nTwo\na\nb\n"), {
    now: [{ title: "Sign-in is slow", text: ["We're on it."] }],
    before: [{ title: "One", text: [] }, { title: "Two", text: ["a", "b"] }],
  });
  assert.deepEqual(notesOf(readFileSync(new URL("../site/notes.txt", import.meta.url), "utf8")).now, []);
});

test("the page asks no other host", () => {
  const html = readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../site/status.css", import.meta.url), "utf8");
  for (const [, src] of html.matchAll(/<(?:script|img|link rel="(?:icon|preload|stylesheet|apple-touch-icon)")[^>]*?(?:src|href)="([^"]+)"/g)) assert.doesNotMatch(src, /^(https?:)?\/\//);
  assert.doesNotMatch(css, /https?:/);
});
