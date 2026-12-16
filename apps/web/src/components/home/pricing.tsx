import { buttonVariants } from "@limpet/ui/components/chatcn/button";
import { cn } from "@/lib/utils";
import { CheckIcon } from "@limpet/ui/lib/chatcn-icons";

const hostedTier = {
  name: "Hosted",
  price: "Free, 5 servers per organization",
  blurb: "Create an account and connect your servers to limpet.sh.",
  features: [
    "Own up to 3 organizations",
    "Invite teammates to your organizations",
    "Vulnerability monitoring, alerts, reports and MCP",
  ],
  cta: "Sign up for free",
  href: "/signup",
  featured: true,
};

const selfHostedTier = {
  name: "Self-hosted",
  price: "Free, unlimited servers",
  blurb: "Your host data stays on infrastructure you control.",
  features: [
    "Unlimited hosts and members",
    "OSV, CISA KEV and EPSS feeds",
    "Container image scanning",
    "Alerts, reports and the MCP server",
    "Signed images with SBOM and provenance",
  ],
  cta: "Install limpet.sh",
  href: "#cli",
};

export function Pricing({ hosted }: { hosted: boolean }) {
  const tiers = hosted
    ? [hostedTier, { ...selfHostedTier, featured: false }]
    : [{ ...selfHostedTier, featured: true }];

  return (
    <section
      id="pricing"
      aria-labelledby="pricing-heading"
      className="scroll-mt-14 bg-chatcn-bg-subtle"
    >
      <div className="mx-auto max-w-6xl px-4 py-24 sm:px-6">
        <div className="mx-auto max-w-2xl text-center">
          <h2
            id="pricing-heading"
            className="chatcn-text-40 font-semibold tracking-tight text-chatcn-fg"
          >
            {hosted ? "Choose how you run limpet.sh" : "Free, and yours to run"}
          </h2>
          <p className="mt-3 chatcn-text-16 text-chatcn-fg-muted">
            limpet.sh is open source under the MIT license.
          </p>
        </div>
        <ul
          className={cn(
            "mx-auto mt-12 grid gap-4",
            hosted ? "max-w-4xl md:grid-cols-2" : "max-w-md",
          )}
        >
          {tiers.map((tier) => (
            <li
              key={tier.name}
              className={cn(
                "flex flex-col rounded-chatcn-xl border bg-chatcn-card gloss p-6",
                tier.featured
                  ? "border-chatcn-border-strong shadow-chatcn-lg"
                  : "border-chatcn-border shadow-chatcn-md",
              )}
            >
              <h3 className="chatcn-text-18 font-medium text-chatcn-fg">{tier.name}</h3>
              <p className="mt-1 chatcn-text-14 text-chatcn-fg-muted">{tier.blurb}</p>
              <p className="mt-6 flex items-baseline gap-1.5">
                <span className="chatcn-text-24 font-semibold tracking-tight text-chatcn-fg">
                  {tier.price}
                </span>
              </p>
              <ul className="my-6 flex flex-1 flex-col gap-2.5">
                {tier.features.map((feature) => (
                  <li
                    key={feature}
                    className="flex items-center gap-2 chatcn-text-14 text-chatcn-fg"
                  >
                    <CheckIcon aria-hidden="true" className="size-4 shrink-0 text-chatcn-green" />
                    {feature}
                  </li>
                ))}
              </ul>
              <a
                href={tier.href}
                className={cn(
                  buttonVariants({
                    variant: tier.featured ? "solid" : "outline",
                    size: "lg",
                  }),
                  "w-full",
                )}
              >
                {tier.cta}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
