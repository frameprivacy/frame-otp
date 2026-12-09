import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("npm pack", () => {
  it("includes the build and leaves out tests and secrets", () => {
    const out = execFileSync("npm", ["pack", "--dry-run", "--json"], {
      encoding: "utf8",
      cwd: new URL("..", import.meta.url).pathname,
      env: { ...process.env, FORCE_COLOR: "1" },
    });
    // The build log can contain "[" inside color codes. The pack listing is the last JSON array.
    const clean = out.replace(/\u001b\[[0-9;]*m/g, "");
    const start = clean.lastIndexOf("\n[");
    const parsed = JSON.parse(start >= 0 ? clean.slice(start + 1) : clean) as { files: { path: string }[] }[];
    const paths = parsed[0]?.files.map((file) => file.path) ?? [];
    for (const needed of [
      "dist/index.js",
      "dist/index.cjs",
      "dist/index.d.ts",
      "dist/index.d.cts",
      "dist/aws.js",
      "dist/aws.cjs",
      "dist/aws.d.ts",
      "dist/aws.d.cts",
      "package.json",
      "README.md",
      "LICENSE",
    ])
      expect(paths).toContain(needed);
    const junk = paths.filter(
      (path) =>
        path.startsWith("test/") || path.includes(".env") || path.endsWith(".test.ts") || path.includes("node_modules"),
    );
    expect(junk).toEqual([]);
  });
});
