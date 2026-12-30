/**
 * Questions a panel shows while an action waits for the answer (login, remote, identity).
 * When the panel closes, cancelAll() answers every open question with null. The waiting
 * action then ends normally, and "Pushing..." does not stay in the status bar forever (GIT-13).
 */
export function createPromptRegistry() {
  const pending = new Set()
  return {
    /** show(resolve) displays the question; the promise gets the answer, or null when cancelled. */
    ask(show) {
      return new Promise((resolve) => {
        const answer = (value) => {
          if (!pending.delete(answer)) return // answered already
          resolve(value)
        }
        pending.add(answer)
        show(answer)
      })
    },
    cancelAll() {
      for (const answer of [...pending]) answer(null)
    },
    get open() { return pending.size },
  }
}
