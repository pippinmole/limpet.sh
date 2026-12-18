// Notes that several tools give (ToolSpec.notes in tool.ts).

// Rows that a filter can't be applied to, which is neither a match nor no
// match: unknown_matches. One note for each field with any, "3 containers may
// also match: ...".
export function unknownMatchNotes(
  [one, many]: readonly [one: string, many: string],
  counts: Record<string, number>,
): string[] {
  return Object.entries(counts).flatMap(([field, n]) =>
    n > 0
      ? [
          `${n} ${n === 1 ? one : many} may also match: ${n === 1 ? "its" : "their"} ${field} isn't ` +
            `known, so ${n === 1 ? "it isn't" : "they aren't"} in the list or in total.`,
        ]
      : [],
  );
}
