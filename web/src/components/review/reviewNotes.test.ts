import { describe, expect, it } from 'vitest';
import { reconcileReviewNotesDraft, reconcileNoteSnapshot, readNoteConflict } from './reviewNotes';

describe('Game Review notes while saving and refreshing', () => {
  it('adopts a fresh server value if the player has not edited the draft', () => {
    expect(reconcileReviewNotesDraft('old', 'old', 'new')).toBe('new');
  });

  it('does not discard newer typing when a previous save finally updates the server', () => {
    expect(reconcileReviewNotesDraft('my newer draft', 'old', 'previously saved draft'))
      .toBe('my newer draft');
  });

  it('keeps a draft already matching the just-saved server value', () => {
    expect(reconcileReviewNotesDraft('saved', 'old', 'saved')).toBe('saved');
  });
});

describe('versioned note snapshots', () => {
  const base = { notes: 'confirmed', revision: 4 };
  it('ignores older read completions and never rebases a dirty draft onto a newer edit', () => {
    expect(reconcileNoteSnapshot(base,'draft',{notes:'older',revision:3})).toBe('ignore');
    expect(reconcileNoteSnapshot(base,'draft',{notes:'external',revision:5})).toBe('conflict');
    expect(reconcileNoteSnapshot(base,'confirmed',{notes:'external',revision:5})).toBe('adopt');
    expect(reconcileNoteSnapshot(base,'external',{notes:'external',revision:5})).toBe('adopt');
    expect(reconcileNoteSnapshot(base,'confirmed',{notes:'unexpected',revision:4})).toBe('conflict');
  });
  it('only accepts a well-formed conflict response', () => {
    expect(readNoteConflict({status:409,data:{error:'notes_conflict',notes:'saved',notes_revision:7}})).toEqual({notes:'saved',revision:7});
    expect(readNoteConflict({status:403,data:{error:'notes_conflict',notes:'foreign',notes_revision:7}})).toBeNull();
    expect(readNoteConflict({status:409,data:{error:'notes_conflict',notes:'saved',notes_revision:NaN}})).toBeNull();
  });
});
