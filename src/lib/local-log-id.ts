/**
 * Unique id for client-side log rows.
 *
 * The import page appends log entries while a step runs. Using
 * `Date.now()` as the id produced duplicates whenever two entries landed in
 * the same millisecond — React then aborted the render with
 * "Encountered two children with the same key".
 *
 * The counter makes the id unique inside the page session.
 */
let sequence = 0;

export function createLocalLogId(): string {
  sequence += 1;
  return `local-${Date.now()}-${sequence}`;
}
