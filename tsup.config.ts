import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", aws: "src/aws.ts" },
  format: ["esm", "cjs"],
  dts: { compilerOptions: { ignoreDeprecations: "6.0" } },
  sourcemap: true,
  clean: true,
  target: "node22",
  platform: "node",
  treeshake: true,
  splitting: true,
  external: ["@aws-sdk/client-pinpoint-sms-voice-v2"],
});
