#!/usr/bin/env node
/**
 * Two iOS simulators, A and B, both freshly onboarded (the leg installs the build on each):
 *
 * Share link (bifold #453; iOS; Android unproven: #453 ran iOS only, and the Android link's fingerprints are not checked
 * against the release key):
 *   pair-share-link-made      A shows the code, taps "Share as a link" (MyQRShareLink) and copies from the system share
 *                             sheet: the link (read with simctl pbpaste) is a different invitation from the code
 *   pair-share-link-connects  A leaves the code screen; B opens the link through iOS (simctl openurl, as a tapped link);
 *                             the relationship exchange completes and each lists the other (the VRC gate check)
 *
 * Message-wake tap (bifold #452; tap path only: the mediator wake isn't exercised. The webhook lives only on the shared
 * mediator, which a gate build must not use; the real wake is proven on real phones by the post-build device check):
 *   pair-wake-lands-on-contacts  A is on the Wallet tab, then in the background; a wake-shaped notification (the push
 *                             gateway's KEYRING_WAKE alert with a keyring-msg- thread id, AppDelegate.mm) is delivered
 *                             to A with simctl push and tapped: Contacts shows (B is listed), says it is checking for
 *                             anything new, and nothing is opened over it ("message wake: list"). There is no
 *                             conversation with a person to open: the rows that drove B's chat (drafts, the emoji
 *                             picker, photos, disappearing messages, the wake opening a chat) left with the chat.
 *
 *   A_UDID=… A_NAME=… B_UDID=… B_NAME=… APPIUM_PORT=4776 node run-pair-ios.mjs
 */
import "./lib/cli-guard.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { acceptSystemAlertIfPresent, ensureAppium, existsTestId, screenshot, scrollToTestId, sleep, stopAppium, tapTestId } from "./lib/driver.js";
import { acceptRelationshipProposalOnEitherSide, assertVrcReceived, completeOnboarding, dismissTourIfPresent, openQrSheet, returnToContacts, unlockIfLocked } from "./lib/flows.js";
import { appLogged } from "./lib/appLog.js";
import { createRows } from "./lib/rows.js";
import { deviceLog, keepAlive, openDevice } from "./openvtc/hvDevices.js";

const APP = process.env.E2E_APP_ID || "asml.bkc.harvard.wallet";
const A = { udid: process.env.A_UDID, name: process.env.A_NAME, first: "Alice", last: "Anderson", wda: 8141, mjpeg: 9141 };
const B = { udid: process.env.B_UDID, name: process.env.B_NAME, first: "Bob", last: "Baker", wda: 8142, mjpeg: 9142 };
// The wake row needs A and B related: it reads B in A's Contacts.
const rows = createRows({
  label: "pair-ios",
  needs: {
    "pair-share-link-connects": ["pair-share-link-made"],
    "pair-wake-lands-on-contacts": ["pair-share-link-connects"],
  },
});
// Off when the build names no push gateway: no notification permission, so no banner to tap (pair-ios.sh).
const WAKE_NOT_RUN = process.env.PAIR_WAKE === "off" ? "NOT RUN (no push permission in gate builds): #452 rests on its unit and real-navigator tests and the device check" : undefined;
const simctl = (...args) => execFileSync("xcrun", ["simctl", ...args], { encoding: "utf8", timeout: 60000 });

/** The message-wake outcomes the app logged since `sinceMs` ("message wake: list|moved|newContact|…", TabStack.tsx). */
const wakeOutcomes = (udid, sinceMs) => [...deviceLog({ platform: "ios", udid }, sinceMs).matchAll(/message wake: (list|moved|newContact|continuity|confirm|consent|exchange|notShown|chat)\b/g)].map((m) => m[1]);

/** Deliver a wake-shaped notification to A and tap its banner from the home screen. */
async function pushAndTapWake(d, udid, tag) {
  const dir = mkdtempSync(path.join(tmpdir(), "wake-"));
  const file = path.join(dir, "wake.json");
  writeFileSync(file, JSON.stringify({ aps: { alert: { "loc-key": "KEYRING_WAKE" }, "thread-id": `keyring-msg-gate-${tag}` } }));
  await d.execute("mobile: pressButton", { name: "home" });
  await sleep(1500);
  simctl("push", udid, APP, file);
  // The banner belongs to SpringBoard; its label names the app.
  await d.execute("mobile: activateApp", { bundleId: "com.apple.springboard" });
  const banner = await d.$('-ios predicate string:label CONTAINS[c] "Keyring" AND visible == 1 AND (type == "XCUIElementTypeButton" OR type == "XCUIElementTypeOther" OR type == "XCUIElementTypeCell")');
  await banner.waitForExist({ timeout: 15000 }).catch(() => undefined);
  if (!(await banner.isExisting())) throw new Error("driver: the wake's banner did not show on the simulator");
  await banner.click();
  await sleep(2000);
}

let a, b;
try {
  for (const [k, v] of Object.entries({ A_UDID: A.udid, B_UDID: B.udid })) if (!v) throw new Error(`driver: ${k} is required`);
  await ensureAppium();
  a = await openDevice({ platform: "ios", udid: A.udid, deviceName: A.name, wdaPort: A.wda, mjpegPort: A.mjpeg });
  b = await openDevice({ platform: "ios", udid: B.udid, deviceName: B.name, wdaPort: B.wda, mjpegPort: B.mjpeg });
  rows.setDriver(a);
  const stop = keepAlive(a, b);
  try {
    await Promise.all([completeOnboarding(a, { firstName: A.first, lastName: A.last }), completeOnboarding(b, { firstName: B.first, lastName: B.last })]);

    // Share link.
    let link;
    await rows.row("pair-share-link-made", async () => {
      const since = Date.now();
      await unlockIfLocked(a);
      await dismissTourIfPresent(a);
      await openQrSheet(a);
      await tapTestId(a, "GenerateRelationshipQRCode", 15000);
      // A fresh install meets the camera disclosure first ("Allow camera use"): Continue, then the system alert, as
      // showRelationshipInvitation does (the 1021-0158 RC gate stopped here).
      if (await existsTestId(a, "Continue", 5000)) {
        await tapTestId(a, "Continue");
        await acceptSystemAlertIfPresent(a);
      }
      await existsTestId(a, "MyQRShareLink", 20000);
      await scrollToTestId(a, "MyQRShareLink", 4).catch(() => undefined);
      // The code's own invitation is readable only in a dev build (InvitationUrl, __DEV__); a release build says so.
      const codeEl = (await existsTestId(a, "InvitationUrl", 5000)) ? await a.$("~InvitationUrl") : undefined;
      const code = codeEl ? await codeEl.getAttribute("label") : undefined;
      // Emptied first (both the WDA and the simctl pasteboard): a Copy that copies nothing must not pass on an earlier
      // run's link left on this simulator (review on #598).
      await a.setClipboard("", "plaintext").catch(() => undefined);
      try { execFileSync("xcrun", ["simctl", "pbcopy", A.udid], { input: "" }); } catch { /* the WDA clear stands */ }
      await tapTestId(a, "MyQRShareLink", 15000);
      // The share sheet's Copy is a cell named "actionGroupCell" whose label is "Copy" (iOS 26), so not "~Copy" by name
      // (the RC rerun 1021-0328 stopped there with the sheet open).
      const copy = await a.$('-ios predicate string:type == "XCUIElementTypeCell" AND label == "Copy"');
      await copy.waitForExist({ timeout: 15000 });
      // A tap while the sheet is still sliding in can miss: the sheet stays up and nothing is copied (10-25 run 3 and
      // 4 on the MacBook, screenshot shows the sheet still open). Copy dismisses the sheet, so tap until it goes.
      for (let i = 0; i < 3 && (await copy.isExisting()); i++) {
        await sleep(800);
        await copy.click().catch(() => undefined);
        await sleep(1200);
      }
      if (await copy.isExisting()) return { ok: false, detail: "the share sheet stayed open after three taps on Copy: nothing was copied" };
      // The message is the words, then the link on its own line (QRScanner.tsx). Read through WebDriverAgent first, as
      // lib/pages/link.js does: simctl pbpaste came back empty for 10 s on the MacBook while WDA had the link (10-23).
      const clip = Buffer.from((await a.getClipboard("plaintext").catch(() => "")) || "", "base64").toString("utf8").trim();
      link = (clip || simctl("pbpaste", A.udid).trim()).split(/\s+/).pop() || "";
      const isLink = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(link);
      const note = await existsTestId(a, "MyQRShareLinkNote", 3000);
      const error = await existsTestId(a, "MyQRShareLinkError", 1000);
      const log = deviceLog({ platform: "ios", udid: A.udid }, since);
      // The app says which link it made since the short links (#550 era): "made (long)" or "made (short)" (269's run read
      // "[VRC] invitation link: made (long), share sheet opened" and this row, matching the older words, said false).
      const made = /invitation link: made(?: \((?:long|short)\))?, share sheet opened/.test(log);
      // The share sheet logs what it was handed under the app's process; that entry is not the app logging it
      // (lib/appLog.js). Anything else with the link, the app's own lines first, still fails the row.
      const leaked = isLink && appLogged(log, link);
      await screenshot(a, "pair-share-link").catch(() => undefined);
      const differs = code === undefined ? "the code is not readable in a release build" : `a different invitation from the code ${link !== code}`;
      return {
        ok: isLink && made && !leaked && !error && (code === undefined || link !== code),
        detail: `copied a link ${isLink} · ${differs} · "link: made" logged ${made} · the link itself in the app log ${leaked} · MyQRShareLinkNote ${note} · MyQRShareLinkError ${error} (iOS; Android unproven)`,
      };
    });
    await rows.row("pair-share-link-connects", async () => {
      // The code screen is a stacked "Scan QR code" with no tab bar and a header back (testID Back), not the BackButton
      // returnToContacts looks for (1021-0722: ten tries, never left it). Back out of the stack first.
      for (let i = 0; i < 3 && (await existsTestId(a, "Back", 2000)); i++) { await tapTestId(a, "Back", 5000); await sleep(800); }
      await returnToContacts(a);
      simctl("openurl", B.udid, link);
      await acceptRelationshipProposalOnEitherSide(a, b);
      await Promise.all([assertVrcReceived(a, `${B.first} ${B.last}`), assertVrcReceived(b, `${A.first} ${A.last}`)]);
      return { ok: true, detail: `B opened A's shared link with A off the code screen; each lists the other (${A.first} ${A.last} ↔ ${B.first} ${B.last}) (iOS; Android unproven)` };
    });

    // Message-wake tap. The verdict is the screen A lands on: the outcome line (logger.info, TabStack.tsx) reaches the
    // device log only when the build logs at info, so it is detail.
    await rows.row("pair-wake-lands-on-contacts", async () => {
      // From another tab, so that Contacts on screen afterwards is the tap's doing.
      await returnToContacts(a);
      await tapTestId(a, "Wallet", 10000);
      await sleep(1000);
      const since = Date.now();
      await pushAndTapWake(a, A.udid, "list");
      const checking = await existsTestId(a, "ContactsCheckingForNew", 8000);
      // The wake waits for what the pickup brings before it settles on the list (messageWake.ts).
      await sleep(20000);
      // B's row is drawn only by the Contacts list (a relationship is not listed in Wallet), and a screen pushed over
      // the tabs (the exchange with a contact, a contact's page) has the stack's BackButton.
      const list = await a.$(`-ios predicate string:label CONTAINS "${B.first} ${B.last}" AND visible == 1`).isExisting();
      const stacked = (await existsTestId(a, "BackButton", 1000)) || (await existsTestId(a, "Exchange", 1000));
      await screenshot(a, "pair-wake-contacts").catch(() => undefined);
      return { ok: list && !stacked, detail: `tapped a wake from the Wallet tab: "Checking for anything new" seen ${checking} · Contacts with B listed ${list} · a screen opened over it ${stacked} · logged ${wakeOutcomes(A.udid, since).join(",") || "no outcome"} (tap path only; the mediator wake isn't exercised)` };
    }, { skip: WAKE_NOT_RUN });
  } finally {
    stop();
  }
} catch (e) {
  rows.fatal(e);
  for (const d of [a, b].filter(Boolean)) await screenshot(d, "pair-failure").catch(() => undefined);
} finally {
  rows.summary();
  process.exitCode = rows.exitCode();
  for (const d of [a, b].filter(Boolean)) await d.deleteSession().catch(() => undefined);
  stopAppium();
}
process.exit(process.exitCode ?? 0);
