import { buttonVariants } from "@upkeep/ui/components/chatcn/button";
import { CopyButton } from "@upkeep/ui/components/chatcn/copy-button";
import { ArrowRightIcon, GithubIcon } from "@upkeep/ui/lib/chatcn-icons";
import { BrandMark, type BrandMarkName } from "@/components/brand";
import { AnimatedTerminal, type TerminalScript } from "@/components/home/animated-terminal";
import { AgentStack } from "@/components/home/agent-stack";
import { PixelField } from "@/components/home/pixel-field";
import { PLATFORM_INSTALL_COMMAND } from "@/lib/install-commands";

const E = "\u001b[";
const agentScript: TerminalScript = [
  [`${E}2m→ Enrolling with https://api.upkeep.example.com…${E}0m`, 500],
  [`${E}32m✔${E}0m Enrolled as ${E}1mweb-01${E}0m ${E}2m(token exchanged, key stored)${E}0m`, 900],
  [`${E}2m→ Collecting facts (read-only)…${E}0m`, 500],
  [`${E}32m✔${E}0m 612 packages ${E}2m(dpkg)${E}0m`, 700],
  [`${E}32m✔${E}0m 9 listening sockets, ufw active`, 500],
  [`${E}32m✔${E}0m 14 containers, 11 images`, 600],
  [`${E}33m!${E}0m Reboot required ${E}2m(linux-image 6.8.0-49)${E}0m`, 500],
  [`${E}32m✔${E}0m Report sent ${E}2m(38 KB, outbound only)${E}0m`, 900],
  ["", 300],
  [`${E}1mweb-01 is reporting.${E}0m Next report in 15m.`, 200],
  [`  ${E}36mhttps://upkeep.example.com/dashboard/acme/hosts/web-01${E}0m`, 150],
];
// Matched against OSV: Debian and Ubuntu hosts, plus the OS and language
// packages inside Docker images.
const sourceMarks: BrandMarkName[] = ["ubuntu", "debian", "docker", "alpinelinux"];

export function Hero({ hosted }: { hosted: boolean }) {
  return (
    <div className="relative isolate overflow-hidden">
      <PixelField className="absolute inset-0 -z-10 size-full [mask-image:radial-gradient(ellipse_at_top,black_30%,transparent_75%)] text-chatcn-fg" />
      <section
        aria-labelledby="hero-heading"
        className="mx-auto grid max-w-6xl grid-cols-1 items-center gap-12 px-4 pt-20 pb-24 sm:px-6 lg:grid-cols-2 lg:pt-28"
      >
        <div className="flex flex-col items-start gap-6">
          <div className="relative overflow-hidden rounded-full p-px shadow-chatcn-xs">
            <span
              aria-hidden="true"
              className="absolute top-1/2 left-1/2 aspect-square w-[200%] -translate-x-1/2 -translate-y-1/2 animate-[spin_4s_linear_infinite] bg-[conic-gradient(from_0deg,transparent_0%,transparent_65%,var(--chatcn-accent)_85%,transparent_100%)] motion-reduce:animate-none"
            />
            <span className="relative flex items-center gap-2 rounded-full bg-chatcn-card py-1 ps-1.5 pe-3 chatcn-text-12 text-chatcn-fg-muted">
              <AgentStack />
              Coming soon: ask your coding agent about your servers
            </span>
          </div>
          <h1
            id="hero-heading"
            className="chatcn-text-56 font-semibold tracking-tight text-balance text-chatcn-fg"
          >
            Vulnerability monitoring for the servers you run.
          </h1>
          <p className="max-w-xl chatcn-text-18 text-pretty text-chatcn-fg-muted">
            See what to patch first, across every host and container.{" "}
            {hosted ? "Use upkeep.sh online or run it yourself." : "Self-hosted and open source."}
          </p>
          <div className="flex flex-wrap gap-2">
            <a
              href={hosted ? "/signup" : "#cli"}
              className={buttonVariants({ variant: "solid", size: "lg" })}
            >
              {hosted ? "Sign up for free" : "Get started"}
              <ArrowRightIcon aria-hidden="true" />
            </a>
            <a
              href="https://github.com/pippinmole/upkeep.sh"
              className={buttonVariants({ variant: "outline", size: "lg" })}
            >
              <GithubIcon aria-hidden="true" />
              View on GitHub
            </a>
          </div>
          {!hosted && (
            <div className="flex w-full max-w-md items-start gap-2 rounded-chatcn-lg border border-chatcn-border bg-chatcn-surface py-1 ps-3 pe-1">
              <span
                aria-hidden="true"
                className="py-1.5 font-mono chatcn-text-13 text-chatcn-fg-subtle"
              >
                $
              </span>
              <code className="min-w-0 flex-1 py-1.5 font-mono chatcn-text-13 wrap-anywhere text-chatcn-fg">
                {PLATFORM_INSTALL_COMMAND}
              </code>
              <CopyButton value={PLATFORM_INSTALL_COMMAND} label="Copy the install command" />
            </div>
          )}
          <p className="flex flex-wrap items-center gap-x-3 gap-y-2 chatcn-text-13 text-chatcn-fg-subtle">
            Checks CVEs in
            {sourceMarks.map((mark) => (
              <BrandMark key={mark} mark={mark} size={16} />
            ))}
            <span>npm · PyPI · Go</span>
          </p>
        </div>

        <AnimatedTerminal
          script={agentScript}
          command="journalctl -fu upkeep-agent"
          cwd="root@web-01"
        />
      </section>
    </div>
  );
}
