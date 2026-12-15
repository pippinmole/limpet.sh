export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startupProblems } = await import("./lib/settings");
  const problems = startupProblems(process.env);
  if (problems.length) {
    for (const problem of problems) console.error(problem);
    throw new Error("Hosted mode configuration is invalid.");
  }
}
