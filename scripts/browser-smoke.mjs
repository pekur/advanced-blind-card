import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// A real Chromium browser runs against a loopback-only, simulated HA fixture.
// CHROME_PATH must point to a local Chrome/Chromium/Edge executable when no
// standard installation is found. No browser sandbox flags are disabled.
const standardLocations = [
  process.platform === "win32" &&
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  process.platform === "win32" &&
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  process.platform === "win32" &&
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
  process.platform === "darwin" &&
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  process.platform === "darwin" &&
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  process.platform === "linux" && "/usr/bin/chromium",
  process.platform === "linux" && "/usr/bin/google-chrome",
  process.platform === "linux" && "/usr/bin/microsoft-edge",
].filter(Boolean);
const candidates = process.env.CHROME_PATH
  ? [process.env.CHROME_PATH]
  : standardLocations;
let executable;
for (const path of candidates) {
  try {
    await access(path);
    executable = path;
    break;
  } catch {
    /* Try the next standard location. */
  }
}
if (!executable)
  throw new Error(
    "Chrome/Chromium/Edge not found. Set CHROME_PATH to the browser executable.",
  );

const root = new URL("../", import.meta.url);
const bundle = await readFile(
  new URL("../dist/advanced-blind-card.js", import.meta.url),
  "utf8",
);
const metadata = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);
assert.ok(
  bundle.startsWith(`/*!\nAdvanced Blind Card v${metadata.version}\n`),
  "Bundle version is stale; run pnpm build before pnpm test:browser.",
);
const fresh = await build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: ["src/index.ts"],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  legalComments: "inline",
  write: false,
  logLevel: "silent",
});
assert.ok(
  bundle.endsWith(fresh.outputFiles[0].text),
  "Bundle is stale; run pnpm build before pnpm test:browser.",
);
const fixture = await readFile(
  new URL("browser-fixture.html", import.meta.url),
);
const server = createServer((request, response) => {
  if (request.url === "/") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(fixture);
  } else if (request.url === "/card.js") {
    response.writeHead(200, {
      "content-type": "text/javascript; charset=utf-8",
    });
    response.end(bundle);
  } else {
    response.writeHead(404);
    response.end();
  }
});
await new Promise((resolve, reject) =>
  server.once("error", reject).listen(0, "127.0.0.1", resolve),
);
const address = `http://127.0.0.1:${server.address().port}`;
const profile = await mkdtemp(join(tmpdir(), "blind-card-browser-"));
const resolvedTemp = await realpath(tmpdir());
const resolvedProfile = await realpath(profile);
const profileWithinTemp = relative(resolvedTemp, resolvedProfile);
assert.ok(
  profileWithinTemp &&
    !isAbsolute(profileWithinTemp) &&
    profileWithinTemp !== ".." &&
    !profileWithinTemp.startsWith(`..${sep}`),
  "Temporary browser profile resolved outside the temporary directory.",
);
let child, socket, closeBrowser;
try {
  child = spawn(
    executable,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--remote-debugging-address=127.0.0.1",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] },
  );
  let stderr = "",
    launchError;
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-4000);
  });
  child.on("error", (error) => {
    launchError = error;
  });
  let portFile;
  for (let i = 0; i < 120; i++) {
    if (launchError) throw launchError;
    // Edge can hand off to a new process and exit successfully before the
    // profile's debugging port appears. Keep the existing bounded wait.
    if (child.exitCode !== null && child.exitCode !== 0)
      throw new Error(`Browser exited before starting: ${stderr}`);
    try {
      portFile = await readFile(join(profile, "DevToolsActivePort"), "utf8");
      break;
    } catch {
      await delay(100);
    }
  }
  if (!portFile)
    throw new Error(`Browser debugging endpoint did not start: ${stderr}`);
  const [port, path] = portFile.trim().split(/\r?\n/);
  assert.match(port, /^\d+$/);
  assert.match(path, /^\/devtools\/browser\//);
  socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let serial = 0;
  const pending = new Map();
  socket.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (!msg.id) return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    clearTimeout(entry.timeout);
    if (msg.error) entry.reject(new Error(msg.error.message));
    else entry.resolve(msg.result);
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++serial;
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Browser command timed out: ${method}`));
      }, 10000);
      pending.set(id, { resolve, reject, timeout });
      socket.send(
        JSON.stringify({
          id,
          method,
          params,
          ...(sessionId ? { sessionId } : {}),
        }),
      );
    });
  closeBrowser = () => send("Browser.close");
  const target = await send("Target.createTarget", { url: "about:blank" });
  const session = (
    await send("Target.attachToTarget", {
      targetId: target.targetId,
      flatten: true,
    })
  ).sessionId;
  const command = (method, params = {}) => send(method, params, session);
  await command("Page.enable");
  await command("Runtime.enable");
  await command("Emulation.setDeviceMetricsOverride", {
    width: 360,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await command("Page.navigate", { url: address });
  const evaluate = async (expression) => {
    const r = await command("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails)
      throw new Error(
        r.exceptionDetails.exception?.description ?? r.exceptionDetails.text,
      );
    return r.result.value;
  };
  for (let i = 0; i < 100; i++) {
    if (await evaluate("!!window.ready")) break;
    if (i === 99) throw new Error("Fixture did not load.");
    await delay(100);
  }
  const run = (fn) => evaluate(`(${fn.toString()})()`);
  const settle = () =>
    run(async () => {
      await card.updateComplete;
      await new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(r)),
      );
    });
  const calls = () => evaluate("window.calls");
  assert.deepEqual(await calls(), []);
  await run(() => card.shadowRoot.querySelector(".expand").click());
  await settle();
  assert.equal(
    await run(() => card.shadowRoot.querySelectorAll("[data-row]").length),
    3,
  );
  assert.deepEqual(await calls(), []);
  console.log("PASS passive initialization and group expansion");
  const mixed = await run(() => {
    const row = card.shadowRoot.querySelector('[data-row="row-0"]');
    const input = row.querySelector("#row-0-position");
    return {
      summary: [...row.querySelectorAll(":scope > .inline-mixed-report")]
        .map((n) => n.textContent)
        .join(" "),
      accessible: input.getAttribute("aria-valuetext"),
    };
  });
  assert.match(mixed.summary, /20–60%/);
  assert.match(mixed.accessible, /20–60%/);
  console.log(
    "PASS mixed group range remains visible with show_values disabled",
  );
  const geometry = await run(() => {
    const root = card.shadowRoot,
      box = card.getBoundingClientRect();
    return [...root.querySelectorAll(".inline-arrow,.stop,.expand")]
      .filter((n) => n.getClientRects().length)
      .map((n) => {
        const r = n.getBoundingClientRect();
        return {
          left: r.left,
          right: r.right,
          width: r.width,
          height: r.height,
          boxLeft: box.left,
          boxRight: box.right,
        };
      });
  });
  assert.ok(geometry.length >= 8);
  for (const b of geometry)
    assert.ok(
      b.width >= 44 &&
        b.height >= 44 &&
        b.left >= b.boxLeft - 1 &&
        b.right <= b.boxRight + 1,
      JSON.stringify(b),
    );
  console.log("PASS mobile action geometry");
  const box = await run(() => {
    const b = card.shadowRoot
      .querySelector("#row-0-position")
      .getBoundingClientRect();
    return { x: b.x, y: b.y, w: b.width, h: b.height };
  });
  const initialValue = await run(
    () => card.shadowRoot.querySelector("#row-0-position").valueAsNumber,
  );
  const y = box.y + box.h / 2;
  await command("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: box.x + box.w * 0.25,
    y,
  });
  await command("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: box.x + box.w * 0.25,
    y,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  await command("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: box.x + box.w * 0.75,
    y,
    button: "left",
    buttons: 1,
  });
  await settle();
  assert.deepEqual(await calls(), []);
  const selectedValue = await run(
    () => card.shadowRoot.querySelector("#row-0-position").valueAsNumber,
  );
  assert.ok(
    Number.isFinite(selectedValue) &&
      selectedValue !== initialValue &&
      selectedValue > 0 &&
      selectedValue < 100,
  );
  await command("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: box.x + box.w * 0.75,
    y,
    button: "left",
    buttons: 0,
    clickCount: 1,
  });
  await settle();
  const move = await calls();
  assert.equal(move.length, 2);
  assert.deepEqual(move.map((c) => [c.service, c.target.entity_id]).sort(), [
    ["set_cover_position", "cover.one"],
    ["set_cover_position", "cover.two"],
  ]);
  assert.ok(move.every((call) => call.data.position === selectedValue));
  console.log(
    "PASS shared slider dispatches only after release to both members",
  );
  const pointerClick = async (selector) => {
    const target = await evaluate(`(async () => {
      const root = card.shadowRoot, button = root.querySelector(${JSON.stringify(selector)});
      if (!button || button.disabled) throw new Error('Button missing or disabled');
      button.scrollIntoView({block:'center',inline:'center'});
      await new Promise(r => requestAnimationFrame(r));
      const box = button.getBoundingClientRect(), x = box.left + box.width/2, y = box.top + box.height/2;
      const hit = root.elementFromPoint(x,y);
      return {x,y,hit:hit === button || button.contains(hit)};
    })()`);
    assert.equal(target.hit, true, `Button is obscured: ${selector}`);
    await command("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: target.x,
      y: target.y,
    });
    await command("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: target.x,
      y: target.y,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await command("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: target.x,
      y: target.y,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
  };
  await pointerClick('[data-row="row-0"] > .inline-grid .stop');
  await settle();
  const stops = (await calls())
    .slice(2)
    .map((c) => [c.service, c.target.entity_id])
    .sort();
  assert.deepEqual(stops, [
    ["stop_cover", "cover.one"],
    ["stop_cover", "cover.two"],
    ["stop_cover_tilt", "cover.one"],
    ["stop_cover_tilt", "cover.two"],
  ]);
  console.log("PASS STOP targets supported channels for both members");
  await run(async () => {
    calls.length = 0;
    hass.states["cover.two"].state = "unavailable";
    card.hass = { ...hass };
    await card.updateComplete;
  });
  await settle();
  const state = await run(() => {
    const row = card.shadowRoot.querySelector('[data-row="row-0"]');
    return {
      text: [...row.querySelectorAll(":scope > .inline-mixed-report")]
        .map((n) => n.textContent)
        .join(" "),
      calls: calls.length,
    };
  });
  assert.match(state.text, /unavailable/i);
  assert.equal(state.calls, 0);
  await pointerClick(
    '[data-row="row-0"] > .inline-grid .inline-arrow[data-action="open"]',
  );
  await settle();
  assert.deepEqual(
    (await calls()).map((c) => [c.service, c.target.entity_id]),
    [["open_cover", "cover.one"]],
  );
  console.log("PASS unavailable member stays visible and receives no command");
  for (const layout of ["windows", "windows_slats"]) {
    await evaluate(`(async()=>{
      calls.length=0;
      hass.states["cover.two"].state="open";
      hass.states["cover.two"].attributes.current_tilt_position=50;
      card.hass={...hass};
      card.setConfig({type:"custom:advanced-blind-card",layout:"${layout}",show_values:false,blinds:[{name:"Pair",expandable:true,entities:[{entity:"cover.one",name:"Left"},{entity:"cover.two",name:"Right"}]}]});
      await card.updateComplete;
    })()`);
    const sizes = await run(async () => {
      const root = card.shadowRoot,
        grid = root.querySelector(".window-grid");
      const sizes = [];
      for (const width of [492, 456, 455, 360, 320]) {
        card.style.width = `${width}px`;
        const buttons = [...grid.querySelectorAll(".inline-actions button")];
        const output = grid.querySelector("output");
        sizes.push([
          grid.offsetHeight,
          grid.scrollWidth <= grid.clientWidth,
          output.textContent.replace(/\s/g, ""),
          output.scrollWidth <= output.clientWidth,
          buttons.every((b) => b.offsetWidth >= (width <= 455 ? 44 : 33)),
        ]);
      }
      return sizes;
    });
    assert.deepEqual(
      sizes,
      [68, 68, 96, 96, 96].map((h) => [h, true, "20–60%", true, true]),
    );
    const strip = layout === "windows_slats";
    const panes = await run(() =>
      [...card.shadowRoot.querySelectorAll(".window-icon .blind")].map(
        (b) => b.style.height,
      ),
    );
    assert.deepEqual(panes, ["80%", "40%"]);
    const slatThickness = await run(async () => {
      const state = hass.states["cover.one"];
      const panes = card.shadowRoot.querySelectorAll(".window-icon .blind");
      const values = [];
      for (const tilt of [0, 100]) {
        card.hass = {
          ...hass,
          states: {
            ...hass.states,
            "cover.one": {
              ...state,
              attributes: { ...state.attributes, current_tilt_position: tilt },
            },
          },
        };
        await card.updateComplete;
        const slats = panes[0].querySelectorAll(".icon-slat");
        const slat = getComputedStyle(slats[0]);
        values.push([slats.length, slat.height, slat.marginBottom]);
      }
      card.hass = hass;
      await card.updateComplete;
      return values;
    });
    assert.deepEqual(slatThickness, [
      [7, "4px", "1px"],
      [7, "1px", "4px"],
    ]);
    assert.deepEqual(await calls(), []);
    assert.equal(
      await run(
        () => card.shadowRoot.querySelectorAll(".slat-strip span").length,
      ),
      strip ? 12 : 0,
    );
    await pointerClick(".heading-details");
    await settle();
    assert.equal(
      await run(
        () => card.shadowRoot.querySelector(".heading-details").ariaExpanded,
      ),
      "true",
    );
    await pointerClick(".heading-details");
    await pointerClick(".expand");
    await settle();
    assert.equal(
      await run(() => card.shadowRoot.querySelectorAll(".window-grid").length),
      3,
    );
    const mixedTilt = await run(async () => {
      hass.states["cover.two"].attributes.current_tilt_position = 90;
      card.hass = { ...hass };
      await card.updateComplete;
      const root = card.shadowRoot.querySelector(".window-grid");
      return [
        root.querySelector(".slat-strip") === null,
        root.querySelector("[data-axis=tilt] .range-mixed").style.width,
      ];
    });
    assert.deepEqual(mixedTilt, [true, "40%"]);
    assert.deepEqual(await calls(), []);
    const point = await run(() => {
      const input = card.shadowRoot.querySelector("#row-0-tilt");
      const b = input.getBoundingClientRect();
      return { x: b.x + b.width * 0.75, y: b.y + b.height / 2 };
    });
    await command("Input.dispatchMouseEvent", {
      type: "mousePressed",
      ...point,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await settle();
    assert.deepEqual(await calls(), []);
    const preview = await run(() => {
      const grid = card.shadowRoot.querySelector(".window-grid");
      return [
        grid.querySelector("#row-0-tilt").valueAsNumber,
        grid.querySelector("[data-axis=tilt] .range-mixed").style.width,
        grid.querySelector(".inline-target") !== null,
      ];
    });
    assert.ok(preview[0] > 50 && preview[0] < 90);
    assert.deepEqual(preview.slice(1), ["40%", true]);
    await command("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      ...point,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    await settle();
    assert.deepEqual(
      (await calls())
        .map((c) => [c.service, c.target.entity_id, c.data.tilt_position])
        .sort(),
      ["cover.one", "cover.two"].map((id) => [
        "set_cover_tilt_position",
        id,
        preview[0],
      ]),
    );
    await run(() => {
      calls.length = 0;
    });
    await pointerClick(".window-grid .stop");
    await settle();
    assert.deepEqual(
      (await calls()).map((c) => [c.service, c.target.entity_id]).sort(),
      stops,
    );
    await run(async () => {
      calls.length = 0;
      hass.states["cover.two"].state = "unavailable";
      card.hass = { ...hass };
      await card.updateComplete;
    });
    assert.equal(
      await run(() =>
        card.shadowRoot
          .querySelector(".window-grid .pane[data-unknown=true]")
          ?.textContent.trim(),
      ),
      "?",
    );
    assert.deepEqual(await calls(), []);
    console.log(
      "PASS",
      layout,
      "geometry, panes, mixed slats, details, expansion, tilt release, STOP and availability",
    );
  }
  const editorTest = await run(async () => {
    calls.length = 0;
    const editor = card.constructor.getConfigElement();
    const entities = [
      { entity: "cover.one", layout: "detailed" },
      { entity: "cover.two", layout: "inline" },
    ];
    editor.setConfig({
      type: "custom:advanced-blind-card",
      blinds: [{ name: "Pair", expandable: true, entities }],
    });
    editor.hass = { ...hass, language: "cs" };
    document.body.append(editor);
    await editor.updateComplete;
    const select = editor.shadowRoot.querySelector("#layout");
    const result = [];
    editor.addEventListener("config-changed", (e) =>
      card.setConfig(e.detail.config),
    );
    for (const layout of ["windows", "windows_slats"]) {
      select.value = layout;
      select.dispatchEvent(new Event("change"));
      await editor.updateComplete;
      await card.updateComplete;
      const root = card.shadowRoot;
      root.querySelector(".expand").click();
      await card.updateComplete;
      result.push([
        select.selectedOptions[0].textContent,
        ...[...root.querySelectorAll("[data-layout]")].map(
          (r) => r.dataset.layout,
        ),
      ]);
    }
    editor.remove();
    return result;
  });
  assert.deepEqual(editorTest, [
    ["Okna", "windows", "detailed", "inline"],
    ["Okna s lamelami", "windows_slats", "detailed", "inline"],
  ]);
  assert.deepEqual(await calls(), []);
  console.log("PASS visual editor and mixed legacy member layouts");
  const accents = await run(async () => {
    const editor = card.constructor.getConfigElement();
    editor.hass = hass;
    editor.setConfig({
      type: "custom:advanced-blind-card",
      layout: "windows_slats",
      blinds: [
        {
          name: "Pair",
          expandable: true,
          entities: [
            { entity: "cover.one" },
            { entity: "cover.two", accent_color: "auto" },
          ],
        },
      ],
    });
    document.body.append(editor);
    await editor.updateComplete;
    const result = [];
    card.style.setProperty("--primary-color", "#987654");
    editor.addEventListener("config-changed", (e) =>
      card.setConfig(e.detail.config),
    );
    const read = async () => {
      await editor.updateComplete;
      await card.updateComplete;
      const root = card.shadowRoot;
      if (!root.querySelector(".child")) root.querySelector(".expand").click();
      await card.updateComplete;
      result.push(
        [...root.querySelectorAll(".windows")].map((row) =>
          getComputedStyle(row).getPropertyValue("--mint").trim(),
        ),
      );
    };
    const controls = editor.shadowRoot;
    controls.querySelector('[title="#FFB74D"]').click();
    await read();
    const field = controls.querySelector("#accent_color-0");
    field.value = "#123456";
    field.dispatchEvent(new Event("input"));
    await read();
    controls.querySelector(".palette button:last-child").click();
    card.style.setProperty("--primary-color", "#ABCDEF");
    await read();
    field.closest(".accent-inputs").querySelector("button").click();
    await read();
    editor.remove();
    card.style.removeProperty("--primary-color");
    return result;
  });
  assert.deepEqual(accents, [
    ["#FFB74D", "#FFB74D", "#987654"],
    ["#123456", "#123456", "#987654"],
    ["#123456", "#123456", "#ABCDEF"],
    ["#ABCDEF", "#ABCDEF", "#ABCDEF"],
  ]);
  assert.deepEqual(await calls(), []);
  console.log("PASS live theme, optional room accents and inheritance");
  const arrow = {
    key: "ArrowRight",
    code: "ArrowRight",
    windowsVirtualKeyCode: 39,
  };
  for (const layout of ["windows", "windows_slats", "inline", "detailed"]) {
    for (const action of ["expand", "stop"]) {
      await evaluate(`(async () => {
        calls.length = 0;
        hass.states["cover.two"].state = "open";
        const one = hass.states["cover.one"];
        hass.states["cover.edit"] = {...one,entity_id:"cover.edit",
          attributes:{...one.attributes,current_position:30}};
        card.hass = {...hass};
        card.setConfig({type:"custom:advanced-blind-card",layout:"${layout}",position_step:10,blinds:[
          {entity:"cover.edit",name:"A"},
          {name:"B",expandable:true,entities:[{entity:"cover.one"},{entity:"cover.two"}]}
        ]});
        await card.updateComplete;
        card.shadowRoot.querySelector("#row-0-position").focus();
      })()`);
      await command("Input.dispatchKeyEvent", { ...arrow, type: "rawKeyDown" });
      await settle();
      assert.equal(
        await run(
          () => card.shadowRoot.querySelector("#row-0-position").valueAsNumber,
        ),
        40,
      );
      assert.deepEqual(await calls(), []);
      await pointerClick(`[data-row="row-1"] .${action}`);
      await command("Input.dispatchKeyEvent", { ...arrow, type: "keyUp" });
      await settle();
      if (action === "expand")
        assert.equal(
          await run(
            () => card.shadowRoot.querySelector(".expand").ariaExpanded,
          ),
          "true",
          layout,
        );
      const actual = (await calls())
        .map((c) => [c.service, c.target.entity_id])
        .sort();
      assert.deepEqual(
        actual,
        action === "stop" ? stops : [],
        `${layout}: ${action}`,
      );
      assert.deepEqual(
        await run(() => [
          card.shadowRoot.querySelector("#row-0-position").valueAsNumber,
          card.shadowRoot.querySelector(".control-details").style.minHeight,
        ]),
        [30, ""],
      );
    }
  }
  console.log("PASS expansion and STOP cancel other rows' keyboard previews");
  await run(() => {
    calls.length = 0;
    card.shadowRoot.querySelector("#row-0-position").focus();
  });
  await command("Input.dispatchKeyEvent", { ...arrow, type: "rawKeyDown" });
  await settle();
  assert.deepEqual(await calls(), []);
  await command("Input.dispatchKeyEvent", { ...arrow, type: "keyUp" });
  await settle();
  assert.deepEqual(
    (await calls()).map((c) => [
      c.service,
      c.target.entity_id,
      c.data.position,
    ]),
    [["set_cover_position", "cover.edit", 40]],
  );
  console.log("PASS ordinary keyboard release still sends exactly one target");
  await run(async () => {
    calls.length = 0;
    card.hass = hass;
    card.setConfig({
      type: "custom:advanced-blind-card",
      layout: "inline",
      show_status_messages: false,
      show_values: false,
      blinds: [
        {
          name: "Pair",
          entities: [{ entity: "cover.one" }, { entity: "cover.two" }],
        },
      ],
    });
    await card.updateComplete;
  });
  const notices = () =>
    run(() => {
      const root = card.shadowRoot;
      return [
        root.querySelectorAll(".inline-mixed-report").length,
        !!root.querySelector(".stop-progress"),
        root.querySelector("output")?.textContent,
      ];
    });
  assert.deepEqual(await calls(), []);
  await pointerClick(".stop");
  await settle();
  assert.deepEqual(await notices(), [0, false, "20–60%"]);
  await pointerClick(".heading-details");
  await settle();
  assert.deepEqual(await notices(), [2, true, "20–60%"]);
  await pointerClick(".heading-details");
  await settle();
  assert.deepEqual(await notices(), [0, false, "20–60%"]);
  assert.equal((await calls()).length, 4);
  await run(async () => {
    card.hass = {
      ...hass,
      callService: async () => {
        throw new Error("simulated failure");
      },
    };
    await card.updateComplete;
  });
  await pointerClick(".stop");
  await settle();
  assert.deepEqual(await notices(), [0, true, "20–60%"]);
  assert.ok(await run(() => !!card.shadowRoot.querySelector('[role="alert"]')));
  console.log("PASS quiet rows retain mixed values, details and STOP failures");
  const built = await run(async () => {
    calls.length = 0;
    const config = { type: "custom:advanced-blind-card" };
    card.hass = hass;
    card.setConfig(config);
    const editor = card.constructor.getConfigElement();
    editor.hass = hass;
    editor.setConfig(config);
    document.body.append(editor);
    const updates = [];
    editor.addEventListener("config-changed", (e) => {
      updates.push(e.detail.config);
      editor.setConfig(e.detail.config);
      card.setConfig(e.detail.config);
    });
    await editor.updateComplete;
    const root = editor.shadowRoot;
    const click = async (selector) => {
      root.querySelector(selector).click();
      await editor.updateComplete;
    };
    const change = async (selector, index, value) => {
      const field = root.querySelectorAll(selector)[index];
      field.value = value;
      field.dispatchEvent(
        new Event(field.tagName === "SELECT" ? "change" : "input"),
      );
      await editor.updateComplete;
    };
    await click(".add-group");
    const opened = root.querySelector(".blind-list").open;
    await change(".blind-name", 0, "Pair");
    await change(".cover-id", 0, "cover.one");
    const withGrid = { ...config, grid_options: { columns: 8 } };
    editor.setConfig(withGrid);
    card.setConfig(withGrid);
    await editor.updateComplete;
    const incomplete = updates.length;
    const duplicate = root
      .querySelectorAll(".cover-id")[1]
      .querySelector('[value="cover.one"]').disabled;
    await change(".cover-id", 1, "cover.two");
    await change(".blind-layout", 0, "inline");
    await click(".group-items .later");
    await click(".expandable input");
    await click(".add-blind");
    await change(".cover-id", 2, "cover.edit");
    await click(".blind-list > .blind-entry .later");
    const moved = updates.at(-1).blinds[0].entity;
    await click(".blind-list > .blind-entry .remove");
    await card.updateComplete;
    const result = [
      window.customCards.some((c) => c.type === "advanced-blind-card"),
      opened,
      incomplete,
      duplicate,
      moved,
      updates.at(-1).blinds,
      updates.at(-1).grid_options,
      calls.length,
    ];
    editor.remove();
    return result;
  });
  assert.deepEqual(built, [
    true,
    true,
    0,
    true,
    "cover.edit",
    [
      {
        name: "Pair",
        layout: "inline",
        expandable: false,
        entities: [{ entity: "cover.two" }, { entity: "cover.one" }],
      },
    ],
    { columns: 8 },
    0,
  ]);
  console.log(
    "PASS visual setup, dashboard metadata, group membership and reordering",
  );
  const legacy = await run(async () => {
    const group = {
      name: "Pair",
      accent_color: "#AB1234",
      entities: [
        { entity: "cover.one", layout: "detailed", accent_color: "auto" },
        { entity: "cover.two" },
      ],
    };
    const states = structuredClone(hass.states);
    states["cover.one"].attributes.current_position = 99;
    states["cover.two"].attributes.current_position = 100;
    card.style.width = "431px";
    card.style.setProperty("--primary-color", "#123ABC");
    card.hass = { ...hass, states };
    card.setConfig({
      type: "custom:advanced-blind-card",
      layout: "inline",
      show_status_messages: false,
      blinds: [group],
    });
    await card.updateComplete;
    const root = card.shadowRoot;
    root.querySelector(".expand").click();
    await card.updateComplete;
    const colors = [...root.querySelectorAll(".row")].map((row) =>
      getComputedStyle(row.querySelector(".range-control"))
        .getPropertyValue("--range-color")
        .trim(),
    );
    const range = root.querySelector("#row-0-position");
    range.focus();
    range.dispatchEvent(new KeyboardEvent("keydown", { key: "End" }));
    await card.updateComplete;
    const values = root.querySelector(".slider-values");
    const report = values.querySelector("output");
    const target = values.querySelector(".inline-target");
    const fits = [values, report, target].every(
      (el) =>
        el.scrollWidth <= el.clientWidth + 1 &&
        el.scrollHeight <= el.clientHeight + 1,
    );
    const result = [colors, report.textContent, target.textContent, fits];
    range.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await card.updateComplete;
    return result;
  });
  assert.deepEqual(legacy, [
    ["#AB1234", "#123ABC", "#AB1234"],
    "99–100%",
    "→ 100%",
    true,
  ]);
  assert.deepEqual(await calls(), []);
  console.log("PASS detailed and inline accents plus unclipped 431px preview");
  const swatches = await run(async () => {
    const editor = card.constructor.getConfigElement();
    editor.hass = { ...hass, themes: { darkMode: true } };
    editor.style.setProperty("--primary-color", "#712bc3");
    document.body.append(editor);
    const config = {
      type: "custom:advanced-blind-card",
      blinds: [
        { entity: "cover.one", layout: "windows_slats" },
        { entity: "cover.two", layout: "inline" },
      ],
    };
    const swatchesFor = async (value) => {
      editor.setConfig(value);
      await editor.updateComplete;
      return [...editor.shadowRoot.querySelectorAll('input[type="color"]')].map(
        (input) => [input.value, input.hasAttribute("data-theme")],
      );
    };
    const swatches = [
      await swatchesFor(config),
      await swatchesFor({ ...config, layout: "windows" }),
      await swatchesFor({ ...config, accent_color: "auto" }),
      await swatchesFor({ ...config, accent_color: "#984ED2" }),
    ];
    editor.remove();
    return swatches;
  });
  assert.deepEqual(swatches, [
    [
      ["#712bc3", true],
      ["#88daca", false],
      ["#712bc3", true],
    ],
    [
      ["#88daca", false],
      ["#88daca", false],
      ["#712bc3", true],
    ],
    [
      ["#712bc3", true],
      ["#712bc3", true],
      ["#712bc3", true],
    ],
    [
      ["#984ed2", false],
      ["#984ed2", false],
      ["#984ed2", false],
    ],
  ]);
  console.log("PASS default editor swatches follow each layout and theme");
  const preferColorScheme = (value) =>
    command("Emulation.setEmulatedMedia", {
      features: value ? [{ name: "prefers-color-scheme", value }] : [],
    });
  await preferColorScheme("dark");
  const fallbackSwatches = await run(async () => {
    const editor = card.constructor.getConfigElement();
    editor.hass = { ...hass, themes: undefined };
    editor.style.setProperty("--primary-color", "#AbC");
    editor.setConfig({
      type: "custom:advanced-blind-card",
      layout: "windows",
      blinds: [{ entity: "cover.one", layout: "inline" }],
    });
    document.body.append(editor);
    await editor.updateComplete;
    const values = () =>
      [...editor.shadowRoot.querySelectorAll('input[type="color"]')].map(
        (input) => input.value,
      );
    const browserDark = values();
    editor.hass = { ...hass, themes: { darkMode: false } };
    await editor.updateComplete;
    const explicitLight = values();
    editor.remove();
    return [browserDark, explicitLight];
  });
  await preferColorScheme();
  assert.deepEqual(fallbackSwatches, [
    ["#88daca", "#aabbcc"],
    ["#086b60", "#aabbcc"],
  ]);
  console.log(
    "PASS editor uses browser color scheme and expands short theme hex",
  );
  const collapsed = await run(async () => {
    const results = [];
    for (const show_status_messages of [true, false]) {
      let finish;
      const waiting = new Promise((resolve) => {
        finish = resolve;
      });
      card.hass = {
        ...hass,
        callService: async (_domain, service) => {
          if (service === "stop_cover") return waiting;
          throw new Error("rejected");
        },
      };
      card.setConfig({
        type: "custom:advanced-blind-card",
        layout: "windows_slats",
        show_status_messages,
        blinds: [
          {
            entities: [
              { entity: "cover.one", name: "Left" },
              { entity: "cover.two" },
            ],
          },
        ],
      });
      await card.updateComplete;
      const root = card.shadowRoot;
      root.querySelector(".expand").click();
      await card.updateComplete;
      root.querySelector(".child .stop").click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      root.querySelector(".expand").click();
      await card.updateComplete;
      results.push(root.querySelector('[role="alert"]')?.textContent);
      finish();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return results;
  });
  for (const warning of collapsed) assert.match(warning, /Left: .*STOP failed/);
  console.log(
    "PASS collapsed member STOP failure while a second service is pending",
  );
  const overlapping = await run(async () => {
    const results = [];
    for (const show_status_messages of [true, false]) {
      for (const groupFirst of [true, false]) {
        const calls = [];
        const busy = groupFirst ? "cover.two" : "cover.one";
        const wait = Promise.withResolvers();
        const failure = Promise.withResolvers();
        card.hass = {
          ...hass,
          callService: async (_domain, service, _data, target) => {
            const entity = target.entity_id;
            const previous = calls.filter((entry) => entry === entity).length;
            calls.push(entity);
            if (entity === busy && service === "stop_cover")
              return wait.promise;
            if (
              entity === "cover.one" &&
              service === "stop_cover_tilt" &&
              (groupFirst ? previous >= 2 : previous < 2)
            )
              return failure.promise;
          },
        };
        card.setConfig({
          type: "custom:advanced-blind-card",
          layout: "windows_slats",
          show_status_messages,
          blinds: [
            {
              entities: [
                { entity: "cover.one", name: "Left" },
                { entity: "cover.two" },
              ],
            },
          ],
        });
        const tick = async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
          await card.updateComplete;
        };
        await tick();
        const root = card.shadowRoot;
        const click = async (selector) => {
          root.querySelector(selector).click();
          await tick();
        };
        await click(".expand");
        if (groupFirst) {
          await click(".stop");
          await click(".child .stop");
          await click(".expand");
        } else {
          await click(".child .stop");
          await click(".expand");
          await click(".stop");
        }
        const memberAlert = () =>
          [...root.querySelectorAll('[role="alert"]')].find((el) =>
            el.textContent.startsWith("Left:"),
          )?.textContent;
        failure.reject(new Error("STOP service rejected"));
        await tick();
        const whilePending = memberAlert();
        wait.resolve();
        await tick();
        const staleSending = [...root.querySelectorAll('[role="alert"]')].some(
          (el) => el.textContent.includes("Sending stop command"),
        );
        results.push([
          groupFirst,
          whilePending,
          memberAlert(),
          calls.length,
          staleSending,
        ]);
      }
    }
    return results;
  });
  for (const [
    groupFirst,
    whilePending,
    settled,
    calls,
    staleSending,
  ] of overlapping) {
    assert.match(
      whilePending,
      groupFirst ? /Left: .*STOP service rejected/ : /Left: .*STOP failed/,
    );
    assert.match(settled, /Left: .*STOP service rejected/);
    assert.equal(calls, groupFirst ? 6 : 4);
    assert.equal(staleSending, false);
  }
  console.log(
    "PASS overlapping individual and group STOP exposes actual failures",
  );
  const tiltVisibility = await run(async () => {
    const states = structuredClone(hass.states);
    const left = states["cover.one"];
    const right = states["cover.two"];
    left.state = right.state = "open";
    left.attributes.supported_features =
      right.attributes.supported_features = 255;
    left.attributes.current_tilt_position = 30;
    right.attributes.current_tilt_position = 80;
    states["cover.shade"] = {
      entity_id: "cover.shade",
      state: "open",
      attributes: { current_position: 20, supported_features: 15 },
    };
    const before = window.calls.length;
    card.hass = { ...hass, states };
    const results = [];
    for (const layout of ["detailed", "inline", "windows", "windows_slats"]) {
      card.setConfig({
        type: "custom:advanced-blind-card",
        layout,
        blinds: [
          {
            entities: [
              { entity: "cover.one" },
              {
                entity: "cover.two",
                show_tilt: false,
                tilt_visual: { invert: true },
              },
            ],
          },
          { entity: "cover.shade" },
        ],
      });
      await card.updateComplete;
      const root = card.shadowRoot;
      root.querySelector(".expand").click();
      await card.updateComplete;
      const groupTilt = root.querySelector("#row-0-tilt");
      const hiddenRows = ["row-0-1", "row-1"].map((id) => {
        const row = root.querySelector(`[data-row="${id}"]`);
        return {
          onlyPosition:
            row.querySelectorAll('input[type="range"]').length === 1,
          noTiltDetails: !row.querySelector('[data-progress-axis="tilt"]'),
          noSlats: !row.querySelector(".icon-slat"),
          stopEnabled: !row.querySelector(".stop").disabled,
        };
      });
      results.push({
        layout,
        tiltReading: groupTilt.getAttribute("aria-valuetext"),
        childTilt: !root.querySelector("#row-0-0-tilt").disabled,
        hiddenRows,
      });
    }
    return { results, calls: window.calls.length - before };
  });
  assert.equal(tiltVisibility.calls, 0);
  for (const {
    layout,
    tiltReading,
    childTilt,
    hiddenRows,
  } of tiltVisibility.results) {
    assert.match(tiltReading, /30%/, layout);
    assert.doesNotMatch(tiltReading, /80%|unknown/i, layout);
    assert.equal(childTilt, true, layout);
    for (const row of hiddenRows)
      assert.deepEqual(
        row,
        {
          onlyPosition: true,
          noTiltDetails: true,
          noSlats: true,
          stopEnabled: true,
        },
        layout,
      );
  }
  console.log("PASS automatic and configured tilt hiding in every layout");
  const collapsedTilt = await run(async () => {
    const root = card.shadowRoot;
    const states = structuredClone(hass.states);
    states["cover.one"].state = "open";
    states["cover.one"].attributes.current_tilt_position = 30;
    card.hass = { ...hass, states };
    card.setConfig({
      type: "custom:advanced-blind-card",
      layout: "inline",
      blinds: [
        {
          show_tilt: false,
          entities: [
            { entity: "cover.one", show_tilt: true },
            { entity: "cover.two" },
          ],
        },
      ],
    });
    await card.updateComplete;
    root.querySelector(".expand").click();
    await card.updateComplete;
    const input = root.querySelector("#row-0-0-tilt");
    const before = window.calls.length;
    input.value = "70";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    root.querySelector(".expand").click();
    await card.updateComplete;
    const waiting = root.querySelector(".compact-status").textContent;
    const currentTime = performance.now();
    performance.now = () => currentTime + 120_001;
    try {
      card.hass = { ...hass, states };
      await card.updateComplete;
      const summary = root.querySelector(".compact-status").textContent;
      root.querySelector(".heading-details").click();
      await card.updateComplete;
      return {
        noTiltSlider: !root.querySelector('input[id$="-tilt"]'),
        collapsed: !root.querySelector(".child"),
        waiting,
        summary,
        detail: root.querySelector(
          '[data-individual-entity="cover.one"] [data-code="unconfirmed"]',
        )?.textContent,
        sent: window.calls.slice(before),
      };
    } finally {
      delete performance.now;
    }
  });
  assert.equal(collapsedTilt.noTiltSlider, true);
  assert.equal(collapsedTilt.collapsed, true);
  assert.match(collapsedTilt.waiting, /70%/);
  assert.match(collapsedTilt.summary, /Result unconfirmed.*70%/);
  assert.match(collapsedTilt.detail, /Result unconfirmed/);
  assert.deepEqual(collapsedTilt.sent, [
    {
      domain: "cover",
      service: "set_cover_tilt_position",
      data: { tilt_position: 70 },
      target: { entity_id: "cover.one" },
    },
  ]);
  console.log(
    "PASS collapsed group retains member tilt progress with shared tilt hidden",
  );
  const pendingTiltScenario = async (showStatusMessages) => {
    const root = card.shadowRoot;
    const states = structuredClone(hass.states);
    for (const id of ["cover.one", "cover.two"]) {
      states[id].state = "open";
      states[id].attributes.supported_features = 255;
      states[id].attributes.current_tilt_position = 30;
    }
    let finish;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const sent = [];
    const testHass = {
      ...hass,
      states,
      callService: async (_domain, service, data, target) => {
        sent.push([service, data.tilt_position, target.entity_id]);
        if (target.entity_id === "cover.two") await pending;
      },
    };
    card.hass = testHass;
    card.setConfig({
      type: "custom:advanced-blind-card",
      layout: "inline",
      show_status_messages: showStatusMessages,
      blinds: [
        { entities: [{ entity: "cover.one" }, { entity: "cover.two" }] },
      ],
    });
    await card.updateComplete;
    const input = root.querySelector("#row-0-tilt");
    try {
      input.value = "70";
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      const sendingOnSlider = !!input
        .closest(".slider")
        .querySelector('.axis-phase[data-code="sending"]');
      const initialSummary = root.querySelector(".compact-status").textContent;
      states["cover.one"].attributes.current_tilt_position = 70;
      states["cover.two"].attributes.supported_features = 15;
      delete states["cover.two"].attributes.current_tilt_position;
      card.hass = { ...testHass };
      await card.updateComplete;
      return {
        sendingOnSlider,
        initialSummary,
        summary: root.querySelector(".compact-status").textContent,
        slider: root
          .querySelector("#row-0-tilt")
          .getAttribute("aria-valuetext"),
        reached: !!root.querySelector(
          '[data-progress-entity="cover.one"][data-code="reached"]',
        ),
        sending: !!root.querySelector(
          '[data-progress-entity="cover.two"][data-code="sending"]',
        ),
        sent,
      };
    } finally {
      finish();
    }
  };
  for (const showStatusMessages of [true, false]) {
    const pendingTilt = await evaluate(
      `(${pendingTiltScenario.toString()})(${showStatusMessages})`,
    );
    const setting = `show_status_messages: ${showStatusMessages}`;
    assert.equal(pendingTilt.sendingOnSlider, true, setting);
    assert.doesNotMatch(pendingTilt.initialSummary, /Sending/, setting);
    assert.match(pendingTilt.summary, /Tilt: 1\/2 ◷ Sending/, setting);
    assert.match(pendingTilt.slider, /70%/, setting);
    assert.equal(pendingTilt.reached, true, setting);
    assert.equal(pendingTilt.sending, true, setting);
    assert.deepEqual(
      pendingTilt.sent,
      [
        ["set_cover_tilt_position", 70, "cover.one"],
        ["set_cover_tilt_position", 70, "cover.two"],
      ],
      setting,
    );
  }
  console.log(
    "PASS compact group retains sending status after a member loses tilt support",
  );
} finally {
  // The launcher may already have handed off to a different Edge process.
  if (socket?.readyState === WebSocket.OPEN && closeBrowser)
    await closeBrowser().catch(() => {});
  socket?.close();
  if (child?.exitCode === null) child.kill();
  await new Promise((resolve) => server.close(resolve));
  await rm(resolvedProfile, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 200,
  }).catch((error) =>
    console.error(
      `Could not remove temporary browser profile ${profile}: ${error.message}`,
    ),
  );
}
