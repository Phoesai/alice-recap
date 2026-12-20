import fs from "node:fs";
import path from "node:path";

const ROOTS = ["apps/web/.next/static", "packages", "apps"];
const EXCLUDE_DIRS = new Set(["tests", "node_modules", ".git", ".turbo", "dist", "cache"]);
const SECRET_PATTERN =
  /(sk-[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|gsk_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|\b[0-9]{8,10}:[A-Za-z0-9_-]{35}\b)/;
const TEXT_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".css", ".html", ".txt", ".md"]);

const findings = [];

function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (EXCLUDE_DIRS.has(entry.name)) continue;
      if (entry.name === ".next" && !dir.endsWith("apps/web") && !dir.endsWith("apps\\web")) continue;
      if (dir.endsWith(".next") && entry.name !== "static") continue;
      walk(path.join(dir, entry.name));
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (!TEXT_EXTS.has(ext)) continue;
      const full = path.join(dir, entry.name);
      const raw = fs.readFileSync(full, "utf8");
      const lines = raw.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const m = SECRET_PATTERN.exec(lines[i] ?? "");
        if (m) {
          findings.push({ file: full, line: i + 1, match: `${m[0].slice(0, 8)}...` });
        }
      }
    }
  }
}

for (const root of ROOTS) {
  walk(root);
}

if (findings.length > 0) {
  for (const f of findings) {
    console.error(`Potential secret in ${f.file}:${f.line} (${f.match})`);
  }
  process.exit(1);
}

console.log("0 secrets found in build & source");
