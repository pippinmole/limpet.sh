export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { checkHostedStartup } = await import("./lib/hosted-startup");

    checkHostedStartup();
  }
}
