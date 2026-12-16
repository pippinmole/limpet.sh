// An error whose message is meant for the user (not found, ambiguous,
// temporary password): returned as is. Anything else is logged and
// reported as an internal error without details.
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}
