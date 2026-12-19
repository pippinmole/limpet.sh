import {
  BellRingIcon,
  BotIcon,
  BoxIcon,
  NetworkIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
} from "@limpet/ui/lib/chatcn-icons";

import {
  AskPreview,
  FixedPreview,
  ImagesPreview,
  PortsPreview,
  ServersPreview,
  TrendPreview,
} from "@/components/home/feature-previews";

const features = [
  {
    icon: ShieldAlertIcon,
    preview: ServersPreview,
    title: "Patch what's being exploited",
    body: "Packages are matched against OSV with real dpkg version comparison, then ranked by CISA KEV and EPSS. CVSS only breaks ties.",
  },
  {
    icon: NetworkIcon,
    preview: PortsPreview,
    title: "See what's really exposed",
    body: "Every listening port, and the ones Docker publishes. Docker's ports skip ufw, so your firewall may not cover a database.",
  },
  {
    icon: RefreshCwIcon,
    preview: FixedPreview,
    title: "Know the patch took",
    body: "Pending reboots and services still running old library versions after an upgrade.",
  },
  {
    icon: BoxIcon,
    preview: ImagesPreview,
    title: "Look inside your containers",
    body: "Containers, images, networks and Swarm services per host, plus known CVEs in the packages inside each image.",
  },
  {
    icon: BellRingIcon,
    preview: TrendPreview,
    title: "Alerts and estate reports",
    body: "Hear when something changes, and get a daily, weekly or monthly patch list via Discord, email, webhook or ntfy.",
  },
  {
    icon: BotIcon,
    preview: AskPreview,
    title: "Ask Claude about your estate",
    body: "A read-only MCP server lets Claude Code find what to fix first, patch it with your approval, and confirm it landed.",
  },
];

export function Features() {
  return (
    <section
      id="explore"
      aria-labelledby="explore-heading"
      className="mx-auto max-w-6xl scroll-mt-14 px-4 py-24 sm:px-6"
    >
      <div className="max-w-2xl">
        <h2
          id="explore-heading"
          className="chatcn-text-40 font-semibold tracking-tight text-chatcn-fg"
        >
          The answers a small fleet needs
        </h2>
        <p className="mt-3 chatcn-text-16 text-chatcn-fg-muted">
          Built for developers running a handful of VPSes, not for a security team. limpet.sh reads,
          ranks and tells you. It never patches or runs commands on your hosts.
        </p>
      </div>
      <ul className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {features.map(({ icon: Icon, preview: Preview, title, body }) => (
          <li
            key={title}
            className="rounded-chatcn-xl border border-chatcn-border bg-chatcn-card gloss p-5 shadow-chatcn-md"
          >
            <Preview />
            <h3 className="flex items-center gap-2 chatcn-text-16 font-medium text-chatcn-fg">
              <Icon aria-hidden="true" className="size-4 shrink-0 text-chatcn-fg-muted" />
              {title}
            </h3>
            <p className="mt-1.5 chatcn-text-14 text-chatcn-fg-muted">{body}</p>
          </li>
        ))}
      </ul>
      <p className="mt-4 chatcn-text-13 text-chatcn-fg-subtle">Previews show example data.</p>
    </section>
  );
}
