#!/usr/bin/env node

/**
 * Generate a dependency-free, offline architecture map from the repository's
 * current API, component, pipeline, and Prisma schema sources.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputFile = path.join(repoRoot, "docs", "archify-map.html");
const scanRoots = [
  { path: "apps/web/app/api", kind: "API route" },
  { path: "apps/web/components", kind: "Web component" },
  { path: "packages/pipeline/src", kind: "Pipeline module" },
];
const ignoredDirectories = new Set([".git", ".next", "node_modules", "dist", "build", "coverage"]);
const sourceExtensions = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".css"]);

function walkSources(relativeRoot, kind) {
  const absoluteRoot = path.join(repoRoot, relativeRoot);
  const found = [];
  if (!fs.existsSync(absoluteRoot)) {
    console.warn(`[archify] scan root missing: ${relativeRoot}`);
    return found;
  }
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory()) {
        if (!ignoredDirectories.has(entry.name)) visit(path.join(directory, entry.name));
        continue;
      }
      if (!entry.isFile() || !sourceExtensions.has(path.extname(entry.name))) continue;
      const absolutePath = path.join(directory, entry.name);
      const relativePath = path.relative(repoRoot, absolutePath).split(path.sep).join("/");
      let content = "";
      try {
        content = fs.readFileSync(absolutePath, "utf8");
      } catch (error) {
        console.warn(`[archify] could not read ${relativePath}: ${error.message}`);
      }
      found.push({ path: relativePath, kind, content });
    }
  };
  visit(absoluteRoot);
  return found;
}

const sources = scanRoots.flatMap((root) => walkSources(root.path, root.kind));
const schemaPath = "packages/db/prisma/schema.prisma";
const schemaFullPath = path.join(repoRoot, schemaPath);
let schema = "";
try {
  schema = fs.readFileSync(schemaFullPath, "utf8");
  sources.push({ path: schemaPath, kind: "Prisma schema", content: schema });
} catch (error) {
  console.warn(`[archify] could not read ${schemaPath}: ${error.message}`);
}

const inventory = sources.map(({ path: filePath, kind, content }) => ({ path: filePath, kind, content }));
const findFiles = (patterns, limit = 8) => {
  const regexes = patterns.map((pattern) => new RegExp(pattern, "i"));
  const matches = inventory.filter((file) => regexes.some((regex) => regex.test(file.path) || regex.test(file.content)));
  return matches.slice(0, limit).map(({ path: filePath, kind }) => ({ path: filePath, kind }));
};
const models = [...schema.matchAll(/^\s*model\s+(\w+)\s*\{/gm)].map((match) => match[1]);
const knownEvidence = (paths) => paths.filter((filePath) => inventory.some((file) => file.path === filePath)).map((filePath) => ({
  path: filePath,
  kind: inventory.find((file) => file.path === filePath)?.kind ?? "Source",
}));
const mergeEvidence = (...groups) => {
  const unique = new Map(groups.flat().map((entry) => [entry.path, entry]));
  return [...unique.values()].slice(0, 10);
};

const nodes = [
  {
    id: "stage1",
    number: "01",
    phase: "STAGE 1 · INTAKE",
    title: "Browser audio extract + direct R2 upload",
    summary: "Extract audio locally first; a 15-second browser extraction timeout triggers the fallback path. Large source media goes from the browser directly to an R2 presigned URL.",
    detail: "The 15s timeout protects the intake flow from a stalled browser extractor. Presigned PUT keeps large media out of web-server RAM; only upload metadata/completion returns through the API. Preserve small-file fallback limits and never route 200+ MB raw media through server memory.",
    tags: ["Browser audio extraction", "15s timeout fallback", "Direct R2 presigned PUT", "No large server buffers"],
    group: "intake",
    evidence: mergeEvidence(
      knownEvidence(["apps/web/lib/audio-extract.ts", "apps/web/lib/upload.ts", "apps/web/app/api/sources/upload/presign/route.ts"]),
      findFiles(["audio-extract", "upload.*presign", "r2.*upload", "direct.*upload"]),
    ),
  },
  {
    id: "stage234",
    number: "02–04",
    phase: "STAGES 2–4 · TRANSFORM",
    title: "Speech → Burmese recap → voice",
    summary: "AssemblyAI STT feeds the Burmese Humanizer translation and Gemini recap/script path; Edge TTS renders Burmese narration with Nilar or Thiha.",
    detail: "Treat transcription, translation/humanization, recap/script generation, and speech synthesis as distinct steps with persisted job progress. Keep retry/error state truthful and do not move heavy media rendering into these server pipeline stages.",
    tags: ["AssemblyAI STT", "Burmese Humanizer", "Gemini recap/script", "Edge TTS · Nilar / Thiha"],
    group: "pipeline",
    evidence: mergeEvidence(
      knownEvidence(["packages/pipeline/src/runner.ts", "apps/web/components/StudioWizard.tsx", "apps/web/components/CastVoiceManager.tsx"]),
      findFiles(["humaniz", "assemblyai", "translat", "recap", "tts|voice"]),
    ),
  },
  {
    id: "stage4plus",
    number: "04+",
    phase: "STAGE 4+ · EDIT",
    title: "Action Bar + /editor Quick Timeline",
    summary: "Action Bar hands the job into the quick editor. SRT cues can be reviewed, timed, styled, and exported with kinetic captions; original audio stays at 0% mute, TTS at 100%, and BGM remains independently audible.",
    detail: "The editor's cue-relative preview and browser export share caption timing and motion. Keep original audio gain, narration gain, and BGM gain independent. Do not add role=tab controls to LookEditor for motion or other new options.",
    tags: ["Action Bar handoff", "/editor Quick Timeline", "SRT preview/export", "Original 0% · TTS 100% · BGM on", "Kinetic captions"],
    group: "editor",
    evidence: mergeEvidence(
      knownEvidence(["apps/web/components/editor/QuickTimelineEditor.tsx", "apps/web/components/PipelineProgressPanel.tsx", "apps/web/app/editor/page.tsx"]),
      findFiles(["QuickTimelineEditor", "PipelineProgressPanel", "action.*bar", "text-animations"]),
    ),
  },
  {
    id: "stage5",
    number: "05",
    phase: "STAGE 5 · CLIENT RENDER",
    title: "Three-path render ladder",
    summary: "Browser-first WebCodecs render, browser ffmpeg.wasm path when needed, then a guarded server fallback when enabled. Verified outputs persist to R2; 512 MB Render defaults keep server FFmpeg disabled.",
    detail: "Preserve the direct FFmpeg sidechain-audio bypass to WASM, the separate engine switcher and Retry Render control, exact failure diagnostics, and the >50 MB local-video server fallback upload guard. Large renders must not consume server RAM; persisted render output belongs in R2.",
    tags: ["WebCodecs", "ffmpeg.wasm", "Guarded server fallback", "R2 output + completion", "INLINE_QUEUE=true · server FFmpeg=false"],
    group: "render",
    evidence: mergeEvidence(
      knownEvidence(["apps/web/lib/render/ladder.ts", "apps/web/lib/render/browser-hw.ts", "apps/web/lib/render/browser-wasm.ts", "apps/web/lib/render/ffmpeg-wasm.ts"]),
      findFiles(["render/ladder", "browser-hw", "browser-wasm", "ffmpeg-wasm", "browser-render/(presign|complete)"]),
    ),
  },
  {
    id: "r2",
    number: "R2",
    phase: "PERSISTENCE · STORAGE",
    title: "Cloudflare R2 stays the media source of truth",
    summary: "Presigned browser uploads, source objects, and completed render artifacts persist in R2—not local ephemeral disk or server-memory buffers.",
    detail: "Keep the existing R2 object lifecycle, direct upload signatures, and browser-render presign/complete flow. Do not add secrets or private signed URLs to this generated offline map.",
    tags: ["Direct signed upload", "Source + render objects", "No ephemeral-only persistence"],
    group: "storage",
    evidence: mergeEvidence(
      knownEvidence(["apps/web/app/api/sources/upload/presign/route.ts", "packages/db/prisma/schema.prisma"]),
      findFiles(["r2", "presign", "browser-render/(presign|complete)"]),
    ),
  },
];

const inventoryForHtml = inventory.map(({ path: filePath, kind }) => ({ path: filePath, kind }));
const data = JSON.stringify({ nodes, inventory: inventoryForHtml, models }).replace(/</g, "\\u003c");
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Alice Recap · Archify Architecture Map</title>
<style>
:root{color-scheme:dark;--bg:#080b12;--panel:#101722;--panel2:#131e2b;--line:#243448;--muted:#9aabc0;--text:#edf5ff;--cyan:#57d5e8;--gold:#f4c96a;--violet:#bd9cff;--green:#7be0ad;--red:#ff947e;font:15px/1.55 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}*{box-sizing:border-box}body{margin:0;background:radial-gradient(ellipse at 72% -10%,#18314a 0,transparent 42%),linear-gradient(135deg,#080b12,#0a1019 55%,#09121a);color:var(--text);min-height:100vh}button,input{font:inherit}.shell{max-width:1440px;margin:auto;padding:28px clamp(16px,4vw,56px) 52px}.topbar{display:flex;justify-content:space-between;align-items:center;gap:16px;border-bottom:1px solid var(--line);padding:0 0 22px}.brand{color:var(--cyan);font:700 12px/1 ui-monospace,SFMono-Regular,monospace;letter-spacing:.2em;text-transform:uppercase}.status{border:1px solid #2c604d;color:var(--green);background:#10231e;padding:6px 10px;border-radius:999px;font:700 10px ui-monospace,monospace;letter-spacing:.12em}.hero{padding:40px 0 28px}.eyebrow{color:var(--gold);font:700 11px ui-monospace,monospace;letter-spacing:.16em;text-transform:uppercase}.hero h1{font-size:clamp(32px,5vw,60px);line-height:1.02;letter-spacing:-.055em;margin:12px 0 16px;max-width:850px}.hero p{color:var(--muted);max-width:780px;margin:0;font-size:16px}.stats{display:flex;flex-wrap:wrap;gap:10px;margin-top:24px}.stat{padding:9px 12px;border:1px solid var(--line);border-radius:10px;background:#0d1520;color:#b7c7db;font:12px ui-monospace,monospace}.stat b{color:var(--text)}.toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:12px 0 22px}.search{flex:1 1 260px;min-width:200px;background:#0c141e;border:1px solid #2a3b4e;color:var(--text);border-radius:10px;padding:10px 13px;outline:none}.search:focus{border-color:var(--cyan);box-shadow:0 0 0 3px #57d5e81b}.filter{border:1px solid var(--line);background:#101925;color:#aebed0;border-radius:999px;padding:8px 12px;cursor:pointer}.filter[aria-pressed=true]{color:#061015;background:var(--cyan);border-color:var(--cyan);font-weight:750}.hint{color:#7e91a8;font-size:11px;margin-left:auto}.graph{position:relative;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));grid-template-areas:"stage1 stage234" "stage4 stage5" ". r2";gap:20px;align-items:stretch;isolation:isolate}#nodes{display:contents}.flow-lines{position:absolute;inset:0;width:100%;height:100%;overflow:visible;z-index:-1;pointer-events:none}.flow-lines path{fill:none;stroke:#4c9cae;stroke-width:2;stroke-dasharray:6 7;opacity:.62;animation:flow 18s linear infinite}.flow-lines path.alt{stroke:#b9a3f4;opacity:.38}@keyframes flow{to{stroke-dashoffset:-260}}.node{position:relative;min-width:0;border:1px solid #2a3d51;border-radius:18px;background:linear-gradient(145deg,#121d2aeb,#0c131deb);box-shadow:0 16px 52px #0005;padding:22px;cursor:pointer;transition:transform .18s,border-color .18s,box-shadow .18s}.node:hover,.node:focus-visible{transform:translateY(-3px);border-color:#60cfe0;box-shadow:0 18px 55px #0007,0 0 0 1px #60cfe033;outline:none}.node[data-area=stage1]{grid-area:stage1}.node[data-area=stage234]{grid-area:stage234}.node[data-area=stage4plus]{grid-area:stage4}.node[data-area=stage5]{grid-area:stage5}.node[data-area=r2]{grid-area:r2;border-color:#315948;background:linear-gradient(145deg,#10241f,#0b1517)}.node-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}.node-index{color:var(--cyan);font:700 11px ui-monospace,monospace;letter-spacing:.14em}.node[data-area=stage234] .node-index,.node[data-area=stage4plus] .node-index{color:var(--violet)}.node[data-area=stage5] .node-index{color:var(--gold)}.node[data-area=r2] .node-index{color:var(--green)}.phase{font:700 9px ui-monospace,monospace;letter-spacing:.12em;color:#8399b2;text-align:right}.node h2{font-size:clamp(17px,2vw,22px);line-height:1.18;letter-spacing:-.025em;margin:14px 0 9px}.node p{color:#acbbcd;font-size:13px;margin:0}.tags{display:flex;gap:6px;flex-wrap:wrap;margin-top:15px}.tag{border:1px solid #31445a;background:#172332;color:#c7d4e4;border-radius:6px;padding:4px 7px;font-size:10px}.node[data-area=r2] .tag{border-color:#315543;color:#b9e6ce}.evidence{display:none;border-top:1px solid var(--line);margin-top:16px;padding-top:12px}.node.expanded .evidence{display:block}.evidence-title{font:700 9px ui-monospace,monospace;color:var(--gold);letter-spacing:.13em;text-transform:uppercase;margin-bottom:6px}.evidence a{display:block;text-decoration:none;color:#83cfe0;font:11px/1.6 ui-monospace,monospace;overflow-wrap:anywhere}.evidence a:hover{text-decoration:underline;color:#cbf6ff}.source-count{color:#667e98;font:10px ui-monospace,monospace;margin-top:12px}.inspector{margin-top:34px;border-top:1px solid var(--line);padding-top:22px}.inspector-head{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap}.inspector h2{font-size:18px;margin:0}.inspector small{color:var(--muted)}.inventory{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:6px;margin-top:14px;max-height:290px;overflow:auto;padding-right:8px}.file{border:1px solid #1b2b3d;background:#0d151e;color:#a7b8ca;padding:7px 9px;border-radius:7px;font:10px/1.4 ui-monospace,monospace;overflow-wrap:anywhere}.file em{display:block;color:#617890;font-style:normal;font-size:9px}.model-list{margin-top:14px;color:#8297ad;font:11px ui-monospace,monospace}.model{display:inline-block;margin:5px 4px 0 0;padding:4px 8px;border-radius:999px;border:1px solid #23384d;color:#b4c5d9}.foot{margin-top:30px;color:#72869d;font-size:11px;display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}.empty{color:var(--muted);padding:18px}.no-results{display:none;color:var(--gold);font-size:12px;margin:8px 0}.no-results.show{display:block}html{scroll-behavior:smooth}@media(max-width:740px){.shell{padding-top:18px}.topbar{align-items:flex-start}.hero{padding-top:30px}.graph{grid-template-columns:minmax(0,1fr);grid-template-areas:"stage1" "stage234" "stage4" "stage5" "r2";gap:14px}.node{padding:18px}.hint{width:100%;margin-left:0}.flow-lines{opacity:.6}}@media(prefers-reduced-motion:reduce){*,*::before,*::after{scroll-behavior:auto!important;animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important}}
</style>
</head>
<body>
<div class="shell">
  <header class="topbar"><div class="brand">Alice Recap / System Map</div><div class="status">BROWSER-FIRST · R2 PERSISTED</div></header>
  <section class="hero"><div class="eyebrow">Archify · Live source inventory</div><h1>From raw media to a Burmese recap.</h1><p>Interactive architecture and pipeline map generated by scanning API routes, UI components, pipeline modules, and the Prisma schema. Select a node for source evidence; use search to trace a feature across the repository. This page is self-contained and works offline.</p><div class="stats" id="stats"></div></section>
  <div class="toolbar" role="search"><input class="search" id="search" type="search" placeholder="Search stages, components, APIs, or schema…" aria-label="Search architecture map"><button class="filter" data-filter="all" aria-pressed="true">All flows</button><button class="filter" data-filter="render" aria-pressed="false">Render + storage</button><button class="filter" data-filter="pipeline" aria-pressed="false">Intake + pipeline + editor</button><span class="hint">Click a card to inspect source evidence ↓</span></div>
  <div class="no-results" id="no-results">No matching flow or source. Try a shorter search phrase.</div>
  <main class="graph" id="graph" aria-label="Alice Recap data flow">
    <svg class="flow-lines" id="flow-lines" aria-hidden="true"><defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#4c9cae"/></marker></defs></svg>
    <div id="nodes"></div>
  </main>
  <section class="inspector"><div class="inspector-head"><h2>Scanned repository surface</h2><small id="inventory-label"></small></div><div class="inventory" id="inventory"></div><div class="model-list" id="models"></div></section>
  <footer class="foot"><span>Generated locally · no runtime dependency · no external assets</span><span>Architecture facts are documented in AGENTS.md</span></footer>
</div>
<script>
const ARCHIFY = ${data};
const graph = document.getElementById("graph");
const nodeContainer = document.getElementById("nodes");
const svg = document.getElementById("flow-lines");
const search = document.getElementById("search");
const esc = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const areaById = { stage1: "stage1", stage234: "stage234", stage4plus: "stage4plus", stage5: "stage5", r2: "r2" };
const routeOrder = ["stage1", "stage234", "stage4plus", "stage5", "r2"];
function renderNodes() {
  nodeContainer.innerHTML = ARCHIFY.nodes.map((node) => {
    const evidence = node.evidence.length
      ? node.evidence.map((file) => '<a href="#" data-source="' + esc(file.path) + '" title="' + esc(file.kind) + '">' + esc(file.path) + '</a>').join("")
      : '<span class="empty">No matching source file found in the scanned directories.</span>';
    const tags = node.tags.map((tag) => '<span class="tag">' + esc(tag) + '</span>').join("");
    return '<article class="node" tabindex="0" role="button" aria-expanded="false" data-id="' + esc(node.id) + '" data-area="' + areaById[node.id] + '" data-group="' + esc(node.group) + '" data-search="' + esc([node.phase,node.title,node.summary,node.detail,...node.tags,...node.evidence.map((file) => file.path)].join(" ").toLowerCase()) + '"><div class="node-head"><span class="node-index">' + esc(node.number) + '</span><span class="phase">' + esc(node.phase) + '</span></div><h2>' + esc(node.title) + '</h2><p>' + esc(node.summary) + '</p><div class="tags">' + tags + '</div><div class="source-count">' + node.evidence.length + ' source references · click to expand</div><div class="evidence"><div class="evidence-title">Implementation evidence · ' + esc(node.detail) + '</div>' + evidence + '</div></article>';
  }).join("");
}
function drawEdges() {
  const defs = svg.querySelector("defs");
  svg.replaceChildren(defs);
  const graphRect = graph.getBoundingClientRect();
  svg.setAttribute("viewBox", '0 0 ' + Math.max(1, graph.clientWidth) + ' ' + Math.max(1, graph.clientHeight));
  for (let index = 0; index < routeOrder.length - 1; index += 1) {
    const from = graph.querySelector('[data-id="' + routeOrder[index] + '"]');
    const to = graph.querySelector('[data-id="' + routeOrder[index + 1] + '"]');
    if (!from || !to || from.hidden || to.hidden) continue;
    const a = from.getBoundingClientRect();
    const b = to.getBoundingClientRect();
    const x1 = a.left + a.width / 2 - graphRect.left;
    const y1 = a.bottom - graphRect.top;
    const x2 = b.left + b.width / 2 - graphRect.left;
    const y2 = b.top - graphRect.top;
    const curve = Math.max(28, Math.abs(y2 - y1) * .42);
    const pathEl = document.createElementNS("http://www.w3.org/2000/svg", "path");
    pathEl.setAttribute("d", 'M ' + x1 + ' ' + y1 + ' C ' + x1 + ' ' + (y1 + curve) + ', ' + x2 + ' ' + (y2 - curve) + ', ' + x2 + ' ' + y2);
    pathEl.setAttribute("marker-end", "url(#arrow)");
    if (index === 2) pathEl.setAttribute("class", "alt");
    svg.append(pathEl);
  }
}
function updateSearch() {
  const query = search.value.trim().toLowerCase();
  const selected = document.querySelector('.filter[aria-pressed="true"]')?.dataset.filter ?? "all";
  let shown = 0;
  for (const card of graph.querySelectorAll(".node")) {
    const group = card.dataset.group;
    const groupMatches = selected === "all" || (selected === "render" ? ["render", "storage"].includes(group) : ["intake", "pipeline", "editor"].includes(group));
    const matches = groupMatches && (!query || card.dataset.search.includes(query));
    card.hidden = !matches;
    if (matches) shown += 1;
  }
  document.getElementById("no-results").classList.toggle("show", shown === 0);
  requestAnimationFrame(drawEdges);
}
function toggleCard(card) {
  const expanded = card.classList.toggle("expanded");
  card.setAttribute("aria-expanded", String(expanded));
  requestAnimationFrame(drawEdges);
}
renderNodes();
const countByKind = ARCHIFY.inventory.reduce((counts, file) => { counts[file.kind] = (counts[file.kind] || 0) + 1; return counts; }, {});
document.getElementById("stats").innerHTML = '<div class="stat"><b>' + ARCHIFY.nodes.length + '</b> flow nodes</div><div class="stat"><b>' + ARCHIFY.inventory.length + '</b> scanned source files</div><div class="stat"><b>' + (countByKind["API route"] || 0) + '</b> API routes</div><div class="stat"><b>' + (countByKind["Web component"] || 0) + '</b> UI components</div><div class="stat"><b>' + ARCHIFY.models.length + '</b> Prisma models</div>';
document.getElementById("inventory-label").textContent = ARCHIFY.inventory.length + ' source paths · filter with the search above';
document.getElementById("inventory").innerHTML = ARCHIFY.inventory.map((file) => '<div class="file" data-file-search="' + esc((file.path + " " + file.kind).toLowerCase()) + '"><em>' + esc(file.kind) + '</em>' + esc(file.path) + '</div>').join("") || '<div class="empty">No sources discovered.</div>';
document.getElementById("models").innerHTML = ARCHIFY.models.length ? 'Prisma models: ' + ARCHIFY.models.map((model) => '<span class="model">' + esc(model) + '</span>').join("") : 'Prisma model scan returned no models.';
nodeContainer.addEventListener("click", (event) => {
  if (event.target.closest("a[data-source]")) { event.preventDefault(); return; }
  const card = event.target.closest(".node");
  if (card) toggleCard(card);
});
nodeContainer.addEventListener("keydown", (event) => {
  const card = event.target.closest(".node");
  if (card && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); toggleCard(card); }
});
search.addEventListener("input", () => {
  updateSearch();
  const query = search.value.trim().toLowerCase();
  for (const file of document.querySelectorAll(".file")) file.hidden = Boolean(query) && !file.dataset.fileSearch.includes(query);
});
document.querySelectorAll(".filter").forEach((button) => button.addEventListener("click", () => {
  document.querySelectorAll(".filter").forEach((filter) => filter.setAttribute("aria-pressed", String(filter === button)));
  updateSearch();
}));
window.addEventListener("resize", () => requestAnimationFrame(drawEdges));
if ("ResizeObserver" in window) new ResizeObserver(() => requestAnimationFrame(drawEdges)).observe(graph);
requestAnimationFrame(drawEdges);
</script>
</body>
</html>
`;

fs.mkdirSync(path.dirname(outputFile), { recursive: true });
fs.writeFileSync(outputFile, html, "utf8");
console.log(`[archify] scanned ${inventory.length} source files across ${scanRoots.length} source roots and the Prisma schema`);
console.log(`[archify] wrote ${path.relative(repoRoot, outputFile)} (${Buffer.byteLength(html)} bytes)`);
