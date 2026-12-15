// An organization's slug follows /dashboard in its addresses
// (/dashboard/acme/hosts). Pure and free of server-only imports, so client
// components can use it.

const MIN_LENGTH = 3;
const MAX_LENGTH = 40;
const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// Top-level routes and words an organization must not take. Slugs live
// under /dashboard, so this is a second line of defense. Keep in step with
// the list in server/migrations/0029_organizations.up.sql (a test compares them).
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  "account",
  "admin",
  "api",
  "app",
  "assets",
  "auth",
  "billing",
  "blog",
  "change-password",
  "contact",
  "dashboard",
  "docs",
  "forgot-password",
  "help",
  "invite",
  "legal",
  "login",
  "logout",
  "new",
  "no-organization",
  "oauth",
  "pricing",
  "privacy",
  "public",
  "reset-password",
  "security",
  "settings",
  "signup",
  "static",
  "status",
  "support",
  "terms",
  "verify-email",
  "well-known",
  "www",
]);

// Returns text to show next to the field, or null when the slug is fine.
export function slugError(slug: string): string | null {
  if (slug.length < MIN_LENGTH) return `Use at least ${MIN_LENGTH} characters.`;

  if (slug.length > MAX_LENGTH) return `Use at most ${MAX_LENGTH} characters.`;

  if (!SLUG_PATTERN.test(slug)) {
    return "Use only lowercase letters, digits and single hyphens, starting and ending with a letter or digit.";
  }

  if (RESERVED_SLUGS.has(slug)) return "That address is reserved. Choose another.";

  return null;
}

function trimHyphens(s: string): string {
  return s.replace(/^-+|-+$/g, "");
}

// An address for an organization whose name gives nothing usable: "org-"
// and 12 random hex digits, the same shape as the column's default.
export function randomSlug(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));

  return "org-" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// Same derivation as the organizations migration: lowercase, each run of
// anything outside a-z and 0-9 becomes one hyphen, trim, cut to 40, trim
// again. A result that is too short or reserved becomes the fallback: the
// migration uses "default" for an install's one workspace, but a fixed word
// would clash for every later organization, so callers pass a randomSlug()
// they keep between calls. It does not check for duplicates: that needs the
// database.
export function suggestSlug(name: string, fallback: string): string {
  const slug = trimHyphens(
    trimHyphens(name.toLowerCase().replace(/[^a-z0-9]+/g, "-")).slice(0, MAX_LENGTH),
  );

  return slugError(slug) === null ? slug : fallback;
}
