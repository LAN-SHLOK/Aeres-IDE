import { sameText } from './paths.js'

/**
 * The status of a file once the AI has finished with it. When it changed nothing there is
 * nothing to accept: offering Accept only led to "There is no new code to save".
 */
export function finishedStatus(originalCode, fixedCode) {
  return !fixedCode || sameText(fixedCode, originalCode) ? 'unchanged' : 'review'
}

export const DONE_STATUSES = ['accepted', 'rejected', 'error', 'unchanged']
