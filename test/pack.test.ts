import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("npm pack", () => {
  it("includes the build and leaves out tests and secrets", () => {
    const cwd = new URL("..", import.meta.url).pathname;
    const env = { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", npm_config_color: "false" };
    execFileSync("npm", ["run", "build"], { cwd, env, stdio: "ignore" });
    const out = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd,
      env,
      encoding: "utf8",
    });
    const parsed = JSON.parse(out) as { files: { path: string }[] }[];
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
