// In-process pub/sub for live Server-Sent Events on snippet runs.

import type { SnippetRun } from "./db.ts";

type RunListener = (run: SnippetRun) => void;

const listeners = new Map<number, Set<RunListener>>();

export function subscribeRuns(snippetId: number, listener: RunListener): () => void {
  let set = listeners.get(snippetId);
  if (!set) {
    set = new Set();
    listeners.set(snippetId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) listeners.delete(snippetId);
  };
}

export function publishRun(snippetId: number, run: SnippetRun): void {
  const set = listeners.get(snippetId);
  if (!set) return;
  for (const listener of set) {
    try {
      listener(run);
    } catch {
      // Ignore closed subscriber streams.
    }
  }
}
