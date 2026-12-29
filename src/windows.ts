import { css, html, nothing, svg } from "lit";
import type { CoverController } from "./controller.ts";
import {
  type RowSettings,
  showsTilt,
  type TiltVisual,
  tiltRotation,
} from "./model.ts";

import { displayReading } from "./presentation.ts";

export function windowLayout(settings: RowSettings) {
  return settings.layout === "windows" || settings.layout === "windows_slats";
}

// Each pane uses its own HA readings and mapping, never a group target.
export function windowIcon(
  members: readonly CoverController[],
  showTilt: boolean,
) {
  return html`<span aria-hidden="true" class="window-icon" style=${`--panes:${Math.min(4, members.length)}`}>${members.map(
    (member) => {
      const position = displayReading(member.snapshot, "position");
      const tilt =
        showTilt && showsTilt(member.snapshot)
          ? displayReading(member.snapshot, "tilt")
          : null;
      const angle = tiltRotation(tilt, member.config?.tiltVisual);
      // Paint separate slats at whole-pixel heights, leaving a gap even
      // at maximum tilt within the 5 px pitch.
      const thickness =
        angle === null ? 0 : 1 + Math.round((Math.abs(angle - 90) * 3) / 90);
      return html`<span class="pane" data-unknown=${String(position === null)}>${
        position === null
          ? "?"
          : html`<span class="blind" data-flat=${String(angle === null)} style=${`height:${100 - position}%;--thickness:${thickness}px`}>
        ${angle === null ? nothing : Array.from({ length: 7 }, () => html`<span class="icon-slat"></span>`)}
      </span>`
      }</span>`;
    },
  )}</span>`;
}

export function slatStrip(value: number, visual: TiltVisual) {
  const rotation = tiltRotation(value, visual);
  if (rotation === null) return nothing;
  // Compress the end angles to keep adjacent slats distinguishable.
  return html`<span class="slat-strip" style=${`--angle:${((rotation - 90) * 66) / 90}deg`}>${Array.from({ length: 12 }, (_, i) => html`<span class=${(i + 0.5) / 12 <= value / 100 ? "lit" : nothing}></span>`)}</span>`;
}

export function windowSymbol(action: "open" | "close" | "stop" | "expand") {
  return html`<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${action === "stop" ? svg`<rect x="4" y="4" width="16" height="16" rx="3" fill="currentColor"/>` : svg`<path d=${action === "open" ? "M5 11l7-7 7 7M12 4v16" : action === "close" ? "M5 13l7 7 7-7M12 20V4" : "M9 5l7 7-7 7"}/>`}</svg>`;
}

export const windowStyles = css`
  /* Each window row owns only its direct grid. Nested rows can override layout. */
  .row.windows {
    color-scheme: light dark;
    --glass: light-dark(#d3eee9, #254842);
    --mint: light-dark(#086b60, #88daca);
    --thumb: light-dark(#0c7d72, #a4f6e5);
    --surface: light-dark(#fff, #1b1e22);
    --ink: light-dark(#15212d, #f2f5f8);
    --muted: light-dark(#4c6168, #b0bec3);
    --line: color-mix(in srgb,var(--ink) 10%,transparent);
    padding:0 10px;
    background:var(--surface);
    color:var(--ink);
    border:0;
    border-radius:18px;
  }
  .windows[data-accent] {
    --mint:var(--custom-accent,var(--primary-color,#03a9f4));
    --glass:color-mix(in srgb,var(--mint) 22%,var(--surface));
    --thumb:color-mix(in srgb,var(--mint) 80%,var(--ink));
  }
  .windows[data-accent=auto] {--mint:var(--primary-color,#03a9f4)}
  .windows[data-scheme=dark] {color-scheme:dark}
  .windows[data-scheme=light] {color-scheme:light}
  ha-card > .row.windows + .row.windows {margin-top:0;border-start-start-radius:0;border-start-end-radius:0}
  ha-card > .windows:has(+ .windows) {border-end-start-radius:0;border-end-end-radius:0}
  .windows > .members:not(:empty) {margin:0;padding:0;gap:0;border:0}
  .windows > .members > .windows {padding:0;border-radius:0}
  .windows > .members > :not(.windows) {margin-block:4px}
  .window-grid, .window-grid * {box-sizing:border-box}
  .window-grid {
    display:grid;grid-template-columns:130px minmax(0,1fr) auto;gap:8px;
    min-height:68px;align-items:center;font:14px/1.3 "Segoe UI",sans-serif;
    font-variant-numeric:tabular-nums;letter-spacing:normal;
    --secondary-text-color:var(--muted);
    --secondary-background-color:light-dark(#e9eef3,#262b31);
    --divider-color:light-dark(#d3dbe4,#343941);
  }
  .windows:has(+ .windows) > .window-grid, .windows:has(> .members:not(:empty)) > .window-grid,
  .windows.child > .window-grid {box-shadow:inset 0 -1px var(--line)}
  .window-grid .heading {gap:5px}
  .window-grid .heading:has(.expand) {padding-inline-end:20px}
  .window-grid .heading-details {width:100%}
  .window-grid .heading-details:has(+ .expand) {width:35px}
  .window-grid .expand {
    position:absolute;inset:0 0 0 35px;inset-inline:35px 0;width:auto;
    padding:0;min-width:0;display:flex;align-items:center;justify-content:flex-end;
    border:0;color:var(--mint);
  }
  .window-grid .expand:hover {background:transparent}
  .window-grid .expand svg {width:15px;height:15px}
  .window-grid .expand[aria-expanded=true] svg {transform:rotate(90deg)}
  .window-grid:dir(rtl) .expand[aria-expanded=false] svg {transform:rotate(180deg)}
  .window-grid h2 {font:600 13px/1.16 "Segoe UI",sans-serif;letter-spacing:-.2px}
  .window-grid h2 + .metadata:not(:empty) {margin-top:4px}
  .window-grid .state {font-size:12px;line-height:1.16;overflow-wrap:anywhere}
  .child > .window-grid .heading {padding-inline-start:12px;box-shadow:inset 2px 0 var(--mint)}
  .child > .window-grid:dir(rtl) .heading {box-shadow:inset -2px 0 var(--mint)}
  .window-icon {
    flex:none;display:grid;grid-template-columns:repeat(var(--panes),minmax(0,1fr));
    grid-auto-rows:1fr;gap:2px;min-height:37px;width:30px;padding:2px;
    border:1px solid var(--muted);border-radius:4px;background:var(--glass);
  }
  .child > .window-grid .window-icon {width:22px;min-height:30px}
  .pane {position:relative;min-height:10px;font-size:10px;text-align:center;overflow:hidden}
  .blind {
    position:absolute;inset:0 0 auto;min-height:2px;overflow:hidden;
    border-bottom:2px solid var(--mint);
  }
  .icon-slat {
    display:block;height:var(--thickness);margin-bottom:calc(5px - var(--thickness));
    background:var(--mint);
  }
  .blind[data-flat=true] {background:color-mix(in srgb,var(--mint) 50%,transparent)}
  .window-grid .inline-actions {
    gap:0;padding:0 2px;background:var(--secondary-background-color);
    border:1px solid var(--line);border-radius:24px;height:40px;
  }
  .window-grid .inline-actions button {
    display:grid;place-items:center;min-width:0;width:33px;height:36px;min-height:0;
    border-radius:50%;background:transparent;
  }
  .window-grid .inline-actions button:hover:not(:disabled) {box-shadow:inset 0 0 0 1px var(--mint)}
  .window-grid .inline-actions .stop {width:36px;background:var(--surface)}
  .window-grid .stop .button-symbol {display:block;color:inherit}
  .window-grid .stop span + span {display:none}
  .window-grid .inline-actions svg {display:block;width:19px;height:19px}
  .window-grid .stop svg {width:14px;height:14px}
  .window-grid[data-moving=true] .stop {background:light-dark(#a44111,#ffb589);color:var(--surface)}
  .window-grid .sliders {display:flex;flex-direction:column;gap:0}
  .window-grid .slider {
    display:grid;align-items:center;grid-template-columns:40px minmax(0,1fr) 46px;
    grid-template-rows:auto;grid-row:auto;min-height:32px;
  }
  .window-grid .slider[data-wide] {grid-template-columns:40px minmax(0,1fr) 60px}
  .window-grid .slider-label,.window-grid .slider-values {display:contents}
  .window-grid .slider-label label {grid-area:1/1;font-size:11px}
  .window-grid:lang(en) .slider-label label {font-size:10px}
  .window-grid output {grid-area:1/3;justify-self:end;font-size:12px;font-weight:700;max-width:100%;white-space:normal;overflow-wrap:anywhere}
  .window-grid .axis-phase {grid-area:1/1;justify-self:end}
  .window-grid .slider-label:has(.axis-phase) label {max-width:27px}
  .window-grid .inline-target {grid-area:1/1;font-size:10px}
  .window-grid .slider-label:has(.inline-target) .axis-phase {align-self:start;line-height:9px;font-size:9px}
  .window-grid .slider-label:has(.inline-target) .inline-target {align-self:end}
  .window-grid .range-control {grid-area:1/2;height:32px}
  .window-grid .range-control[data-tone=idle] {--range-color:var(--mint)}
  .window-grid .range-control input {min-height:0;height:100%}
  .window-grid .range-track {inset:5px 0;background:none;box-shadow:none;border-radius:6px;--pad:8px}
  .window-grid .range-track::before {
    content:"";position:absolute;inset:var(--pad) 0;border-radius:4px;background:var(--divider-color);
  }
  .window-grid .range-control[data-axis=tilt] .range-track {--pad:5px}
  .window-grid .range-fill,.window-grid .range-mixed {
    display:block;inset-block:var(--pad);opacity:1;border-radius:4px;
  }
  .window-grid .range-control[data-axis=tilt] .range-fill {display:block}
  .window-grid .range-control .range-mixed {opacity:.75;background:repeating-linear-gradient(120deg,var(--range-color) 0 1.5px,transparent 1.5px 6px)}
  .window-grid .range-control[data-axis=tilt] .range-mixed {opacity:.75}
  .window-grid .range-control:is([data-angle-unknown=true],[data-uncertain=true]) .range-track::before {background:transparent}
  .window-grid .range-control[data-axis=tilt]:not([data-mixed]) .range-track:not(:has(.slat-strip)) .range-fill,
  .window-grid .range-control[data-axis=tilt]:not([data-mixed]) .range-track:not(:has(.slat-strip))::before {
    mask:repeating-linear-gradient(100deg,#000 0 4px,transparent 4px 6px);
  }
  .window-grid .range-report {box-shadow:0 0 3px #0005;inset-block:4px;background:var(--thumb);border:1px solid var(--surface)}
  .window-grid .range-track:has(.slat-strip) .range-report {inset-block:0;background:var(--ink)}
  .window-grid .range-control[data-active=true] .range-report {background:var(--ink);border:0}
  .window-grid .range-track:has(.slat-strip)::before,.window-grid .range-track:has(.slat-strip) .range-fill {display:none}
  .slat-strip {
    position:absolute;inset:0;display:flex;justify-content:space-evenly;align-items:center;
    background:color-mix(in srgb,var(--mint) 5%,transparent);
  }
  .slat-strip span {flex:0 0 2.5px;height:16px;border-radius:3px;transform:rotate(var(--angle));background:var(--mint);opacity:.58}
  .slat-strip .lit {opacity:1}
  @media(prefers-reduced-motion:no-preference){.slat-strip span{transition:transform .12s,opacity .12s}}
  @container blind-card (min-width:456px) and (max-width:480px) {
    .slat-strip span {height:14px}
  }
  @container blind-card (max-width:455px) {
    .window-grid {grid-template-columns:minmax(0,1fr) auto;gap:2px;min-height:96px;padding-block:4px}
    .window-grid .inline-actions {height:44px;padding:0;border:0;grid-area:1/2}
    .window-grid .inline-actions button,.window-grid .inline-actions .stop {height:44px;width:44px}
    .window-grid .sliders {grid-area:2/1/3/-1;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
    .window-grid .slider,.window-grid .slider[data-wide] {display:flex;min-height:42px}
    .window-grid .slider-label {display:flex;width:100%;min-height:16px}
    .window-grid .slider-label:has(.axis-phase) label {max-width:none}
    .window-grid .slider-values {display:flex}
    .window-grid .range-control {width:100%;height:27px;margin-top:-1px;top:-1px}
    .window-grid .range-track {inset:2px 0 3px}
    .window-grid .slider-label:has(.inline-target) :is(.axis-phase,.inline-target) {align-self:center;font-size:11px;line-height:16px}
    .window-grid .heading:has(.expand) {padding-inline-end:28px}
    .window-grid .expand {padding-inline-end:8px}
    .window-grid .window-icon {width:26px}
  }
  @container blind-card (max-width:340px) {
    .window-grid h2 {font-size:12px}
    .window-grid .state {font-size:10px}
  }
  @container blind-card (max-width:325px){.window-grid output{font-size:10px}}
  @container blind-card (max-width:280px) {
    .window-grid {grid-template-columns:minmax(0,1fr)}
    .window-grid .inline-actions {grid-area:3/1;justify-self:center}
    .window-grid .sliders {grid-template-columns:minmax(0,1fr)}
  }
  @media (forced-colors:active) {
    .window-grid {--mint:CanvasText;--ink:CanvasText;--surface:Canvas;--thumb:Highlight;--glass:Canvas}
    .window-grid .range-track::before {background:GrayText}
    .slat-strip,.window-icon {forced-color-adjust:none}
  }
`;
