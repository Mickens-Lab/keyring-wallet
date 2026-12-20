// What the recordings under fixtures/ hold, checked with no lab running.
//
// The recordings are what the mediator did (open, mailbox and deny-all configurations) and what each VTA version
// serves, with the rung's cases on each. Each test names the statement it is about and asserts that the recordings
// hold it. So a re-recording that says something else fails the test of that statement.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const recorded = (name) => JSON.parse(read(`./fixtures/${name}.json`));

const open = recorded("recorded-open").cases;
const mailbox = recorded("recorded-mailbox").cases;
const deny = recorded("recorded-deny").cases;
// The three builds measured before VTI-Fig: the floor rests on them.
const VERSIONS = ["0.79.0", "0.84.0", "0.87.0"];
const serves = Object.fromEntries(VERSIONS.map((version) => [version, recorded(`vta-${version}`).serves]));
const cases = Object.fromEntries(VERSIONS.map((version) => [version, recorded(`vta-cases-${version}`).cases]));
// VTI-Fig: what the Farm runs.
const FIG = "0.87.2";
const figServes = recorded(`vta-${FIG}`);

const delivered = { send: { status: 200 }, delivered: true };
const refused = (status, code) => ({ send: code ? { status, code } : { status }, delivered: false });
const noSession = refused(401);
const QUEUE_FULL = { accepted: 50, refusal: { status: 503, code: "e.p.limits.queue.peer", retryAfter: 30 } };

// ───────────────────────────────────────────────────────────── section 2.4, the mediator

test("2.4, live delivery: 200 and delivered when open or with an account on the mailbox; 401 with no session there", () => {
  assert.deepEqual(open["live/none"], delivered);
  assert.deepEqual(open["live/session"], delivered);
  assert.deepEqual(mailbox["live/none"], noSession);
  assert.deepEqual(mailbox["live/session"], delivered);
});

test("2.4, an offline recipient: queued and delivered on connect, on the same pattern", () => {
  assert.deepEqual(open["offline/none"], delivered);
  assert.deepEqual(open["offline/session"], delivered);
  assert.deepEqual(mailbox["offline/none"], noSession);
  assert.deepEqual(mailbox["offline/session"], delivered);
});

test("2.4, a recipient that never contacted the mediator: 403 e.p.delivery.refused, not delivered", () => {
  const expected = refused(403, "e.p.delivery.refused");
  assert.deepEqual(open["never-seen/none"], expected);
  assert.deepEqual(open["never-seen/session"], expected);
  assert.deepEqual(mailbox["never-seen/none"], noSession);
  assert.deepEqual(mailbox["never-seen/session"], expected);
});

test("2.4, an anoncrypt forward: 400 w.m.message.anonymous", () => {
  const expected = refused(400, "w.m.message.anonymous");
  assert.deepEqual(open["anonymous/none"], expected);
  assert.deepEqual(open["anonymous/session"], expected);
  assert.deepEqual(mailbox["anonymous/none"], noSession);
  assert.deepEqual(mailbox["anonymous/session"], expected);
});

test("2.4, a did:peer whose service is this mediator, by URL or by DID: delivered", () => {
  for (const how of ["peer-here-url", "peer-here-did"]) {
    assert.deepEqual(open[`${how}/none`], { attached: true, ...delivered }, how);
    assert.deepEqual(open[`${how}/session`], { attached: true, ...delivered }, how);
    assert.deepEqual(mailbox[`${how}/none`], { attached: true, ...noSession }, how);
    assert.deepEqual(mailbox[`${how}/session`], { attached: true, ...delivered }, how);
  }
});

test("2.4, a did:peer whose service names another host: accepted and not delivered when open; delivered here on the mailbox", () => {
  const acceptedNotDelivered = { attached: true, send: { status: 200 }, delivered: false };
  assert.deepEqual(open["peer-elsewhere/none"], acceptedNotDelivered);
  assert.deepEqual(open["peer-elsewhere/session"], acceptedNotDelivered);
  assert.deepEqual(mailbox["peer-elsewhere/none"], { attached: true, ...noSession });
  assert.deepEqual(mailbox["peer-elsewhere/session"], { attached: true, ...delivered });
});

test("2.4, the queue: 50 accepted, the 51st refused 503 e.p.limits.queue.peer with Retry-After 30", () => {
  assert.deepEqual(open["queue/none"], QUEUE_FULL);
  assert.deepEqual(open["queue/session"], QUEUE_FULL);
  assert.deepEqual(mailbox["queue/session"], QUEUE_FULL);
  assert.deepEqual(mailbox["queue/none"], { accepted: 0, refusal: { status: 401, retryAfter: "absent" } });
});

test("2.4, the self-grant: 200 both times when open; on the mailbox 403 send_forwarded, the grant, then delivered", () => {
  assert.deepEqual(open["self-grant"], { attached: true, before: delivered, grant: { sendForwarded: true }, after: delivered });
  assert.deepEqual(mailbox["self-grant"], {
    attached: true,
    before: refused(403, "e.p.authorization.send_forwarded"),
    grant: { sendForwarded: true },
    after: delivered,
  });
});

test("2.4, a deny-all default: authentication succeeds, the socket does not open, a send is 403 with a session and 401 without", () => {
  assert.deepEqual(deny["fresh-key"], { authenticates: true, socketOpens: false });
  assert.deepEqual(deny["rest-only/session"], { authenticated: true, send: { status: 403, code: "e.p.authorization.send" } });
  assert.deepEqual(deny["rest-only/none"], { authenticated: true, send: { status: 401 } });
  // The control for "the socket does not open": on the other two configurations it does.
  assert.equal(open["fresh-key"].socketOpens, true);
  assert.equal(mailbox["fresh-key"].socketOpens, true);
});

// ───────────────────────────────────────────────────────────── section 2.6, the VTA versions

const servedBy = (family) => VERSIONS.map((version) => serves[version][family]);
const notServed = (answer) => typeof answer === "string" && answer.startsWith("not served");

test("2.6, the floor's three builds, the access-list tasks: 0.2 on 0.79.0, 0.3 on the other two, and one version each", () => {
  for (const family of ["acl/grant", "acl/revoke", "acl/update"]) assert.deepEqual(servedBy(family), [["0.2"], ["0.3"], ["0.3"]], family);
  assert.deepEqual(servedBy("acl/list"), [["0.3"], ["0.4"], ["0.4"]]);
});

test("2.6, the floor's three builds, memory: put, list and delete up to 0.2 on 0.79.0 and 0.3 after; get up to 0.1 and 0.2", () => {
  for (const family of ["vta/memory/put", "vta/memory/list", "vta/memory/delete"]) {
    assert.deepEqual(servedBy(family), [["0.1", "0.2"], ["0.1", "0.2", "0.3"], ["0.1", "0.2", "0.3"]], family);
  }
  assert.deepEqual(servedBy("vta/memory/get"), [["0.1"], ["0.1", "0.2"], ["0.1", "0.2"]]);
  assert.deepEqual(servedBy("vta/contexts/delete"), [["1.1"], ["1.2"], ["1.2"]]);
});

test("2.6, the floor's three builds: the tasks served the same on all three", () => {
  const same = {
    "acl/swap-key": ["0.1"],
    "device/register": ["0.2"],
    "device/list": ["0.3"],
    "device/disable": ["0.1"],
    "vta/contexts/create": ["1.0"],
    "rooms/keys/present": ["0.2"],
    "rooms/keys/act": ["0.8", "0.9", "0.10", "0.11", "0.12"],
    "keys/sign-document": ["0.1"],
    "vta/webvh/dids/create": ["1.2"],
  };
  for (const [family, versions] of Object.entries(same)) assert.deepEqual(servedBy(family), [versions, versions, versions], family);
});

test("2.6, the floor's three builds: none serves any auth/oob task", () => {
  for (const version of VERSIONS) {
    const oob = Object.entries(serves[version]).filter(([family]) => family.startsWith("auth/oob/"));
    assert.equal(oob.length, 6, version);
    for (const [family, answer] of oob) assert.ok(notServed(answer), `${version} ${family}`);
  }
  // The control: a family that is served is not read as "not served".
  assert.equal(notServed(serves["0.87.0"]["acl/grant"]), false);
});

test("2.6, the floor's three builds, the cases: 14 of step 0.1; none can run on 0.79.0; 0.84.0 and 0.87.0 agree on every case", () => {
  const names = Object.keys(cases["0.87.0"]);
  for (const version of VERSIONS) assert.deepEqual(Object.keys(cases[version]), names, `${version} records the same cases, in the same order`);
  // Every case but the one for step 7.5 and the one for Brendan's Q7 belongs to step 0.1.
  const notStep01 = ["pairing-readback", "own-entry"];
  for (const name of notStep01) assert.ok(names.includes(name), `the recordings carry ${name}`);
  assert.equal(names.filter((name) => !notStep01.includes(name)).length, 14);
  for (const name of names) {
    assert.match(cases["0.79.0"][name].notRunnable?.join(" ") ?? "", /acl\/grant\/0\.3 is not served/, `0.79.0 ${name}`);
    assert.equal("notRunnable" in cases["0.84.0"][name], false, `0.84.0 ${name}`);
    assert.deepEqual(cases["0.84.0"][name], cases["0.87.0"][name], name);
  }
});

// VTI-Fig (vta 0.87.2), what the Farm runs from 2026-11-28 and the build section 2.6's one column describes: its
// cases are recorded beside the three builds above, and are held to 0.87.0's.
test("2.6, Fig: vta 0.87.2 records the same cases as 0.87.0, each with the same result", () => {
  const fig = recorded("vta-cases-0.87.2");
  assert.equal(fig.source.version, "0.87.2");
  assert.match(fig.source.commit, /^bf35b6787/);
  assert.deepEqual(Object.keys(fig.cases), Object.keys(cases["0.87.0"]));
  for (const [name, result] of Object.entries(fig.cases)) assert.deepEqual(result, cases["0.87.0"][name], name);
});

// ── section 2.6's one column: vta 0.87.2 (VTI-Fig), held to fixtures/vta-0.87.2.json

const figServed = (family) => figServes.serves[family];

test("2.6, Fig: the recording is of 0.87.2 at bf35b6787, and the header names that build", () => {
  assert.equal(figServes.source.version, FIG);
  assert.match(figServes.source.commit, /^bf35b6787/);
  // The three builds before it are other builds, not this one re-labelled.
  for (const version of VERSIONS) assert.notEqual(recorded(`vta-${version}`).binarySha256, figServes.binarySha256, version);
});

test("2.6, Fig, the access-list tasks: 0.3, and acl/list 0.4, one version each", () => {
  for (const family of ["acl/grant", "acl/revoke", "acl/update"]) assert.deepEqual(figServed(family), ["0.3"], family);
  assert.deepEqual(figServed("acl/list"), ["0.4"]);
});

test("2.6, Fig, memory: put, list and delete 0.1 to 0.3; get 0.1 and 0.2; contexts/delete 1.2", () => {
  for (const family of ["vta/memory/put", "vta/memory/list", "vta/memory/delete"]) {
    assert.deepEqual(figServed(family), ["0.1", "0.2", "0.3"], family);
  }
  assert.deepEqual(figServed("vta/memory/get"), ["0.1", "0.2"]);
  assert.deepEqual(figServed("vta/contexts/delete"), ["1.2"]);
});

test("2.6, Fig: the tasks the row names are served, at the versions it names", () => {
  const named = {
    "acl/swap-key": ["0.1"],
    "device/register": ["0.2"],
    "device/list": ["0.3"],
    "device/disable": ["0.1"],
    "vta/contexts/create": ["1.0"],
    "rooms/keys/present": ["0.2"],
    "rooms/keys/act": ["0.8", "0.9", "0.10", "0.11", "0.12"],
    "keys/sign-document": ["0.1"],
    "vta/webvh/dids/create": ["1.2"],
  };
  for (const [family, versions] of Object.entries(named)) assert.deepEqual(figServed(family), versions, family);
});

test("2.6, Fig, auth/oob: none of its tasks is served", () => {
  const oob = Object.entries(figServes.serves).filter(([family]) => family.startsWith("auth/oob/"));
  assert.equal(oob.length, 6);
  for (const [family, answer] of oob) assert.ok(notServed(answer), family);
  // The control: a family that is served is not read as "not served".
  assert.equal(notServed(figServed("acl/grant")), false);
});

test("2.6, Fig, the cases: 14 of step 0.1, each recorded and runnable", () => {
  const fig = recorded(`vta-cases-${FIG}`).cases;
  const notStep01 = ["pairing-readback", "own-entry"];
  assert.equal(Object.keys(fig).filter((name) => !notStep01.includes(name)).length, 14);
  for (const [name, result] of Object.entries(fig)) {
    assert.equal("notRunnable" in result, false, name);
    assert.equal("error" in result, false, name);
  }
});

test("2.6: the pin today, 0.84.0, serves what 0.87.2 serves, as the section's opening says", () => {
  assert.deepEqual(serves["0.84.0"], figServes.serves);
  assert.equal(recorded("vta-0.84.0").source.commit.slice(0, 9), "97fda9813");
});

test("no recorded case is a case that threw", () => {
  for (const version of VERSIONS) for (const [name, result] of Object.entries(cases[version])) assert.equal("error" in result, false, `${version} ${name}`);
  for (const [mode, set] of Object.entries({ open, mailbox, deny })) for (const [name, result] of Object.entries(set)) assert.equal("error" in result, false, `${mode} ${name}`);
});
