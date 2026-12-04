/*
 * Notes list: a floating panel at the top right of the editor with one entry per note. A click on an
 * entry puts the note line at the top of the view and the caret at the start of the note text.
 * The panel is in `view.dom`, outside the scroller: it does not scroll with the text.
 */
import type { Extension, Text } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';

import { type Note, notePrefixEnd, notesField, notesListEnabled, notesUpdated } from './notes';

/** Collapsed state of the panel for the page session; default expanded. */
let collapsed = false;

class NotesPanel {
  private readonly panel: HTMLElement;
  private readonly toggle: HTMLButtonElement;
  private readonly list: HTMLElement;

  constructor(readonly view: EditorView) {
    this.panel = document.createElement('div');
    this.panel.className = 'md-notes';
    this.panel.classList.toggle('md-notes-collapsed', collapsed);
    // The panel never takes the focus from the editor.
    this.panel.addEventListener('mousedown', keepEditorFocus);
    this.toggle = document.createElement('button');
    this.toggle.type = 'button';
    this.toggle.className = 'md-notes-toggle';
    this.toggle.addEventListener('click', () => this.toggleCollapsed());
    this.list = document.createElement('div');
    this.list.className = 'md-notes-list';
    this.list.addEventListener('click', (event) => this.onEntryClick(event));
    this.panel.append(this.toggle, this.list);
    view.dom.appendChild(this.panel);
    this.sync();
  }

  update(update: ViewUpdate): void {
    if (notesUpdated(update)) this.sync();
  }

  destroy(): void {
    this.panel.remove();
  }

  private sync(): void {
    const notes = this.view.state.field(notesField);
    const hidden = !notesListEnabled() || notes.length === 0;
    if (this.panel.hidden !== hidden) this.panel.hidden = hidden;
    if (hidden) return;
    setText(this.toggle, `Notes (${notes.length})`);
    syncEntries(this.list, this.view.state.doc, notes);
  }

  private toggleCollapsed(): void {
    collapsed = !collapsed;
    this.panel.classList.toggle('md-notes-collapsed', collapsed);
  }

  private onEntryClick(event: MouseEvent): void {
    const entry = (event.target as Element).closest('.md-notes-entry');
    if (!(entry instanceof HTMLElement)) return;
    // Read from the field at click time: the positions are mapped through the edits since the last sync.
    const note = this.view.state.field(notesField)[Number(entry.dataset['index'])];
    if (note !== undefined) goToNote(this.view, note);
  }
}

function keepEditorFocus(event: MouseEvent): void {
  event.preventDefault();
}

function setText(element: Element, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

function createEntry(index: number): HTMLElement {
  const entry = document.createElement('div');
  entry.className = 'md-notes-entry';
  entry.dataset['index'] = String(index);
  const line = document.createElement('span');
  line.className = 'md-notes-line';
  const text = document.createElement('span');
  text.className = 'md-notes-text';
  entry.append(line, text);
  return entry;
}

/** One entry per note: reuses entries, writes a text only when it changed, removes extra entries. */
function syncEntries(list: HTMLElement, doc: Text, notes: readonly Note[]): void {
  const entries = list.children;
  for (let index = 0; index < notes.length; index++) {
    const note = notes[index] as Note;
    let entry = entries[index];
    if (entry === undefined) {
      entry = createEntry(index);
      list.appendChild(entry);
    }
    setText(entry.firstElementChild as Element, lineLabel(doc, note));
    setText(entry.lastElementChild as Element, note.text);
  }
  while (entries.length > notes.length) list.lastElementChild?.remove();
}

/** `L12`, or `L12–L22` when the note has a range. */
function lineLabel(doc: Text, note: Note): string {
  const line = doc.lineAt(note.from).number;
  if (note.rangeFrom < 0) return `L${line}`;
  return `L${doc.lineAt(note.rangeFrom).number}–L${doc.lineAt(note.rangeTo).number}`;
}

function goToNote(view: EditorView, note: Note): void {
  const line = view.state.doc.lineAt(note.from);
  const textStart = notePrefixEnd(line.text) || (line.text.startsWith('> ') ? 2 : 1);
  const caret = line.from + Math.min(textStart, line.length);
  view.dispatch({ selection: { anchor: caret }, effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 0 }) });
  view.focus();
}

export const notesPanel: Extension = ViewPlugin.fromClass(NotesPanel);
