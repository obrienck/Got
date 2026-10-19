// src/main/undo-history.test.ts
// Exercises UndoHistory against real temporary git repositories.

import { mkdtemp, rm, writeFile, readFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { simpleGit, type SimpleGit } from 'simple-git'
import { UndoHistory, UndoRefusedError } from './undo-history'

let dir: string
let git: SimpleGit
let history: UndoHistory

const head = async (): Promise<string> => (await git.revparse(['HEAD'])).trim()
const branch = async (): Promise<string> => (await git.raw(['branch', '--show-current'])).trim()

async function commitFile(name: string, content: string, message: string): Promise<void> {
  await writeFile(join(dir, name), content)
  await git.add(name)
  await git.commit(message)
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'got-undo-'))
  git = simpleGit(dir)
  await git.raw(['init', '-b', 'main'])
  await git.addConfig('user.name', 'Test')
  await git.addConfig('user.email', 'test@example.com')
  await git.addConfig('commit.gpgsign', 'false')
  await commitFile('a.txt', 'one\n', 'first')
  history = new UndoHistory(git)
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('commit', () => {
  it('undo keeps the changes staged and redo restores the commit', async () => {
    const before = await head()
    await history.trackCommit(async () => {
      await writeFile(join(dir, 'a.txt'), 'two\n')
      await git.add('a.txt')
      return git.commit('second')
    })
    const after = await head()
    expect(history.getState().undoLabel).toMatch(/^commit '[0-9a-f]{7} second'$/)

    expect(await history.undo()).toMatch(/^Undid commit/)
    expect(await head()).toBe(before)
    expect(await branch()).toBe('main')
    const status = await git.status()
    expect(status.staged).toEqual(['a.txt'])
    expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('two\n')
    expect(history.getState()).toEqual({
      undoLabel: null,
      redoLabel: expect.stringMatching(/second/)
    })

    await history.redo()
    expect(await head()).toBe(after)
    expect((await git.status()).isClean()).toBe(true)
  })

  it('never touches unrelated uncommitted work', async () => {
    await history.trackCommit(() => commitFile('b.txt', 'b\n', 'add b'))
    await writeFile(join(dir, 'a.txt'), 'dirty edit\n')
    await history.undo()
    expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('dirty edit\n')
    expect(await readFile(join(dir, 'b.txt'), 'utf8')).toBe('b\n')
  })

  it('refuses when HEAD moved outside Got', async () => {
    await history.trackCommit(() => commitFile('b.txt', 'b\n', 'add b'))
    await commitFile('c.txt', 'c\n', 'external commit')
    const external = await head()
    await expect(history.undo()).rejects.toBeInstanceOf(UndoRefusedError)
    await expect(history.undo()).rejects.toThrow(/changed outside Got/)
    expect(await head()).toBe(external)
    // The entry stays so the user can see what couldn't be undone
    expect(history.getState().undoLabel).toMatch(/add b/)
  })

  it('records nothing when the commit made no change', async () => {
    await history.trackCommit(() => git.commit('nothing staged'))
    expect(history.getState().undoLabel).toBeNull()
  })

  it('undoing the root commit leaves an unborn branch with files staged', async () => {
    const fresh = await mkdtemp(join(tmpdir(), 'got-undo-root-'))
    try {
      const g = simpleGit(fresh)
      await g.raw(['init', '-b', 'main'])
      await g.addConfig('user.name', 'Test')
      await g.addConfig('user.email', 'test@example.com')
      await g.addConfig('commit.gpgsign', 'false')
      const h = new UndoHistory(g)
      await writeFile(join(fresh, 'r.txt'), 'root\n')
      await h.trackCommit(async () => {
        await g.add('r.txt')
        return g.commit('root')
      })
      await h.undo()
      // simple-git resolves quiet failures with empty output
      expect((await g.raw(['rev-parse', '--verify', '-q', 'HEAD'])).trim()).toBe('')
      expect((await g.status()).created).toEqual(['r.txt'])
      await h.redo()
      expect((await g.log()).latest?.message).toBe('root')
    } finally {
      await rm(fresh, { recursive: true, force: true })
    }
  })
})

describe('checkout', () => {
  beforeEach(async () => {
    await git.raw(['branch', 'feature'])
  })

  it('undo returns to the previous branch and redo goes back', async () => {
    await history.trackCheckout(() => git.checkout('feature'))
    expect(history.getState().undoLabel).toBe("checkout 'feature'")
    await history.undo()
    expect(await branch()).toBe('main')
    await history.redo()
    expect(await branch()).toBe('feature')
  })

  it('undo restores a detached HEAD', async () => {
    const sha = await head()
    await git.checkout(['--detach', sha])
    await history.trackCheckout(() => git.checkout('feature'))
    await history.undo()
    expect(await branch()).toBe('')
    expect(await head()).toBe(sha)
  })

  it('refuses when the previous branch moved outside Got', async () => {
    await history.trackCheckout(() => git.checkout('feature'))
    const featureSha = await head()
    // Move main without checking it out
    await git
      .raw(['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'x'])
      .then((sha) => git.raw(['update-ref', 'refs/heads/main', sha.trim()]))
    await expect(history.undo()).rejects.toThrow(/branch 'main' has moved/)
    expect(await branch()).toBe('feature')
    expect(await head()).toBe(featureSha)
  })

  it('refuses when HEAD was switched outside Got', async () => {
    await history.trackCheckout(() => git.checkout('feature'))
    await git.checkout('main')
    await expect(history.undo()).rejects.toThrow(/changed outside Got/)
  })

  it('lets git refuse rather than overwrite local changes', async () => {
    await git.checkout('feature')
    await commitFile('a.txt', 'feature version\n', 'feature edit')
    await history.trackCheckout(() => git.checkout('main'))
    await writeFile(join(dir, 'a.txt'), 'uncommitted\n')
    await expect(history.undo()).rejects.toThrow()
    expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('uncommitted\n')
    expect(await branch()).toBe('main')
    expect(history.getState().undoLabel).toBe("checkout 'main'")
  })
})

describe('create branch', () => {
  it('undo switches back and deletes the branch; redo recreates it', async () => {
    const sha = await head()
    await history.trackCreateBranch('topic', () => git.checkoutLocalBranch('topic'))
    expect(history.getState().undoLabel).toBe("create branch 'topic'")

    await history.undo()
    expect(await branch()).toBe('main')
    expect((await git.branchLocal()).all).not.toContain('topic')

    await history.redo()
    expect(await branch()).toBe('topic')
    expect(await head()).toBe(sha)
  })

  it('refuses to delete a branch that gained commits outside Got', async () => {
    await history.trackCreateBranch('topic', () => git.checkoutLocalBranch('topic'))
    await commitFile('t.txt', 't\n', 'work on topic')
    await expect(history.undo()).rejects.toThrow(/changed outside Got/)
    expect((await git.branchLocal()).all).toContain('topic')
  })

  it('refuses redo when the name has been reused', async () => {
    await history.trackCreateBranch('topic', () => git.checkoutLocalBranch('topic'))
    await history.undo()
    await git.raw(['branch', 'topic'])
    await expect(history.redo()).rejects.toThrow(/already exists/)
  })
})

describe('history', () => {
  it('a new operation clears the redo stack', async () => {
    await history.trackCommit(() => commitFile('b.txt', 'b\n', 'add b'))
    await history.undo()
    expect(history.getState().redoLabel).not.toBeNull()
    await history.trackCommit(() => git.commit('again'))
    expect(history.getState().redoLabel).toBeNull()
  })

  it('undoes several operations in reverse order', async () => {
    const start = await head()
    await history.trackCreateBranch('topic', () => git.checkoutLocalBranch('topic'))
    await history.trackCommit(() => commitFile('b.txt', 'b\n', 'add b'))
    await history.undo() // commit
    await git.raw(['reset', '-q']) // unstage b.txt so the branch switch is clean
    await history.undo() // create branch
    expect(await branch()).toBe('main')
    expect(await head()).toBe(start)
    expect((await git.branchLocal()).all).not.toContain('topic')
  })

  it('reports nothing to undo/redo', async () => {
    await expect(history.undo()).rejects.toThrow('Nothing to undo.')
    await expect(history.redo()).rejects.toThrow('Nothing to redo.')
  })
})
