/** A server refresh must not erase typing that happened while an older notes
 * save was in flight. Clean drafts follow the server; edited drafts stay local. */
export function reconcileReviewNotesDraft(
  currentDraft: string,
  lastConfirmedNotes: string,
  incomingNotes: string,
): string {
  return currentDraft === lastConfirmedNotes ? incomingNotes : currentDraft;
}

export type NoteSnapshot = { notes: string; revision: number };

/** Never adopt a stale read response as the base for a new write. A newer
 * revision may replace a clean draft, but must not silently rebase a dirty one. */
export function reconcileNoteSnapshot(base: NoteSnapshot, draft: string, incoming: NoteSnapshot):
  'ignore' | 'adopt' | 'conflict' {
  if (incoming.revision < base.revision) return 'ignore';
  if (incoming.revision === base.revision) return incoming.notes === base.notes ? 'ignore' : 'conflict';
  return draft === base.notes || draft === incoming.notes ? 'adopt' : 'conflict';
}

export function readNoteConflict(error: unknown): NoteSnapshot | null {
  if (!error || typeof error !== 'object') return null;
  const e = error as { status?: unknown; data?: { error?: unknown; notes?: unknown; notes_revision?: unknown } };
  const d = e.data;
  if (e.status !== 409 || d?.error !== 'notes_conflict' || typeof d.notes !== 'string' ||
      typeof d.notes_revision !== 'number' || !Number.isSafeInteger(d.notes_revision) || d.notes_revision < 0) return null;
  return { notes: d.notes, revision: d.notes_revision };
}
