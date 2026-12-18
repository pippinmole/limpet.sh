/// <reference types="bun" />

import { describe, expect, test } from "bun:test";

import { byRelease, kernelAfterReboot, releaseOfPackage, type InstalledKernel } from "./kernels";

const kernel = (release: string, running: boolean | null = false): InstalledKernel => ({
  release,
  running,
  packages: [`linux-image-${release}`],
});

describe("kernelAfterReboot", () => {
  test("the newest installed release above the running one", () => {
    const kernels = [
      kernel("6.8.0-9-generic"),
      kernel("6.8.0-45-generic", true),
      kernel("6.8.0-100-generic"),
      kernel("6.8.0-50-generic"),
    ];

    expect(kernelAfterReboot(kernels)).toBe("6.8.0-100-generic");
    expect(kernelAfterReboot(kernels, (k) => k.release === "6.8.0-100-generic")).toBe(
      "6.8.0-100-generic",
    );
  });

  test("none when the one that boots isn't ok, even if an older one is", () => {
    const kernels = [
      kernel("6.8.0-45-generic", true),
      kernel("6.8.0-50-generic"),
      kernel("6.11.0-9-generic"),
    ];

    expect(kernelAfterReboot(kernels, (k) => k.release !== "6.11.0-9-generic")).toBeNull();
    // Two flavors of one version: which of them boots isn't known.
    expect(
      kernelAfterReboot(
        [...kernels, kernel("6.11.0-9-lowlatency")],
        (k) => k.release !== "6.11.0-9-lowlatency",
      ),
    ).toBeNull();
    // Only modules: it isn't the one that boots.
    expect(
      kernelAfterReboot(
        [kernels[0], kernels[1], { ...kernels[2], packages: ["linux-modules-6.11.0-9-generic"] }],
        (k) => k.release !== "6.11.0-9-generic",
      ),
    ).toBe("6.8.0-50-generic");
  });

  test("none when the running one is the newest, isn't installed, or isn't known", () => {
    expect(kernelAfterReboot([kernel("6.8.0-40-generic"), kernel("6.8.0-45-generic", true)])).toBe(
      null,
    );
    expect(kernelAfterReboot([kernel("6.8.0-50-generic")])).toBeNull();
    expect(kernelAfterReboot([kernel("6.8.0-45", null), kernel("6.8.0-50", null)])).toBeNull();
    expect(kernelAfterReboot([])).toBeNull();
  });

  test("modules without an image don't boot, and a flavor has no place in the order", () => {
    const modules = { ...kernel("6.8.0-50-generic"), packages: ["linux-modules-6.8.0-50-generic"] };

    expect(kernelAfterReboot([kernel("6.8.0-45-generic", true), modules])).toBeNull();
    expect(
      kernelAfterReboot([kernel("6.8.0-45-lowlatency", true), kernel("6.8.0-45-generic")]),
    ).toBeNull();
  });
});

test.each([
  ["linux-image-6.8.0-45-generic", "6.8.0-45-generic"],
  ["linux-image-unsigned-6.8.0-45-generic", "6.8.0-45-generic"],
  ["linux-image-6.1.0-18-amd64-unsigned", "6.1.0-18-amd64"],
  ["linux-image-6.12.48+deb13-amd64", "6.12.48+deb13-amd64"],
  ["linux-modules-extra-6.8.0-45-generic", "6.8.0-45-generic"],
  ["proxmox-kernel-6.8.12-1-pve-signed", "6.8.12-1-pve"],
  ["pve-kernel-5.15.0-1-pve", "5.15.0-1-pve"],
  ["linux-image-6.1.0-18-amd64-dbg", null],
  ["linux-image-unsigned-6.8.0-45-generic-dbgsym", null],
  ["linux-image-generic", null],
  ["linux-image-generic-hwe-24.04", null],
  ["linux-modules-nvidia-535-6.8.0-45-generic", null],
  ["proxmox-kernel-6.8", null],
  ["proxmox-kernel-helper", null],
])("releaseOfPackage(%p) is %p", (name, release) => {
  expect(releaseOfPackage(name)).toBe(release);
});

test("byRelease groups the packages of a release, in order", () => {
  const pkg = (kernelRelease: string, name: string) => ({ kernelRelease, name });

  expect(byRelease([pkg("b", "image"), pkg("a", "image"), pkg("b", "modules")])).toEqual([
    ["b", [pkg("b", "image"), pkg("b", "modules")]],
    ["a", [pkg("a", "image")]],
  ]);
});
