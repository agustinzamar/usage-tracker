// Build the standalone executable, injecting the real package version so the
// compiled binary does not need to read package.json at runtime.
//
// Usage:
//   bun run build                          # local default: bin/usage-tracker (bun-linux-x64)
//   bun run build -- --target bun-darwin-arm64 --outfile bin/usage-tracker-darwin-arm64
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

// ── CLI args ──────────────────────────────────────────────────────────────
// Everything after the bare `--` separator (or positional args after the script)
// is treated as flags. Bun passes `--` args to the script at process.argv.
const args = process.argv.slice(2);

function getArg(name) {
  const flag = `--${name}=`;
  const idx = args.find((a) => a.startsWith(flag));
  if (idx !== undefined) return idx.slice(flag.length);
  // Also support --name value (space-separated)
  const spaced = args.indexOf(`--${name}`);
  if (spaced !== -1 && spaced + 1 < args.length) return args[spaced + 1];
  return undefined;
}

const target = getArg("target") ?? "bun-linux-x64";
const outfile = getArg("outfile") ?? "bin/usage-tracker";

// ── Build ──────────────────────────────────────────────────────────────────
const result = await Bun.build({
  entrypoints: ["src/index.ts"],
  compile: {
    target,
    outfile,
  },
  define: {
    "process.env.UT_VERSION": JSON.stringify(pkg.version),
  },
});

if (!result.success) {
  for (const entry of result.logs) console.error(entry.message);
  process.exit(1);
}
console.log(`built ${outfile} v${pkg.version} (${target})`);
