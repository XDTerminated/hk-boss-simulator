// Runs the type check and every headless test side by side and prints what failed. usage: npm run test:all
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)), bin = (n: string) => `${root}node_modules/.bin/${n}`;
const split: Record<string, string[]> = { "boss-test.ts": ["hornet", "mawlek", "lords", "moss", "soul", "dung"], "roster-test.ts": ["", "godhome"] };
const jobs: string[][] = [[bin("tsc"), "-p", root]];
for (const f of fs.readdirSync(`${root}tools`).filter((f) => f.endsWith("-test.ts") && f !== "soak-test.ts"))
  for (const args of split[f]?.map((a) => (a ? [a] : [])) ?? [[]]) jobs.push([bin("tsx"), `${root}tools/${f}`, ...args]);

const failed: string[] = [], total = jobs.length;
await Promise.all(Array.from({ length: Math.max(1, Math.floor(os.cpus().length / 2)) }, async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const [cmd, ...args] = job, name = args.join(" ").replace(`${root}tools/`, "").replace(`-p ${root}`, "tsc");
    await new Promise<void>((done) => {
      let out = "";
      const p = spawn(cmd, args, { cwd: root });
      for (const s of [p.stdout, p.stderr]) s.on("data", (d) => (out += d));
      p.on("close", (code) => {
        console.log(`${code ? "FAIL" : "ok  "} ${name}`);
        if (code) {
          failed.push(name);
          const lines = out.trim().split("\n"), bad = lines.filter((l) => /^(FAIL|  )/.test(l));
          console.log((bad.length ? bad : lines.slice(-15)).map((l) => `     ${l}`).join("\n"));
        }
        done();
      });
    });
  }
}));
console.log(failed.length ? `${failed.length} of ${total} failed: ${failed.join(", ")}` : `all ${total} passed`);
process.exit(failed.length ? 1 : 0);
