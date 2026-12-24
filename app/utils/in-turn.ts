let last: Promise<unknown> = Promise.resolve()

/** Runs one task at a time, in the order they were added. A failed task does not hold up the next. */
export function inTurn<T>(task: () => Promise<T>): Promise<T> {
  const run = last.then(task)
  last = run.catch(() => {})
  return run
}
