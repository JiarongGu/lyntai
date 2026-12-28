// When a store cuts its log of reviews to size: once in every tenth of the cap, since a delete with every write would cost more than
// the log. So it can hold a tenth more than the cap in between.

/** Reviews between two cuts, at least 1. */
export const trimInterval = (cap: number): number => Math.max(1, Math.floor(Math.max(0, cap) / 10))

/** Whether to cut now. `before` counts what this engine wrote since the process started, and `added` what it writes now. */
export const crossesTrimBoundary = (before: number, added: number, cap: number): boolean =>
  added > 0 && Math.trunc(before / trimInterval(cap)) !== Math.trunc((before + added) / trimInterval(cap))
