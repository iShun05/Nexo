import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/vendor", { recursive: true });
cpSync("index.html", "dist/index.html");
for (const file of ["xterm.mjs", "xterm.css", "LICENSE"]) {
  cpSync(join("vendor", file), join("dist/vendor", file));
}
for (const file of readdirSync("src").filter((name) => name.endsWith(".css"))) {
  mkdirSync("dist/src", { recursive: true });
  cpSync(join("src", file), join("dist/src", file));
}
cpSync("src/logo.png", "dist/src/logo.png");
const compiler = spawnSync("tsc", [], {
  stdio: "inherit",
  shell: process.platform === "win32",
});
process.exit(compiler.status ?? 1);
