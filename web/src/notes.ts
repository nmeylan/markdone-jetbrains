let notesListOn = true;
let noteRangesOn = true;

/** Returns true when a value changed. */
export function setNoteSettings(notesList: boolean, noteRanges: boolean): boolean {
  if (notesList === notesListOn && noteRanges === noteRangesOn) return false;
  notesListOn = notesList;
  noteRangesOn = noteRanges;
  return true;
}

export function notesListEnabled(): boolean {
  return notesListOn;
}

export function noteRangesEnabled(): boolean {
  return noteRangesOn;
}
