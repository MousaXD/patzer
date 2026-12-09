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

/** A reload can interrupt an unsaved note edit after the browser has already
 * accepted keyboard input. Keep one small, account- and game-scoped copy in
 * this tab until the server acknowledges it. The revision is required so a
 * recovered draft never silently overwrites a newer edit from another tab. */
export type RecoverableReviewNoteDraft = { base: NoteSnapshot; draft: string };
const DRAFT_VERSION = 2;
const DRAFT_PREFIX = 'review:notes-draft:v2:';
export type ReviewNoteOwner = { id:number; created_at:string } | undefined;

function draftKey(owner: ReviewNoteOwner, gameId: number): string | null {
  if (!owner || !Number.isSafeInteger(owner.id) || owner.id < 1 || typeof owner.created_at !== 'string' || !owner.created_at ||
      !Number.isSafeInteger(gameId) || gameId < 1) return null;
  return `${DRAFT_PREFIX}${JSON.stringify([owner.id,owner.created_at,gameId])}`;
}

function validSnapshot(value: unknown): value is NoteSnapshot {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<NoteSnapshot>;
  return typeof v.notes === 'string' && v.notes.length <= 4000 &&
    Number.isSafeInteger(v.revision) && v.revision! >= -1;
}

export function readReviewNoteDraft(owner: ReviewNoteOwner, gameId: number): RecoverableReviewNoteDraft | null {
  const key = draftKey(owner, gameId);
  if (!key) return null;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw || raw.length > 8500) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as Record<string, unknown>;
    if (record.version !== DRAFT_VERSION || !validSnapshot(record.base) ||
      typeof record.draft !== 'string' || record.draft.length > 4000 || record.draft === record.base.notes) return null;
    return { base: record.base, draft: record.draft };
  } catch { return null; } // Private/disabled browser storage must not block the editor.
}

export function writeReviewNoteDraft(owner: ReviewNoteOwner, gameId: number, value: RecoverableReviewNoteDraft | null) {
  const key = draftKey(owner, gameId);
  if (!key) return;
  try {
    if (!value || value.draft === value.base.notes) sessionStorage.removeItem(key);
    else if (validSnapshot(value.base) && value.draft.length <= 4000)
      sessionStorage.setItem(key, JSON.stringify({ version: DRAFT_VERSION, ...value }));
  } catch { /* Storage quota/private browser: ordinary save and conflict UI remain usable. */ }
}

export function recoverReviewNoteDraft(
  owner: ReviewNoteOwner, gameId: number, current: NoteSnapshot,
): { draft: string; base: NoteSnapshot | null; conflict: NoteSnapshot | null; recovered: boolean } {
  const stored = readReviewNoteDraft(owner, gameId);
  if (!stored) return { draft: current.notes, base: null, conflict: null, recovered: false };
  // A pending save may have succeeded immediately before a reload. Never
  // re-offer a draft that is already the server's acknowledged text.
  if (stored.draft === current.notes) {
    writeReviewNoteDraft(owner, gameId, null);
    return { draft: current.notes, base: null, conflict: null, recovered: false };
  }
  const changed = current.revision !== stored.base.revision || current.notes !== stored.base.notes;
  return { draft: stored.draft, base: stored.base, conflict: changed ? current : null, recovered: true };
}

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
