// Allow a local path, including query and fragment. Reject ambiguous paths
// before passing them through a browser or Next's redirect normalization.
export function safeNext(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return null;

  if (value.includes("\\") || /\p{Cc}/u.test(value)) return null;

  const path = value.split(/[?#]/, 1)[0];

  if (/%2f|%5c/i.test(path)) return null;

  const url = new URL(value, "https://local.invalid");

  return url.pathname === path ? value : null;
}
