// Records the demo video in one take: drives the running app in Chrome with real mouse and
// keyboard input, captures every repaint through the CDP screencast, and assembles an MP4.
// The caption strip, the take clock and the cursor are drawn by this script; everything else
// on screen is the live app talking to the OUI-1 server.
//
// Usage (from web/, with `npm run dev` up and the GPU tunnel on :8000):
//   npx tsx ../tools/record_demo.mts [out.mp4] [--replay-ok]
// --replay-ok allows a dry run when OUI-1 is offline (the app then plays back recordings).
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const require = createRequire(new URL("../web/package.json", import.meta.url));
const { chromium } = require("playwright-core") as typeof import("playwright-core");

const args = process.argv.slice(2);
const out = resolve(args.find((a) => a.endsWith(".mp4")) ?? "../media/repaint-demo.mp4");
const replayOk = args.includes("--replay-ok");
const URL_APP = process.env.APP_URL ?? "http://localhost:5173/";
const CHROME = process.env.CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const frameDir = resolve(out, "..", "frames");
rmSync(frameDir, { recursive: true, force: true });
mkdirSync(frameDir, { recursive: true });

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--hide-scrollbars", "--force-color-profile=srgb"] });
const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1.2 });
const page = await context.newPage();
await page.goto(URL_APP);
await page.waitForSelector(".frame td");
const pill = page.locator(".pill");
// The pill reads "offline" until the first health check returns, so give the GPU a moment.
const live = await page
  .waitForFunction(() => /OUI-1 ·/.test(document.querySelector(".pill")?.textContent ?? ""), null, { timeout: 12000 })
  .then(() => true, () => false);
void pill;
if (!live && !replayOk) throw new Error("OUI-1 is offline; start the GPU tunnel or pass --replay-ok for a dry run");
console.log(live ? "live take" : "dry run on replays");

// Overlays: a caption strip above the app with the take clock, and a cursor that follows the
// real mouse events (so the app's own hover outlines react to the same moves).
await page.addStyleTag({
  content: `
  body { padding-top: 64px; box-sizing: border-box; }
  .compare-panel { display: none !important; } /* the chat comparison lives in the README, not the video */
  #root { height: calc(100vh - 64px) !important; }
  #rec-strip { position: fixed; top: 0; left: 0; right: 0; height: 64px; z-index: 2147483646; display: flex; align-items: center; justify-content: space-between; padding: 0 22px; background: #0c0d10; border-bottom: 1px solid #262a33; font: 600 22px/1.2 system-ui, sans-serif; color: #e8e9ec; }
  #rec-caption { transition: opacity .25s; }
  #rec-clock { font: 500 15px ui-monospace, monospace; color: #8a8f9c; white-space: nowrap; }
  #rec-clock b { color: #ff6a3d; font-weight: 600; }
  #rec-cursor { position: fixed; left: 0; top: 0; width: 26px; height: 26px; z-index: 2147483647; pointer-events: none; transform: translate(-3px, -2px); filter: drop-shadow(0 1px 2px #0009); }
  #rec-ring { position: fixed; z-index: 2147483646; pointer-events: none; width: 34px; height: 34px; margin: -17px 0 0 -17px; border-radius: 50%; border: 2px solid #ff6a3d; opacity: 0; }
  #rec-ring.go { animation: rec-ring .45s ease-out; }
  @keyframes rec-ring { from { opacity: 1; transform: scale(.4); } to { opacity: 0; transform: scale(1.6); } }
  #rec-end { position: fixed; inset: 0; z-index: 2147483647; display: none; flex-direction: column; align-items: center; justify-content: center; gap: 18px; background: #0c0d10f2; color: #e8e9ec; font: 600 44px system-ui, sans-serif; }
  #rec-end small { font: 400 24px system-ui, sans-serif; color: #8a8f9c; }
  #rec-end code { font: 500 26px ui-monospace, monospace; color: #ff6a3d; }
  `,
});
await page.evaluate((live) => {
  const strip = document.createElement("div");
  strip.id = "rec-strip";
  strip.innerHTML = `<span id="rec-caption"></span><span id="rec-clock">${live ? "one take, live on OUI-1" : "dry run on recordings"} <b>00:00.0</b></span>`;
  document.body.appendChild(strip);
  const cursor = document.createElement("div");
  cursor.id = "rec-cursor";
  cursor.innerHTML = `<svg viewBox="0 0 24 24" width="26" height="26"><path d="M3 2l7.5 19 2.6-7.4L20.5 11z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
  document.body.appendChild(cursor);
  const ring = document.createElement("div");
  ring.id = "rec-ring";
  document.body.appendChild(ring);
  const end = document.createElement("div");
  end.id = "rec-end";
  document.body.appendChild(end);
  document.addEventListener("mousemove", (e) => (cursor.style.left = e.clientX + "px", cursor.style.top = e.clientY + "px"), true);
  document.addEventListener("mousedown", (e) => {
    ring.style.left = e.clientX + "px";
    ring.style.top = e.clientY + "px";
    ring.classList.remove("go");
    void ring.offsetWidth;
    ring.classList.add("go");
  }, true);
  const t0 = performance.now();
  const clock = strip.querySelector("b")!;
  setInterval(() => {
    const s = (performance.now() - t0) / 1000;
    clock.textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${(s % 60).toFixed(1).padStart(4, "0")}`;
  }, 50);
}, live);

const caption = (text: string) => page.evaluate((t) => (document.getElementById("rec-caption")!.textContent = t), text);
const wait = (ms: number) => page.waitForTimeout(ms);
let mouse = { x: 800, y: 500 };
await page.mouse.move(mouse.x, mouse.y);

async function moveTo(x: number, y: number) {
  const d = Math.hypot(x - mouse.x, y - mouse.y);
  await page.mouse.move(x, y, { steps: Math.max(12, Math.round(d / 14)) });
  mouse = { x, y };
}
async function clickAt(x: number, y: number) {
  await moveTo(x, y);
  await wait(180);
  await page.mouse.down();
  await wait(70);
  await page.mouse.up();
}
async function center(selector: string, nth = 0) {
  const el = page.locator(selector).nth(nth);
  await el.evaluate((e) => e.scrollIntoView({ block: "center", behavior: "smooth" }));
  await wait(450);
  const b = (await el.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
/**
 * A point that selects component `id`, found with the app's own dev hook (the same
 * readSourceTarget + regionFor path a click takes). Scrolls the stage until one is visible.
 */
async function sourcePoint(id: string) {
  for (let pass = 0; pass < 6; pass++) {
    const p = await page.evaluate((id) => {
      const f = document.querySelector(".frame")!.getBoundingClientRect();
      const top = Math.max(f.top, 70), bottom = Math.min(f.bottom, innerHeight - 140); // keep clear of the tap bar
      const pts: { x: number; y: number }[] = [];
      for (let y = top + 4; y < bottom; y += 8)
        for (let x = f.left + 4; x < f.right - 4; x += 8) if ((window as any).__repaintTargetAt(x, y) === id) pts.push({ x, y });
      if (!pts.length) return null;
      pts.sort((a, b) => a.y - b.y || a.x - b.x);
      return pts[Math.floor(pts.length / 2)];
    }, id);
    if (p) return p;
    await page.locator(".stage").evaluate((e, k) => e.scrollTo({ top: k * 260, behavior: "smooth" }), pass + 1);
    await wait(500);
  }
  throw new Error(`no visible point selects ${id}`);
}
async function select(id: string) {
  const p = await sourcePoint(id);
  await clickAt(p.x, p.y);
  await page.waitForFunction((id) => document.querySelector(".sel .tag")?.textContent === id, id, { timeout: 5000 });
}
async function chip(label: string) {
  const b = (await page.locator(".chips button", { hasText: label }).first().boundingBox())!;
  await clickAt(b.x + b.width / 2, b.y + b.height / 2);
}
async function waitDone() {
  await page.waitForFunction(() => [...document.querySelectorAll(".panel h3")].some((h) => /^(Checks|Error)/.test(h.textContent ?? "")), null, { timeout: 90000 });
}
/** Recordings only match the screen they started from, so a dry run undoes back to it first. */
async function undoForReplay() {
  if (live) return;
  while (await page.locator("button", { hasText: "Undo" }).isEnabled()) {
    const b = (await page.locator("button", { hasText: "Undo" }).boundingBox())!;
    await clickAt(b.x + b.width / 2, b.y + b.height / 2);
    await wait(300);
  }
}
async function scrollSide(selector: string) {
  await page.locator(selector).first().evaluate((e) => e.scrollIntoView({ block: "center", behavior: "smooth" }));
  await wait(600);
}

// Screencast: every repaint arrives as a frame with a timestamp.
const cdp = await context.newCDPSession(page);
const frames: { file: string; t: number }[] = [];
cdp.on("Page.screencastFrame", async (f: any) => {
  const file = `${frameDir}/f${String(frames.length).padStart(5, "0")}.jpg`;
  frames.push({ file, t: f.metadata.timestamp });
  writeFileSync(file, Buffer.from(f.data, "base64"));
  await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
});
await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });

// The take.
await caption("Repaint: generative fill for UI, on OUI-1");
await wait(1400);
await caption("Click any component, then say what to change.");
await select("holdingsTable");
await wait(500);
await chip("Make this a bar chart");
await caption("OUI-1 repaints only the selection. Every token outside it stays pinned.");
await waitDone();
await wait(900);

await caption("4 candidates from one pass. Each is checked before it can touch the screen.");
await scrollSide(".film");
const good = await page.locator(".cand:not(.bad)").count();
for (const i of [1, 2].filter((i) => i < good)) {
  const b = (await page.locator(".cand:not(.bad)").nth(i).boundingBox())!;
  await clickAt(b.x + b.width / 2, b.y + b.height / 2);
  await wait(1100);
}

await caption("The new chart reads live app data. Change a value: no model call.");
const eth = await center(".data input", 0);
await clickAt(eth.x, eth.y);
await page.keyboard.press("Control+A");
await page.keyboard.type("300000", { delay: 90 });
await wait(1600);

await caption("Not every edit lands. When no candidate passes, the screen stays as it was.");
await page.locator(".side").evaluate((e) => e.scrollTo({ top: 0, behavior: "smooth" }));
await undoForReplay();
await select("kpis");
await wait(300);
await chip("Turn this into compact cards");
await waitDone();
await wait(2200);

await caption("Net flows, line to bar chart.");
await page.locator(".side").evaluate((e) => e.scrollTo({ top: 0, behavior: "smooth" }));
await undoForReplay();
await select("flowsChart");
await wait(300);
await chip("Make this a bar chart");
await waitDone();
await caption(live ? "Open weights, one A100, checked candidates in seconds." : "Recorded OUI-1 runs, played back.");
await wait(2200);

await page.evaluate(() => {
  const end = document.getElementById("rec-end")!;
  end.innerHTML = `<div>Repaint</div><small>Generative fill for UI, on OUI-1. Open weights, your GPU.</small><code>github.com/superskie/repaint</code>`;
  end.style.display = "flex";
});
await wait(3200);
await cdp.send("Page.stopScreencast");
await wait(300);
await browser.close();

// Assemble: each frame lasts until the next one arrives, then resample to 30 fps.
const list = frames
  .map((f, i) => {
    const next = frames[i + 1]?.t ?? f.t + 0.5;
    return `file '${f.file.replace(/\\/g, "/")}'\nduration ${Math.max(0.001, next - f.t).toFixed(4)}`;
  })
  .join("\n");
writeFileSync(`${frameDir}/list.txt`, list + `\nfile '${frames[frames.length - 1].file.replace(/\\/g, "/")}'\n`);
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", `${frameDir}/list.txt`, "-vf", "fps=30,scale=1920:1080:flags=lanczos,format=yuv420p", "-c:v", "libx264", "-crf", "18", "-preset", "slow", "-movflags", "+faststart", out]);
const secs = frames[frames.length - 1].t - frames[0].t;
console.log(`${frames.length} frames over ${secs.toFixed(1)} s (${(frames.length / secs).toFixed(1)} fps captured) -> ${out}`);
