import { expect, test } from "bun:test";
import { startupProblems } from "./settings";

test("only hosted mode requires SMTP, encryption and trusted proxies", () => {
  expect(startupProblems({})).toEqual([]);
  const problems = startupProblems({
    LIMPET_HOSTED: "true",
    LIMPET_NOTIFY_ALLOW_PRIVATE_NETWORKS: "1",
  });

  for (const variable of [
    "LIMPET_SMTP",
    "LIMPET_SECRETS_KEY",
    "LIMPET_TRUSTED_PROXIES",
    "LIMPET_NOTIFY_ALLOW_PRIVATE_NETWORKS",
  ]) {
    expect(problems.join("\n")).toContain(variable);
  }

  expect(
    startupProblems({
      LIMPET_HOSTED: "true",
      LIMPET_SMTP_HOST: "mail.example.org",
      LIMPET_SMTP_FROM: "mail@example.org",
      LIMPET_SECRETS_KEY: Buffer.alloc(32).toString("base64"),
      LIMPET_TRUSTED_PROXIES: "127.0.0.1",
    }),
  ).toEqual([]);
});
