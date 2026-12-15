export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startupProblems } = await import("./lib/settings");
  const problems = startupProblems(process.env);
  if (problems.length) {
    // A thrown registration error leaves Next listening and returning 500s.
    // Write the diagnostics before terminating, even with stderr piped.
    const { writeSync } = await import("node:fs");
    writeSync(2, problems.join("\n") + "\n");
    process.exit(1);
  }
}
