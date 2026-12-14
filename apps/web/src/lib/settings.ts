// Creating additional organizations is opt-in on self-hosted installations.
// Existing organizations remain accessible when the setting is turned off.
export function multipleOrganizations(): boolean {
  return process.env.SW_MULTIPLE_ORGANIZATIONS === "true";
}
