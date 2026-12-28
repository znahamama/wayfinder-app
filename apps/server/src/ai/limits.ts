// The limits of one planning turn (see DESIGN.md). Whatever the model does, it ends here.

/** Covers model calls, retries and tools together. */
export const TURN_DEADLINE_MS = 10_000;
export const MAX_MODEL_CALLS = 4;
export const MAX_TOOL_CALLS = 8;
/** Tool calls that failed because Google was unavailable. The first goes back to the model. */
export const MAX_PROVIDER_FAILURES = 2;
