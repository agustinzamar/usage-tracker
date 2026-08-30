// Build the standalone executable, injecting the real package version so the
// compiled binary does not need to read package.json at runtime.
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

const result = await Bun.build({
  entrypoints: ["src/index.ts"],
  compile: {
    target: "bun-linux-x64",
    outfile: "bin/usage-tracker",
  },
  define: {
    "process.env.UT_VERSION": JSON.stringify(pkg.version),
  },
});

if (!result.success) {
  for (const entry of result.logs) console.error(entry.message);
  process.exit(1);
}
console.log(`built bin/usage-tracker v${pkg.version}`);
