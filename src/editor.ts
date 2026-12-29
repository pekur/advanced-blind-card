import { css, html, LitElement, nothing } from "lit";
import { live } from "lit/directives/live.js";
import {
  type BlindDraft,
  type BlindEdit,
  ConfigDraft,
  type EditorField,
} from "./editor-model.ts";
import {
  languageCode,
  type MessageKey,
  noticeText,
  type Params,
  text,
} from "./localize.ts";
import { type HomeAssistant, sliderSteps } from "./model.ts";

export class AdvancedBlindCardEditor extends LitElement {
  private draft = new ConfigDraft();
  private _hass: HomeAssistant | undefined;
  private readonly darkPreference = matchMedia("(prefers-color-scheme: dark)");
  private readonly updateColorPreference = () => this.requestUpdate();
  connectedCallback() {
    super.connectedCallback();
    this.darkPreference.addEventListener("change", this.updateColorPreference);
  }
  disconnectedCallback() {
    this.darkPreference.removeEventListener(
      "change",
      this.updateColorPreference,
    );
    super.disconnectedCallback();
  }
  setConfig(value: unknown) {
    this.draft.setConfig(value);
    this.requestUpdate();
  }
  set hass(value: HomeAssistant | undefined) {
    this._hass = value;
    this.lang = languageCode(value?.language);
    this.requestUpdate();
  }
  get hass() {
    return this._hass;
  }
  private t(key: MessageKey, params?: Params) {
    return text(key, this.hass?.language, params);
  }
  private change(field: EditorField, value: string) {
    this.publish(this.draft.update(field, value));
  }
  private publish(config: Record<string, unknown> | undefined) {
    this.requestUpdate();
    if (config)
      this.dispatchEvent(
        new CustomEvent("config-changed", {
          detail: { config },
          bubbles: true,
          composed: true,
        }),
      );
  }
  private select(field: EditorField, label: MessageKey, mode = false) {
    const value = this.draft.value(field);
    return html`<label for=${field}>${this.t(label)}</label>
      <select id=${field} .value=${live(this.draft.value(field))}
        aria-describedby="editor-help" ?disabled=${!this.draft.editable}
        @change=${(event: Event) => this.change(field, (event.currentTarget as HTMLSelectElement).value)}>
        <option value="" .selected=${value === ""}>${this.t("default")}</option>
        ${
          mode
            ? html`<option value="single" .selected=${value === "single"}>${this.t("single")}</option><option value="bidirectional" .selected=${value === "bidirectional"}>${this.t("bidirectional")}</option>`
            : html`<option value="true" .selected=${value === "true"}>${this.t("yes")}</option><option value="false" .selected=${value === "false"}>${this.t("no")}</option>`
        }
      </select>`;
  }
  private stepSelect(field: "position_step" | "tilt_step", label: MessageKey) {
    const value = this.draft.value(field);
    return html`<label for=${field}>${this.t(label)}</label>
      <select id=${field} .value=${live(value)} ?disabled=${!this.draft.editable}
        aria-describedby="step-help"
        @change=${(event: Event) => this.change(field, (event.currentTarget as HTMLSelectElement).value)}>
        <option value="" .selected=${value === ""}>${this.t("default")} (10 %)</option>
        ${sliderSteps.map((step) => html`<option value=${String(step)} .selected=${value === String(step)}>${step} %</option>`)}
      </select>`;
  }
  private layoutSelect() {
    const value = this.draft.value("layout");
    return html`<label for="layout">${this.t("layout")}</label>
      <select id="layout" .value=${live(value)} ?disabled=${!this.draft.editable}
        aria-describedby="layout-help"
        @change=${(event: Event) => this.change("layout", (event.currentTarget as HTMLSelectElement).value)}>
        <option value="" .selected=${value === ""}>${this.t("default")} (${this.t("detailed")})</option>
        ${this.layoutOptions(value)}
      </select>`;
  }
  private layoutOptions(value: string) {
    return (["detailed", "inline", "windows", "windows_slats"] as const).map(
      (layout) =>
        html`<option value=${layout} .selected=${value === layout}>${this.t(layout)}</option>`,
    );
  }
  private blindEditor() {
    if (!this.draft.editable) return nothing;
    const rows = this.draft.blinds;
    const used = new Set(
      rows.flatMap((row) => (row.entities ?? [row]).map((item) => item.entity)),
    );
    const available = Object.keys(this.hass?.states ?? {})
      .filter((id) => id.startsWith("cover."))
      .sort();
    const coverLabel = (id: string) => {
      const state = this.hass?.states[id];
      const name =
        state &&
        (this.hass?.formatEntityName?.(state) ??
          state.attributes.friendly_name);
      return name && name !== id ? `${name} · ${id}` : id;
    };
    const list = (
      items: readonly BlindDraft[],
      parent?: number,
    ): ReturnType<typeof html>[] => {
      const change = (edit: BlindEdit) =>
        this.publish(this.draft.editBlind(edit, parent));
      return items.map((item, index) => {
        const group = item.entities;
        const name =
          item.name ||
          item.entity ||
          (group
            ? this.t("group", { count: group.length })
            : this.t("selectCover"));
        const edit = (field: "entity" | "name" | "layout") => (event: Event) =>
          change({
            kind: "set",
            index,
            field,
            value: (event.currentTarget as HTMLInputElement).value,
          });
        const current = item.entity ?? "";
        const options =
          current && !available.includes(current)
            ? [current, ...available]
            : available;
        return html`<div class="blind-entry" role="group" aria-label=${name}>
          <div class="blind-tools">
            <input type="text" class="blind-name" aria-label=${this.t(group ? "groupName" : "blindName")} placeholder=${this.t(group ? "groupName" : "blindName")}
              .value=${live(item.name ?? "")} @input=${edit("name")}>
            <button type="button" class="earlier" title=${this.t("moveUp")} aria-label=${this.t("moveUp")} ?disabled=${!index}
              @click=${() => change({ kind: "move", index, offset: -1 })}>↑</button>
            <button type="button" class="later" title=${this.t("moveDown")} aria-label=${this.t("moveDown")} ?disabled=${index === items.length - 1}
              @click=${() => change({ kind: "move", index, offset: 1 })}>↓</button>
            <button type="button" class="remove" title=${this.t("deleteItem")} aria-label=${this.t("deleteItem")}
              ?disabled=${items.length <= (parent === undefined ? 1 : 2)} @click=${() => change({ kind: "remove", index })}>×</button>
          </div>
          <div class="blind-fields">
          ${
            group
              ? html`<label class="expandable"><input type="checkbox" .checked=${live(item.expandable !== false)}
            @change=${(event: Event) => change({ kind: "expandable", index, value: (event.currentTarget as HTMLInputElement).checked })}>
            ${this.t("allowExpand")}</label>`
              : html`<select class="cover-id" aria-label=${this.t("selectCover")} @change=${edit("entity")}>
            <option value="" disabled .selected=${!current}>${this.t("selectCover")}</option>
            ${options.map((id) => html`<option value=${id} .selected=${current === id} ?disabled=${current !== id && used.has(id)}>${coverLabel(id)}</option>`)}
          </select>`
          }
            <select class="blind-layout" aria-label=${this.t("layout")} @change=${edit("layout")}>
              <option value="" .selected=${!item.layout}>${this.t("inheritedLayout")}</option>
              ${this.layoutOptions(item.layout ?? "")}
            </select>
          </div>
          ${
            group
              ? html`<div class="group-items">${list(group, index)}
              <button type="button" class="add-member" @click=${() => this.publish(this.draft.editBlind({ kind: "add" }, index))}>+ ${this.t("addMember")}</button>
            </div>`
              : nothing
          }
        </div>`;
      });
    };
    return html`<details class="blind-list" ?open=${this.draft.startedEmpty}>
      <summary>${this.t("blindList")} (${rows.length})</summary>
      <p>${this.t("chooseMembers")}</p>
      ${list(rows)}
      <div class="blind-tools">
        <button type="button" class="add-blind" @click=${() => this.publish(this.draft.editBlind({ kind: "add" }))}>+ ${this.t("addBlind")}</button>
        <button type="button" class="add-group" @click=${() => this.publish(this.draft.editBlind({ kind: "add", group: true }))}>+ ${this.t("addGroup")}</button>
      </div>
    </details>`;
  }
  private accentControl(
    name: string,
    value: string,
    layout: string,
    themeColor: string,
    index?: number,
  ) {
    const id = index === undefined ? "accent_color" : `accent_color-${index}`;
    const effective = value || this.draft.accent;
    const valid = /^#[0-9a-f]{6}$/i.test(effective);
    const windows = layout === "windows" || layout === "windows_slats";
    const followsTheme = effective === "auto" || (!valid && !windows);
    const darkMode = this.hass?.themes?.darkMode ?? this.darkPreference.matches;
    const fallback = darkMode ? "#88daca" : "#086b60";
    const color = valid ? effective : followsTheme ? themeColor : fallback;
    const update = (next: string) =>
      this.publish(this.draft.setAccent(next, index));
    return html`<div class="accent-row">
      ${index === undefined ? nothing : html`<label for=${id}>${name}</label>`}
      <div class="accent-inputs">
        <input type="color" ?data-theme=${followsTheme} aria-label=${name} .value=${live(color.toLowerCase())}
          @change=${(e: Event) => update((e.target as HTMLInputElement).value.toUpperCase())}>
        <input id=${id} type="text" spellcheck="false" .value=${live(value)}
          aria-label=${index === undefined ? name : nothing}
          placeholder=${this.t(index === undefined ? "default" : "inheritedColor")} aria-describedby="accent-help"
          @input=${(e: Event) => update((e.target as HTMLInputElement).value)}>
        <button type="button" ?disabled=${!value} @click=${() => update("")}>${this.t(index === undefined ? "default" : "inheritColor")}</button>
      </div>
    </div>`;
  }
  private accentEditor() {
    const primary = getComputedStyle(this)
      .getPropertyValue("--primary-color")
      .trim();
    const hex = primary.replace(
      /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i,
      "#$1$1$2$2$3$3",
    );
    const themeColor = /^#[0-9a-f]{6}$/i.test(hex) ? hex : "#03a9f4";
    const presets = [
      "#88DACA",
      "#03A9F4",
      "#96D5FF",
      "#FFB74D",
      "#B39DDB",
      "#B0BEC5",
      "#FF8A80",
      "auto",
    ];
    return html`<fieldset ?disabled=${!this.draft.editable}>
      <legend>${this.t("accent")}</legend>
      <p id="accent-help">${this.t("accentHelp")}</p>
      <div class="palette">${presets.map(
        (color) => html`
        <button type="button" title=${color === "auto" ? this.t("themeColor") : color}
          aria-label=${color === "auto" ? this.t("themeColor") : color}
          aria-pressed=${String(this.draft.accent.toLowerCase() === color.toLowerCase())}
          @click=${() => this.publish(this.draft.setAccent(color))}>
          ${color === "auto" ? this.t("themeColor") : html`<span style=${`background:${color}`}></span>`}
        </button>`,
      )}</div>
      ${this.accentControl(this.t("accent"), this.draft.accent, this.draft.value("layout"), themeColor)}
      <details><summary>${this.t("roomColors")}</summary>
        ${this.draft.rooms.map((room, i) => this.accentControl(room.name, room.color, room.layout, themeColor, i))}
      </details>
    </fieldset>`;
  }
  protected render() {
    return html`<p id="editor-help">${this.t("editorIntro")}</p>
      ${this.draft.error ? html`<p id="editor-error" class="error" role="alert">${noticeText(this.draft.error, this.hass?.language)}${!this.draft.editable ? ` ${this.t("invalidYaml")}` : ""}</p>` : nothing}
      ${this.blindEditor()}
      <div class="fields">
        ${this.layoutSelect()}
        ${this.select("show_buttons", "buttons")}${this.select("show_name", "names")}
        ${this.select("show_state", "states")}${this.select("show_values", "values")}
        ${this.select("show_status_messages", "statusMessages")}
        ${this.select("show_tilt", "showTilt")}
      </div>
      <p id="layout-help">${this.t("layoutHelp")}</p>
      ${this.accentEditor()}
      <fieldset><legend>${this.t("steps")}</legend>
        <p id="step-help">${this.t("stepHelp")}</p><div class="fields">
        ${this.stepSelect("position_step", "positionStep")}
        ${this.stepSelect("tilt_step", "tiltStep")}
      </div></fieldset>
      <fieldset><legend>${this.t("visual")}</legend>
        <p id="visual-help">${this.t("visualHelp")}</p><div class="fields">
        ${this.select("mode", "modeLabel", true)}
        ${(["min_angle", "max_angle"] as const).map(
          (field) => html`
          <label for=${field}>${this.t(field === "min_angle" ? "min" : "max")}</label>
          <input id=${field} type="text" inputmode="decimal" .value=${live(this.draft.value(field))}
            placeholder=${this.t("default")} ?disabled=${!this.draft.editable}
            aria-invalid=${this.draft.error ? "true" : "false"}
            aria-describedby=${`visual-help${this.draft.error ? " editor-error" : ""}`}
            @input=${(event: Event) => this.change(field, (event.currentTarget as HTMLInputElement).value)} />`,
        )}
        ${this.select("invert", "invert")}
      </div></fieldset>`;
  }
  static styles = css`
    .blind-list {padding:4px 12px 10px;border:1px solid var(--divider-color,#aaa);border-radius:12px;margin-bottom:16px}
    .blind-list summary {font-weight:600}
    .blind-entry {display:grid;grid-template-columns:minmax(0,1fr);gap:7px;border-top:1px solid var(--divider-color,#aaa);padding:10px 0}
    .blind-tools,.blind-fields,.expandable {display:flex;align-items:center;gap:6px;flex-wrap:wrap}
    .blind-tools .blind-name {flex:1;min-width:95px}
    .blind-tools button {font-size:15px}
    .blind-fields > * {flex:1 1 154px;min-width:0}
    .blind-fields .blind-layout {flex:1 1 148px}
    .expandable input {width:18px;height:18px;min-height:0;accent-color:var(--primary-color,#03a9f4)}
    .group-items {border-inline-start:2px solid var(--primary-color,#03a9f4);padding-inline-start:12px}
    .group-items .blind-entry:first-child {border-top:0;padding-top:0}
    .blind-list button:hover:not(:disabled) {border-color:var(--primary-color,#03a9f4)}
    .palette,.accent-inputs {display:flex;flex-wrap:wrap;gap:6px;align-items:center}
    .accent-row {margin-block:10px}
    .accent-inputs input[type=color] {width:44px;height:44px;padding:9px;cursor:pointer;border-radius:8px}
    .accent-inputs input[type=color]::-webkit-color-swatch-wrapper {padding:0}
    .accent-inputs input[type=color]::-webkit-color-swatch {border:0;border-radius:50%}
    .accent-inputs input[type=color]::-moz-color-swatch {border:0;border-radius:50%}
    input[data-theme]::-webkit-color-swatch {background:var(--primary-color,#03a9f4)!important}
    input[data-theme]::-moz-color-swatch {background:var(--primary-color,#03a9f4)!important}
    .accent-inputs input[type=text] {width:100px;flex:1}
    .accent-inputs input::placeholder {color:color-mix(in srgb,currentColor 72%,transparent);opacity:1}
    button {min-height:40px;min-width:40px;background:var(--secondary-background-color,#eee);border:1px solid var(--divider-color,#aaa);border-radius:8px;cursor:pointer;color:inherit}
    button[aria-pressed=true] {outline:2px solid currentColor}
    button:disabled {opacity:.55;cursor:default}
    .palette span {display:block;width:24px;height:24px;border-radius:50%;margin:auto}
    summary {cursor:pointer;padding:8px 0}
    :host { display:block; color:var(--primary-text-color, #212121); }
    p { font-size:14px; line-height:1.5; overflow-wrap:anywhere; }
    .fields { display:grid; grid-template-columns:minmax(0, 1fr) minmax(100px, 1fr); gap:12px; align-items:center; }
    label { overflow-wrap:anywhere; }
    select, input { box-sizing:border-box; width:100%; min-height:44px; font:inherit; color:inherit;
      background:var(--ha-card-background, var(--card-background-color, #fff)); border:1px solid var(--divider-color, #888); border-radius:4px; padding:8px; }
    input::placeholder { color:var(--secondary-text-color, #666); opacity:1; }
    fieldset { min-width:0; margin:20px 0 0; border:1px solid var(--divider-color, #888); }
    input:focus-visible, select:focus-visible { outline:2px solid currentColor; outline-offset:2px; }
    .error { color:var(--error-color, #db4437); }
    @media (max-width:400px) { .fields { grid-template-columns:minmax(0,1fr); gap:8px; } }
  `;
}
if (!customElements.get("advanced-blind-card-editor"))
  customElements.define("advanced-blind-card-editor", AdvancedBlindCardEditor);
