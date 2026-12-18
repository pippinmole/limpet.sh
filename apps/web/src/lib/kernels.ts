import { compareDebVersions } from "./debversion";

// The installed kernels of a host, per release: several packages (image,
// modules) make up one release, and several releases are installed side by
// side while one runs. Pure, so that get_host, get_vulnerability and
// list_top_vulnerabilities name the same kernel to reboot into.

// Groups kernel packages by release, in the order they come.
export function byRelease<T extends { kernelRelease: string }>(kernels: T[]): [string, T[]][] {
  const releases = new Map<string, T[]>();

  for (const k of kernels) {
    const list = releases.get(k.kernelRelease);

    if (list) list.push(k);
    else releases.set(k.kernelRelease, [k]);
  }

  return [...releases];
}

export type InstalledKernel = {
  release: string;
  running: boolean | null; // null = the running kernel isn't known
  packages: string[];
};

// The release an installed package's name gives, for kernels without a
// kernel_release: the matcher sets it, and not (yet) for one that was just
// installed, whose source package is inferred, or that isn't the distro's
// (Proxmox). The first pattern is the matcher's (server/internal/matcher/
// kernel.go); null for metapackages and debug symbols, which don't boot.
export function releaseOfPackage(name: string): string | null {
  const release =
    /^linux-(?:image|image-unsigned|modules|modules-extra)-(\d+\.\d+\S*)$/.exec(name)?.[1] ??
    /^(?:proxmox|pve)-kernel-(\d+\.\d+\S*-pve)(?:-signed)?$/.exec(name)?.[1];

  return !release || /-dbg(sym)?$/.test(release) ? null : release.replace(/-unsigned$/, "");
}

// "6.8.0-45-generic" -> "6.8.0-45": the flavor has no place in the order.
const withoutFlavor = (release: string) => release.replace(/-[a-z].*$/i, "");

function newer(a: string, b: string): boolean {
  const [x, y] = [withoutFlavor(a), withoutFlavor(b)];

  return (compareDebVersions(x, y) ?? 0) > 0;
}

// Modules alone don't boot.
const hasImage = (k: InstalledKernel) =>
  k.packages.some((p) => /^(linux-image|proxmox-kernel|pve-kernel)-/.test(p));

// The kernel that a reboot would bring: the newest installed one, when it's
// newer than the running one. Null when there's none, when the running kernel
// isn't known, or when that kernel isn't `ok` (such as without one
// vulnerability): an older one that is ok doesn't boot by itself.
export function kernelAfterReboot<T extends InstalledKernel>(
  kernels: T[],
  ok: (k: T) => boolean = () => true,
): string | null {
  const running = kernels.find((k) => k.running);

  if (!running) return null;

  const candidates = kernels.filter(
    (k) => k.running === false && hasImage(k) && newer(k.release, running.release),
  );
  // Several when flavors of one version are installed: which boots isn't known.
  const newest = candidates.filter((k) => !candidates.some((c) => newer(c.release, k.release)));

  return newest.length > 0 && newest.every(ok) ? newest[0].release : null;
}
