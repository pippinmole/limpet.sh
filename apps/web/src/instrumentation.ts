export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startupProblems } = await import("./lib/settings");
  const problems = startupProblems(process.env);
  if (problems.length) throw new Error(problems.join("\n"));
}
