import "./style.css";
import { type Cutoff, type Scores, type Sifted, BINS, PASSED, TOO_SMALL, column, histogram, sift } from "./filter";
import { type Parcels, ParcelMap } from "./map";
import { type Screen, type View, PLACES, SIZES, VIEWS } from "./views";

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;
const num = (n: number): string => Math.round(n).toLocaleString("en-US");

let scores: Scores;
let map: ParcelMap;
let mapReady = false;
let view: View = VIEWS[0];
let minAcres = 20;
let cutoffs: Cutoff[] = [];
let now: Sifted;
let picked: number | null = null;
let queued = false;

const defaults = (v: View): Cutoff[] => v.screens.map((s, k) => ({ group: s.group, percent: v.presets[1].percents[k] }));

/** Draw the whole panel. Only runs when the tab changes; sliders go through update(). */
function drawPanel(): void {
  $("#panel").innerHTML = `
    <header>
      <p class="brand"><strong>cogsieve</strong> <a href="https://github.com/ahotimski00/cogsieve">Code on GitHub</a></p>
      <div class="switch" role="group" aria-label="Demo">
        ${VIEWS.map((v) => `<button type="button" data-view="${v.id}" aria-pressed="${v === view}">${v.tab}</button>`).join("")}
      </div>
      <h1>${view.title}</h1>
      <p>${view.intro}</p>
    </header>
    <p class="result" role="status"><strong id="total"></strong> <span id="total-text"></span></p>
    <ol class="funnel">
      ${["", ...view.screens.map((s) => s.step)].map((step, k) => `
        <li><span class="step" id="step-${k}">${step}</span><span class="count" id="count-${k}"></span>
          <span class="track"><i class="before" id="before-${k}"></i><i class="after" id="after-${k}"></i></span></li>`).join("")}
    </ol>
    <div class="row">
      <span id="preset-label">Cutoffs</span>
      <div class="switch small" role="group" aria-labelledby="preset-label">
        ${view.presets.map((p, i) => `<button type="button" data-preset="${i}">${p.label}</button>`).join("")}
      </div>
    </div>
    ${view.screens.map((s, k) => `
      <div class="screen">
        <label for="cut-${k}">${s.name}: at least <output id="out-${k}" for="cut-${k}"></output> of the parcel</label>
        <p class="hint" id="hint-${k}">${s.hint}</p>
        <svg class="hist" id="hist-${k}" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
          <defs><clipPath id="clip-${k}"><rect id="cliprect-${k}" y="0" height="40" /></clipPath></defs>
          <path id="bars-${k}" class="out" /><path id="bars-in-${k}" class="in" clip-path="url(#clip-${k})" />
        </svg>
        <input type="range" id="cut-${k}" data-k="${k}" min="${s.min}" max="100" step="1" aria-describedby="hint-${k}" />
      </div>`).join("")}
    <div class="row">
      <span id="size-label">Smallest parcel</span>
      <div class="switch small" role="group" aria-labelledby="size-label">
        ${SIZES.map((a) => `<button type="button" data-size="${a}">${a} acres</button>`).join("")}
      </div>
    </div>
    <h2>Largest matches</h2>
    <ul id="largest"></ul>
    <details>
      <summary>What am I looking at?</summary>
      <p>The shapes on the map are ${num(scores.acres.length)} taxable parcels of 10 acres or more. cogsieve, a Python library, measured how much of each one falls in each map class. A pixel cut by the parcel edge counts only for the part inside.</p>
      <p>Those shares were worked out ahead of time. Your browser only compares them with the cutoffs, so the counts match the library's.</p>
      <p>The small bars above each slider show how many parcels have each share. Their heights use a square root scale so short bars stay visible.</p>
      <p>This shows how the library works. It is not a siting study: it ignores zoning, protected land, power lines and price. Parcel outlines are simplified and are not a legal record.</p>
      <p>Data: parcels from SanGIS; land cover from USGS LCMAP, 2021; slope from USGS 3DEP; burn severity from MTBS, 2007. Built by Al Hotimski.</p>
    </details>`;
  $("#legend").innerHTML = (["passed", "near", "failed"] as const)
    .map((k) => `<li><i class="${k}"></i>${view.legend[k]}</li>`).join("");
}

/** Bars as one path, in a 100 by 40 box. */
function barPath(bins: number[]): string {
  const top = Math.sqrt(Math.max(1, ...bins));
  const w = 100 / BINS;
  return bins
    .map((n, i) => (n ? `M${i * w + 0.4} 40V${(40 - Math.max(1.5, (Math.sqrt(n) / top) * 40)).toFixed(1)}h${w - 0.8}V40z` : ""))
    .join("");
}

function update(): void {
  queued = false;
  now = sift(scores, minAcres, cutoffs);
  if (mapReady) map.show(now.status);

  const passed = now.counts[now.counts.length - 1];
  $("#total").textContent = num(passed);
  $("#total-text").textContent = `${passed === 1 ? "parcel" : "parcels"} ${view.result}, ${num(now.acres)} acres in all`;
  $("#step-0").textContent = `Parcels of ${minAcres} acres or more`;
  now.counts.forEach((n, k) => {
    $(`#count-${k}`).textContent = num(n);
    $(`#after-${k}`).style.width = `${(n / now.counts[0]) * 100}%`;
    $(`#before-${k}`).style.width = `${((now.counts[k - 1] ?? n) / now.counts[0]) * 100}%`;
  });
  cutoffs.forEach((c, k) => {
    $(`#out-${k}`).textContent = `${c.percent}%`;
    const input = $<HTMLInputElement>(`#cut-${k}`);
    input.value = String(c.percent);
    input.setAttribute("aria-valuetext", `${c.percent}%`);
    const path = barPath(histogram(scores, minAcres, cutoffs, k));
    $(`#bars-${k}`).setAttribute("d", path);
    $(`#bars-in-${k}`).setAttribute("d", path);
    // At 100% keep a sliver lit: parcels that are entirely in the class still pass.
    const x = Math.min(c.percent, 99);
    $(`#cliprect-${k}`).setAttribute("x", String(x));
    $(`#cliprect-${k}`).setAttribute("width", String(100 - x));
  });
  document.querySelectorAll<HTMLButtonElement>("[data-preset]").forEach((b) => {
    const p = view.presets[Number(b.dataset.preset)].percents;
    b.setAttribute("aria-pressed", String(p.every((v, k) => v === cutoffs[k].percent)));
  });
  document.querySelectorAll<HTMLButtonElement>("[data-size]").forEach((b) => {
    b.setAttribute("aria-pressed", String(Number(b.dataset.size) === minAcres));
  });
  drawLargest();
  drawCard();
}

/** Run at most one update per frame while a slider is moving. */
function queue(): void {
  if (queued) return;
  queued = true;
  requestAnimationFrame(update);
}

const place = (id: number): string => PLACES[scores.place[id]] ?? scores.place[id];

function drawLargest(): void {
  const top: number[] = [];
  for (let i = 0; i < now.status.length; i++) {
    if (now.status[i] !== PASSED) continue;
    if (top.length === 5 && scores.acres[i] <= scores.acres[top[4]]) continue;
    top.push(i);
    top.sort((a, b) => scores.acres[b] - scores.acres[a]);
    top.length = Math.min(top.length, 5);
  }
  $("#largest").innerHTML = top.length
    ? top.map((i) => `<li><button type="button" data-parcel="${i}"><span>${place(i)}, ${scores.apn[i]}</span><span>${num(scores.acres[i] / 100)} acres</span></button></li>`).join("")
    : `<li class="empty">Nothing passes. Lower a cutoff or pick a smaller size.</li>`;
}

function verdict(id: number): string {
  if (now.status[id] === TOO_SMALL) return `Smaller than ${minAcres} acres, so it is left out.`;
  for (const [k, c] of cutoffs.entries()) {
    const share = column(scores, `${c.group}_pass`)[id];
    if (share < c.percent * 10) return `Drops out: ${Math.floor(share / 10)}% ${view.screens[k].verb}. The cutoff is ${c.percent}%.`;
  }
  return cutoffs.length > 1 ? "Passes both cutoffs." : "Passes the cutoff.";
}

function shares(id: number, s: Screen): string {
  const rows = s.classes
    .map(([col, label], i) => ({ label, i, share: column(scores, `${s.group}_${col}`)[id] / 10 }))
    .filter((r) => r.share >= 0.5);
  // In every list, the first two classes are the ones that count toward the cutoff.
  return `<h3>${s.cardTitle}</h3><dl>${rows
    .map((r) => `<div class="${r.i < 2 ? "good" : ""}"><dt>${r.label}</dt><dd>${Math.round(r.share)}%</dd><i style="width:${r.share}%"></i></div>`)
    .join("")}</dl>`;
}

function drawCard(): void {
  const card = $("#card");
  card.hidden = picked === null;
  if (picked === null) return;
  const id = picked;
  card.innerHTML = `
    <button type="button" id="close" aria-label="Close parcel details">&times;</button>
    <h2>${num(scores.acres[id] / 100)} acres, ${place(id)}</h2>
    <p class="hint">Parcel ${scores.apn[id]}</p>
    <p class="${now.status[id] === PASSED ? "yes" : "no"}">${verdict(id)}</p>
    ${view.screens.map((s) => shares(id, s)).join("")}`;
}

function pick(id: number | null): void {
  picked = id;
  map.select(id);
  drawCard();
}

function setView(v: View): void {
  view = v;
  cutoffs = defaults(v);
  drawPanel();
  update();
}

function listen(): void {
  $("#panel").addEventListener("input", (e) => {
    const input = e.target as HTMLInputElement;
    if (input.dataset.k === undefined) return;
    cutoffs[Number(input.dataset.k)].percent = Number(input.value);
    queue();
  });
  $("#panel").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (!b) return;
    const { view: v, preset, size, parcel } = b.dataset;
    if (v) {
      setView(VIEWS.find((x) => x.id === v)!);
      $(`[data-view="${v}"]`).focus();
    } else if (preset) {
      cutoffs.forEach((c, k) => (c.percent = view.presets[Number(preset)].percents[k]));
      update();
    } else if (size) {
      minAcres = Number(size);
      update();
    } else if (parcel && mapReady) {
      pick(Number(parcel));
      map.zoomTo(Number(parcel));
    }
  });
  $("#card").addEventListener("click", (e) => {
    if ((e.target as HTMLElement).id === "close") pick(null);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && picked !== null) pick(null);
  });
}

async function load<T>(name: string): Promise<T> {
  const res = await fetch(`data/${name}`);
  if (!res.ok) throw new Error(`${name}: ${res.status}`);
  return res.json() as Promise<T>;
}

async function start(): Promise<void> {
  const parcelsLoading = load<Parcels>("parcels.json");
  scores = await load<Scores>("scores.json");
  setView(VIEWS[0]);
  listen();
  map = new ParcelMap($("#map"), await parcelsLoading, pick, () => {
    mapReady = true;
    map.show(now.status);
  });
}

start().catch((err: unknown) => {
  console.error(err);
  $("#panel").innerHTML = `<p role="alert">The parcel data did not load. Check your connection and reload the page.</p>`;
});
