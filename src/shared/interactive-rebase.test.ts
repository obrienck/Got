import { describe, expect, it } from 'vitest'
import {
  defaultGroupMessage,
  groupNeedsMessage,
  planGroups,
  validatePlan,
  withGroupMessages,
  type RebaseCommit,
  type RebasePlanEntry
} from './interactive-rebase'

const hashes = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40), 'd'.repeat(40)]

function plan(...actions: RebasePlanEntry['action'][]): RebasePlanEntry[] {
  return actions.map((action, i) => ({ hash: hashes[i], action }))
}

describe('planGroups', () => {
  it('folds squash/fixup into the previous kept commit, skipping drops', () => {
    expect(planGroups(plan('pick', 'drop', 'squash', 'reword'))).toEqual([
      { head: 0, members: [2] },
      { head: 3, members: [] }
    ])
  })
})

describe('groupNeedsMessage', () => {
  it('is true for reword or any squash, false for plain fixups', () => {
    const entries = plan('pick', 'fixup', 'reword', 'squash')
    const [first, second] = planGroups(entries)
    expect(groupNeedsMessage(first, entries)).toBe(false)
    expect(groupNeedsMessage(second, entries)).toBe(true)
  })
})

describe('defaultGroupMessage', () => {
  it('joins the head and squashed messages, leaving fixups out', () => {
    const commits = new Map<string, RebaseCommit>(
      ['one', 'two', 'three'].map((m, i) => [
        hashes[i],
        { hash: hashes[i], subject: m, message: `${m}\n`, author: 'x', date: '' }
      ])
    )
    const entries = plan('pick', 'fixup', 'squash')
    expect(defaultGroupMessage(planGroups(entries)[0], entries, commits)).toBe('one\n\nthree')
  })
})

describe('validatePlan', () => {
  const expected = hashes.slice(0, 3)

  it('accepts a plain plan', () => {
    expect(validatePlan(plan('pick', 'pick', 'pick'), expected)).toBeNull()
  })

  it('rejects a first kept commit that is squash or fixup', () => {
    expect(validatePlan(plan('squash', 'pick', 'pick'), expected)).toMatch(/first kept commit/)
    expect(validatePlan(plan('drop', 'fixup', 'pick'), expected)).toMatch(/first kept commit/)
  })

  it('rejects dropping everything', () => {
    expect(validatePlan(plan('drop', 'drop', 'drop'), expected)).toMatch(/at least one/)
  })

  it('needs a message for reworded and squashed groups', () => {
    expect(validatePlan(plan('reword', 'pick', 'pick'), expected)).toMatch(/message/)
    const withMessage = plan('pick', 'squash', 'pick')
    withMessage[0].message = 'combined'
    expect(validatePlan(withMessage, expected)).toBeNull()
  })

  it('rejects missing, duplicated or unknown commits', () => {
    expect(validatePlan(plan('pick', 'pick'), expected)).toMatch(/every commit/)
    const dup = plan('pick', 'pick', 'pick')
    dup[2].hash = dup[0].hash
    expect(validatePlan(dup, expected)).toMatch(/every commit/)
    expect(validatePlan(plan('pick', 'pick', 'pick', 'pick').slice(1), expected)).toMatch(
      /every commit/
    )
  })
})

describe('withGroupMessages', () => {
  const commits = new Map<string, RebaseCommit>(
    ['one', 'two', 'three'].map((m, i) => [
      hashes[i],
      { hash: hashes[i], subject: m, message: m, author: 'x', date: '' }
    ])
  )

  it('fills defaults only where a message is needed, preferring edits', () => {
    const entries = plan('pick', 'squash', 'reword')
    const result = withGroupMessages(entries, { [hashes[2]]: 'edited' }, commits)
    expect(result.map((e) => e.message)).toEqual(['one\n\ntwo', undefined, 'edited'])
    expect(withGroupMessages(plan('pick', 'fixup', 'pick'), {}, commits)[0].message).toBeUndefined()
  })
})
