import { writeSync } from "node:fs";

import { startupProblems } from "./settings";

export function checkHostedStartup() {
  const problems = startupProblems(process.env);

  if (problems.length) {
    // A thrown registration error leaves Next listening and returning 500s.
    writeSync(2, problems.join("\n") + "\n");
    process.exit(1);
  }
}
