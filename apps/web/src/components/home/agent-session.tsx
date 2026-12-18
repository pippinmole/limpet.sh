"use client";

import * as React from "react";
import { Spinner } from "@limpet/ui/components/chatcn/spinner";
import { StreamingCaret } from "@limpet/ui/components/chatcn/streaming-caret";
import { cn } from "@/lib/utils";

type Tone = "strong" | "muted" | "subtle" | "faint" | "amber" | "green" | "red";
type Cell = { text: string; tone?: Tone; pill?: boolean; arrow?: boolean };
type Conversation = {
  question: string;
  tools: { name: string; args: string; result: string }[];
  answer: string;
  /** Grid template for the result rows, in ch so the columns line up. */
  cols: string;
  numbered?: boolean;
  rows: Cell[][];
  offer: string[];
};

const tone: Record<Tone, string> = {
  strong: "font-semibold",
  muted: "text-chatcn-fg-muted",
  subtle: "text-chatcn-fg-subtle",
  faint: "text-chatcn-fg-faint",
  amber: "text-chatcn-amber tabular-nums",
  green: "text-chatcn-green",
  red: "text-chatcn-red",
};
const pill: Partial<Record<Tone, string>> = {
  red: "bg-chatcn-red-bg text-chatcn-red",
  green: "bg-chatcn-green-bg text-chatcn-green",
  amber: "bg-chatcn-amber-bg text-chatcn-amber",
};

const finding = (
  cve: string,
  pkg: string,
  kev: boolean,
  epss: string,
  hosts: string,
  fix: string,
): Cell[] => [
  { text: cve, tone: "strong" },
  { text: pkg, tone: "muted" },
  kev ? { text: "KEV", tone: "red", pill: true } : { text: "" },
  { text: `EPSS ${epss}`, tone: "amber" },
  { text: hosts, tone: "subtle" },
  { text: fix, arrow: true },
];

// Illustrative data: the hosts, versions, ports and scores are made up for the mockup.
const CONVERSATIONS: Conversation[] = [
  {
    question:
      "What are the 5 most serious vulnerabilities on my servers, and how do I fix each one?",
    tools: [
      {
        name: "list_top_vulnerabilities",
        args: '(limit: 5, rank: "exploited_first")',
        result: "5 findings across 7 hosts and 3 images",
      },
      {
        name: "get_host_remediation",
        args: '(hosts: ["web-01", "web-02", "db-01"])',
        result: "4 package upgrades, 1 base image bump, 1 reboot",
      },
    ],
    answer:
      "Here are the 5 to fix first, ranked by active exploitation (CISA KEV), then by exploitation likelihood (EPSS):",
    cols: "16ch 20ch 5ch 11ch 23ch auto",
    numbered: true,
    rows: [
      finding(
        "CVE-2024-1086",
        "linux-image",
        true,
        "0.84",
        "web-01, web-02",
        "upgrade to 6.8.0-51, then reboot",
      ),
      finding("CVE-2023-4911", "libc6", true, "0.71", "db-01", "upgrade to 2.35-0ubuntu3.4"),
      finding(
        "CVE-2023-44487",
        "nginx:1.25.2 image",
        true,
        "0.94",
        "api, edge containers",
        "bump FROM to nginx:1.27",
      ),
      finding(
        "CVE-2024-6387",
        "openssh-server",
        false,
        "0.41",
        "web-01, web-02, db-01",
        "upgrade to 1:9.6p1-3ubuntu13.4",
      ),
      finding("CVE-2023-38545", "curl", false, "0.27", "db-01", "upgrade to 7.81.0-1ubuntu1.14"),
    ],
    offer: [
      "Want me to patch db-01 first?",
      "I'll run the upgrades over SSH with you approving each command, then check limpet.sh until the findings clear.",
    ],
  },
  {
    question: "Did last night's patches on web-01 actually take?",
    tools: [
      {
        name: "get_finding_status",
        args: '(host: "web-01", since: "24h")',
        result: "6 resolved, 1 still open",
      },
      {
        name: "get_host_remediation",
        args: '(hosts: ["web-01"])',
        result: "1 reboot pending",
      },
    ],
    answer:
      "Mostly. 6 of 7 findings cleared on web-01's 03:15 report, but the kernel fix hasn't loaded yet:",
    cols: "16ch 18ch 10ch auto",
    rows: [
      [
        { text: "CVE-2024-6387", tone: "strong" },
        { text: "openssh-server", tone: "muted" },
        { text: "resolved", tone: "green", pill: true },
        { text: "1:9.6p1-3ubuntu13.4 installed", tone: "subtle" },
      ],
      [
        { text: "CVE-2023-38545", tone: "strong" },
        { text: "curl", tone: "muted" },
        { text: "resolved", tone: "green", pill: true },
        { text: "7.81.0-1ubuntu1.14 installed", tone: "subtle" },
      ],
      [
        { text: "CVE-2024-2961", tone: "strong" },
        { text: "libc6", tone: "muted" },
        { text: "resolved", tone: "green", pill: true },
        { text: "2.35-0ubuntu3.4 installed, 4 more cleared", tone: "subtle" },
      ],
      [
        { text: "CVE-2024-1086", tone: "strong" },
        { text: "linux-image", tone: "muted" },
        { text: "open", tone: "red", pill: true },
        { text: "6.8.0-51 installed, still running 6.8.0-49", arrow: true },
      ],
    ],
    offer: [
      "web-01 needs a reboot to load the patched kernel.",
      "Want me to reboot it in tonight's 02:00 window, then confirm on its next report?",
    ],
  },
  {
    question: "Why is my nginx image flagged red?",
    tools: [
      {
        name: "get_image_vulnerabilities",
        args: '(image: "nginx:1.25.2")',
        result: "38 findings: 34 in the debian:12 base, 4 in nginx",
      },
    ],
    answer:
      "Mostly the base image. 34 of the 38 findings come from debian:12 packages, not from nginx itself:",
    cols: "18ch 13ch 7ch auto",
    rows: [
      [
        { text: "debian:12 base", tone: "strong" },
        { text: "34 findings", tone: "muted" },
        { text: "1 KEV", tone: "red", pill: true },
        { text: "worst: CVE-2023-4911 in libc6", tone: "subtle" },
      ],
      [
        { text: "nginx 1.25.2", tone: "strong" },
        { text: "4 findings", tone: "muted" },
        { text: "1 KEV", tone: "red", pill: true },
        { text: "worst: CVE-2023-44487, HTTP/2 rapid reset", tone: "subtle" },
      ],
      [
        { text: "nginx:1.27", tone: "strong" },
        { text: "2 findings", tone: "muted" },
        { text: "" },
        { text: "bump FROM to clear 36 of the 38", arrow: true },
      ],
    ],
    offer: [
      "It runs in the api and edge containers.",
      "Want me to bump FROM in both Dockerfiles and open a PR, then check limpet.sh after the next deploy?",
    ],
  },
  {
    question: "What is listening on all interfaces on my servers?",
    tools: [
      {
        name: "list_listening_ports",
        args: '(binding: "all_interfaces")',
        result: "3 ports on all interfaces",
      },
    ],
    answer: "Docker publishes two of them, and ufw rules don't apply to ports Docker publishes:",
    cols: "9ch 11ch 11ch 18ch auto",
    rows: [
      [
        { text: "db-01", tone: "strong" },
        { text: "5432/tcp", tone: "amber" },
        { text: "postgres", tone: "muted" },
        { text: "published by Docker", tone: "amber", pill: true },
        { text: "bind to 127.0.0.1 in compose", arrow: true },
      ],
      [
        { text: "web-02", tone: "strong" },
        { text: "6379/tcp", tone: "amber" },
        { text: "redis", tone: "muted" },
        { text: "published by Docker", tone: "amber", pill: true },
        { text: "bind to 127.0.0.1 in compose", arrow: true },
      ],
      [
        { text: "web-01", tone: "strong" },
        { text: "22/tcp", tone: "amber" },
        { text: "sshd", tone: "muted" },
        { text: "not Docker", tone: "muted" },
        { text: "limpet.sh can't see its firewall rules", tone: "subtle" },
      ],
    ],
    offer: [
      "Want me to change both compose files?",
      "I'll show you the diff first, then check limpet.sh until both ports are bound to 127.0.0.1.",
    ],
  },
];

/* Each conversation gets its own timeline in ms; the loop plays them in order, then wraps. */
const TYPE_MS = 28;
const STREAM_MS = 9;
const HOLD_MS = 6000;

function timeline(c: Conversation) {
  let clock = 700;
  const typeAt = clock;

  clock += c.question.length * TYPE_MS + 450;
  const askAt = clock;

  clock += 500;
  const tools = c.tools.map((tool) => {
    const at = clock;

    clock += 1000;
    const doneAt = clock;

    clock += 350;

    return { ...tool, at, doneAt };
  });
  const writingAt = clock;

  clock += 150;
  const answerAt = clock;

  clock += c.answer.length * STREAM_MS + 250;
  const rowsAt = c.rows.map((_, i) => clock + i * 280);

  clock += c.rows.length * 280 + 300;
  const offerAt = clock;

  clock += c.offer.join("").length * STREAM_MS;

  return {
    typeAt,
    askAt,
    tools,
    writingAt,
    answerAt,
    rowsAt,
    offerAt,
    doneMs: clock,
    loopMs: clock + HOLD_MS,
  };
}

const TIMELINES = CONVERSATIONS.map(timeline);
const TOTAL_MS = TIMELINES.reduce((sum, tl) => sum + tl.loopMs, 0);

/** Text that types or streams in from `from`. The untyped rest stays in the DOM (transparent),
 *  so the layout never shifts and screen readers always get the whole sentence. */
function Typed({
  text,
  t,
  from,
  msPerChar,
}: {
  text: string;
  t: number;
  from: number;
  msPerChar: number;
}) {
  const n = Math.max(0, Math.floor((t - from) / msPerChar));

  return (
    <>
      {text.slice(0, n)}
      {n > 0 && n < text.length ? <StreamingCaret activity={n} /> : null}
      <span className="opacity-0">{text.slice(n)}</span>
    </>
  );
}

/** Fades a transcript block in once the clock passes `at`. */
function reveal(t: number, at: number) {
  return cn("transition-opacity duration-300", t >= at ? "opacity-100" : "opacity-0");
}

function Marker({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn("select-none", className)}>
      ⏺
    </span>
  );
}

function Transcript({ c, tl, t }: { c: Conversation; tl: (typeof TIMELINES)[number]; t: number }) {
  return (
    <div className="flex flex-col gap-4">
      <p
        className={cn("flex gap-2 rounded-chatcn-sm bg-chatcn-fill px-2 py-1", reveal(t, tl.askAt))}
      >
        <span aria-hidden="true" className="text-chatcn-fg-subtle">
          ›
        </span>
        {c.question}
      </p>

      {tl.tools.map((tool) => {
        const done = t >= tool.doneAt;

        return (
          <div key={tool.name} className={reveal(t, tool.at)}>
            <p className="flex gap-2 whitespace-nowrap">
              <Marker
                className={
                  done ? "text-chatcn-green" : "text-chatcn-fg-subtle motion-safe:animate-pulse"
                }
              />
              <span>
                <span className="font-semibold">limpet</span>
                <span className="text-chatcn-fg-subtle"> · </span>
                {tool.name}
                <span className="text-chatcn-fg-muted">{tool.args}</span>
              </span>
            </p>
            <p className="flex gap-2 ps-1 whitespace-nowrap text-chatcn-fg-muted">
              <span aria-hidden="true" className="text-chatcn-fg-faint select-none">
                ⎿
              </span>
              {done ? tool.result : <span className="text-chatcn-fg-subtle">Running…</span>}
            </p>
          </div>
        );
      })}

      <div className="flex flex-col gap-3">
        <p className={cn("flex gap-2", reveal(t, tl.answerAt))}>
          <Marker />
          <span>
            <Typed text={c.answer} t={t} from={tl.answerAt} msPerChar={STREAM_MS} />
          </span>
        </p>

        <ol className="w-max ps-4">
          {c.rows.map((row, i) => (
            <li
              key={i}
              style={{
                gridTemplateColumns: `${c.numbered ? "3ch " : ""}${c.cols}`,
              }}
              className={cn("grid items-center whitespace-nowrap", reveal(t, tl.rowsAt[i] ?? 0))}
            >
              {c.numbered ? (
                <span className="text-chatcn-fg-subtle tabular-nums">{i + 1}.</span>
              ) : null}
              {row.map((cell, j) => (
                <span key={j}>
                  {cell.arrow ? (
                    <span aria-hidden="true" className="text-chatcn-fg-faint">
                      →{" "}
                    </span>
                  ) : null}
                  {cell.pill && cell.tone ? (
                    <span
                      className={cn(
                        "rounded-chatcn-xs px-1 chatcn-text-12 font-medium",
                        pill[cell.tone],
                      )}
                    >
                      {cell.text}
                    </span>
                  ) : (
                    <span className={cell.tone ? tone[cell.tone] : undefined}>{cell.text}</span>
                  )}
                </span>
              ))}
            </li>
          ))}
        </ol>

        <p className={cn("ps-4", reveal(t, tl.offerAt))}>
          {c.offer.map((line, i) => (
            <span key={line} className="block">
              <Typed
                text={line}
                t={t}
                from={tl.offerAt + c.offer.slice(0, i).join("").length * STREAM_MS}
                msPerChar={STREAM_MS}
              />
            </span>
          ))}
        </p>
      </div>
    </div>
  );
}

export function AgentSession() {
  const ref = React.useRef<HTMLElement>(null);
  // Infinity is the finished first conversation: the server render, no-JS and reduced motion all show it.
  const [{ index, t }, setClock] = React.useState({
    index: 0,
    t: Number.POSITIVE_INFINITY,
  });

  React.useEffect(() => {
    const el = ref.current;

    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let id: number | undefined;
    // Start the first loop when the session scrolls into view, not mid-way through.
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting || id !== undefined) return;

        io.disconnect();
        const start = performance.now();

        setClock({ index: 0, t: 0 });
        id = window.setInterval(() => {
          let e = (performance.now() - start) % TOTAL_MS;
          let i = 0;

          while (e >= TIMELINES[i]!.loopMs) e -= TIMELINES[i++]!.loopMs;
          const next = Math.min(e, TIMELINES[i]!.doneMs); // clamped, so the hold re-renders nothing

          setClock((prev) => (prev.index === i && prev.t === next ? prev : { index: i, t: next }));
        }, 40);
      },
      { threshold: 0.35 },
    );

    io.observe(el);

    return () => {
      io.disconnect();
      window.clearInterval(id);
    };
  }, []);

  const c = CONVERSATIONS[index]!;
  const tl = TIMELINES[index]!;
  const typing = t >= tl.typeAt && t < tl.askAt;
  const busy = t >= tl.askAt && t < tl.doneMs;

  return (
    <figure
      ref={ref}
      aria-label="Example coding-agent session using the limpet MCP server"
      className="overflow-hidden rounded-chatcn-xl border border-chatcn-border bg-chatcn-inset font-mono chatcn-text-13 text-chatcn-fg shadow-chatcn-xl"
    >
      <div
        aria-hidden="true"
        className="grid h-10 grid-cols-[1fr_auto_1fr] items-center border-b border-chatcn-border/70 px-4"
      >
        <span className="flex gap-1.5">
          <span className="size-2.5 rounded-full bg-chatcn-fill-active" />
          <span className="size-2.5 rounded-full bg-chatcn-fill-active" />
          <span className="size-2.5 rounded-full bg-chatcn-fill-active" />
        </span>
        <span className="chatcn-text-12 text-chatcn-fg-subtle">~/infra — agent</span>
      </div>

      {/* Every conversation sits in the same grid cell, so the box keeps the tallest one's height. */}
      <div className="grid overflow-x-auto px-5 pt-5 pb-4 leading-6">
        {CONVERSATIONS.map((conv, i) => (
          <div key={conv.question} className={cn("[grid-area:1/1]", i !== index && "invisible")}>
            <Transcript
              c={conv}
              tl={TIMELINES[i]!}
              t={i === index ? t : Number.POSITIVE_INFINITY}
            />
          </div>
        ))}
      </div>

      <div aria-hidden="true" className="px-4 pb-3">
        <div className="flex min-h-10 items-center gap-2 rounded-chatcn-md border border-chatcn-border-strong px-3 py-2">
          <span className="text-chatcn-accent select-none">›</span>
          <span className="min-w-0 flex-1">
            {typing ? (
              <>
                {c.question.slice(0, Math.floor((t - tl.typeAt) / TYPE_MS))}
                <StreamingCaret activity={Math.floor((t - tl.typeAt) / TYPE_MS)} />
              </>
            ) : busy ? null : (
              <StreamingCaret status="waiting" />
            )}
          </span>
        </div>
        <div className="mt-2 flex items-center justify-between gap-4 px-1 chatcn-text-12 text-chatcn-fg-subtle">
          <span className="flex items-center gap-2">
            <span className="size-1.5 rounded-full bg-chatcn-green" />
            limpet MCP · read-only
          </span>
          {busy ? (
            <span className="flex items-center gap-2">
              <Spinner className="size-3" />
              {t < tl.writingAt ? "Querying limpet…" : "Writing…"}
            </span>
          ) : (
            <span className="text-chatcn-fg-faint">you approve every command</span>
          )}
        </div>
      </div>
    </figure>
  );
}
