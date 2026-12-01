// Bundles the runner into one ESM file for the workspace image.
// The Agent SDK stays external: it ships a platform-specific native binary and is
// installed inside the image (linux/<arch>) at the exact version recorded in dist/sdk-version.txt.
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";

// The SDK does not export ./package.json; read it through the workspace symlink instead.
const sdkPkg = JSON.parse(readFileSync(new URL("./node_modules/@anthropic-ai/claude-agent-sdk/package.json", import.meta.url), "utf8"));

await build({
  entryPoints: ["src/index.ts"],
  outfile: "dist/index.js",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  conditions: ["source"],
  external: ["@anthropic-ai/claude-agent-sdk"],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  sourcemap: "inline",
  logLevel: "warning",
});
writeFileSync("dist/sdk-version.txt", sdkPkg.version + "\n");
console.log(`runner bundled (agent sdk ${sdkPkg.version})`);
