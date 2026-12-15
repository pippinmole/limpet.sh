// The built app, for tests that check what a browser would get. Run
// `bun run build` first: this serves whatever the last build made.
//
// It runs the standalone server (output: "standalone"), as production does:
// `next start` warns that it doesn't support that output. The static files
// aren't copied next to it, so only documents and route handlers are served.
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

import "./harness"; // sets the database, secret and URL the server inherits

const DIR = join(import.meta.dir, "../../.next/standalone/apps/web");
const START_TIMEOUT_MS = 30_000;

export type AppServer = {
  origin: string;
  // A GET as the holder of this Cookie header. Redirects aren't followed.
  get: (path: string, cookie?: string | null) => Promise<Response>;
  stop: () => Promise<void>;
};

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();

    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();

      probe.close(() =>
        typeof address === "object" && address
          ? resolve(address.port)
          : reject(new Error("no port")),
      );
    });
  });
}

// Call in beforeAll, and stop() in afterAll, which runs after a failed test
// too. Should the test process end without it, the server is killed with it.
export async function startApp(env: Record<string, string> = {}): Promise<AppServer> {
  if (!existsSync(join(DIR, "server.js"))) {
    throw new Error("The app isn't built: run `bun run build` first.");
  }

  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const child = Bun.spawn(["node", "server.js"], {
    cwd: DIR,
    env: {
      ...process.env,
      ...env,
      NODE_ENV: "production",
      HOSTNAME: "127.0.0.1",
      PORT: String(port),
    },
    stdout: "ignore",
    stderr: "inherit",
  });
  const kill = () => child.kill("SIGKILL");

  process.once("exit", kill);

  const stop = async () => {
    child.kill();
    const timer = setTimeout(kill, 5000);

    await child.exited;
    clearTimeout(timer);
    process.off("exit", kill);
  };

  const deadline = Date.now() + START_TIMEOUT_MS;

  for (;;) {
    if (child.exitCode !== null) throw new Error(`The app exited with code ${child.exitCode}.`);

    const up = await fetch(`${origin}/login`).then(
      (res) => res.ok,
      () => false,
    );

    if (up) break;

    if (Date.now() > deadline) {
      await stop();
      throw new Error(`The app didn't answer within ${START_TIMEOUT_MS / 1000} s.`);
    }

    await Bun.sleep(100);
  }

  return {
    origin,
    get: (path, cookie) =>
      fetch(`${origin}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} }),
    stop,
  };
}
