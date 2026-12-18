import { getHostFacts } from "@/lib/queries-data-status";

import { hostSourceFacts } from "./data-status";
import {
  hostsOf,
  lookupImages,
  lookupUninspected,
  namedHosts,
  resolveImage,
  type FoundImage,
} from "./resolve";

// Why an image that wasn't found can still be on the workspace's hosts: it
// is on one but was never inspected there, or it can be on a host whose
// images weren't read. Null when neither is so. Apart from resolve.ts
// because data-status.ts builds on that.

export type MissDeps = {
  lookupUninspected: typeof lookupUninspected;
  getHostFacts: typeof getHostFacts;
};

export async function whyImageMissing(
  workspaceId: string,
  ref: string,
  deps: MissDeps = { lookupUninspected, getHostFacts },
): Promise<{ onHosts: boolean; text: string } | null> {
  const on = hostsOf(await deps.lookupUninspected(workspaceId, ref));

  if (on.length)
    return {
      onHosts: true,
      text:
        `${JSON.stringify(ref)} is on ${namedHosts(on)}, but hasn't been inspected there, ` +
        "so its platform, packages and vulnerabilities aren't known. That doesn't mean it has none.",
    };

  const { gaps } = hostSourceFacts("images:docker", await deps.getHostFacts(workspaceId, null));
  const unread = gaps.flatMap((g) => (g.host ? [g.host] : []));

  if (!unread.length) return null;

  return {
    onHosts: false,
    text: `It can still be on a host whose images weren't read or are out of date: ${namedHosts(unread)}.`,
  };
}

// The image an image tool is asked about.
export const findImage = (
  workspaceId: string,
  ref: string,
  platform: string | null,
): Promise<FoundImage> =>
  resolveImage(workspaceId, ref, platform, {
    lookup: lookupImages,
    whyMissing: whyImageMissing,
    uninspected: lookupUninspected,
  });
