// Nothing Workers-only outside src/index.ts, so the core runs on any runtime
// Hono supports and tests run in Node.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, it } from "vitest";

const srcDir = join(import.meta.dirname, "..", "src");
const WORKERS_ONLY = [/from\s+["']cloudflare:/, /\bHTMLRewriter\b/, /\btimingSafeEqual\b/, /\bcaches\.default\b/];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

it("keeps Workers-only APIs out of the core", () => {
  for (const file of files(srcDir)) {
    const name = relative(srcDir, file);
    if (name === "index.ts") continue;
    const code = readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    for (const pattern of WORKERS_ONLY) expect(code, `${name} uses ${pattern}`).not.toMatch(pattern);
  }
});
