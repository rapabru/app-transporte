// The checks of .github/workflows/ci.yml on this computer, for when GitHub does not run them.
//
//   npm run ci              the last commit
//   npm run ci -- main      another branch or commit
//
// Works on a fresh clone in a temporary folder, as GitHub does: what is not committed is left out, and without
// the real feeds the build uses the sample ones. Plain JavaScript because nothing is installed there yet.

import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const sha = git("rev-parse", "--verify", `${process.argv[2] ?? "HEAD"}^{commit}`);
const clone = join(mkdtempSync(join(tmpdir(), "transito-ci-")), "repo");

// The addresses of production, if this terminal has them, would change what is built and tested.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("NEXT_PUBLIC_")));
const failed = [];

function run(name, command, { extra = {}, required = true } = {}) {
  const start = Date.now();
  return new Promise((resolve) => {
    let output = "";
    const child = spawn(command, { cwd: clone, shell: true, env: { ...env, NEXT_TELEMETRY_DISABLED: "1", ...extra } });
    child.stdout.on("data", (data) => (output += data));
    child.stderr.on("data", (data) => (output += data));
    child.on("close", (code) => {
      const mark = code === 0 ? "ok    " : required ? "FALLA " : "aviso ";
      console.log(`  ${mark} ${name} (${Math.round((Date.now() - start) / 1000)} s)`);
      if (code !== 0) console.log(output.trim().split("\n").slice(-60).map((line) => `         ${line}`).join("\n"));
      if (code !== 0 && required) failed.push(name);
      resolve(code === 0);
    });
  });
}

console.log(`CI local de ${git("log", "-1", "--format=%h %s", sha)}`);
if (git("status", "--porcelain")) console.log("  Ojo: hay cambios sin commitear, y no se prueban.");
try {
  git("clone", "--quiet", "--no-checkout", git("rev-parse", "--path-format=absolute", "--git-common-dir"), clone);
  git("-C", clone, "checkout", "--quiet", "--detach", sha);
  if (await run("instalación", "npm ci")) {
    await Promise.all([
      run("typecheck", "npm run typecheck"),
      run("lint", "npm run lint"),
      run("tests (UTC)", "npm test", { extra: { TZ: "UTC" } }),
      run("tests (Buenos Aires)", "npm test", { extra: { TZ: "America/Argentina/Buenos_Aires" } }),
      // Only a warning, as on GitHub: a new advisory must not block an unrelated change.
      run("auditoría de dependencias", "npm audit --omit=dev --audit-level=high", { required: false }),
    ]);
    // On their own: the smoke test runs out of its waits on a busy machine.
    if (await run("build", "npm run build")) await run("smoke", "npm run smoke");
  }
} finally {
  rmSync(join(clone, ".."), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(failed.length === 0 ? "CI local: todo ok." : `CI local: falló ${failed.join(", ")}.`);
process.exitCode = failed.length === 0 ? 0 : 1;
