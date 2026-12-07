// src/renderer/src/lib/branch-filter.ts
// Filtering for the branch lists. Case-insensitive; every whitespace-separated
// word in the query has to appear somewhere in the name, in any order, so
// "login feat" finds "feature/login-page".

export function matchesBranchQuery(name: string, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = name.toLowerCase()
  return words.every((w) => haystack.includes(w))
}

export function filterBranches(names: string[], query: string): string[] {
  if (!query.trim()) return names
  return names.filter((n) => matchesBranchQuery(n, query))
}
