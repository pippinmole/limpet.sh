import { expect, test } from "bun:test";
import { startupProblems } from "./settings";

test("only hosted mode requires SMTP, encryption and trusted proxies", () => {
  expect(startupProblems({})).toEqual([]);
  const problems = startupProblems({ SW_HOSTED: "true", SW_NOTIFY_ALLOW_PRIVATE_NETWORKS: "1" });

  for (const variable of [
    "SW_SMTP",
    "SW_SECRETS_KEY",
    "SW_TRUSTED_PROXIES",
    "SW_NOTIFY_ALLOW_PRIVATE_NETWORKS",
  ]) {
    expect(problems.join("\n")).toContain(variable);
  }

  expect(
    startupProblems({
      SW_HOSTED: "true",
      SW_SMTP_HOST: "mail.example.org",
      SW_SMTP_FROM: "mail@example.org",
      SW_SECRETS_KEY: Buffer.alloc(32).toString("base64"),
      SW_TRUSTED_PROXIES: "127.0.0.1",
    }),
  ).toEqual([]);
});
