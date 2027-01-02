/**
 * The form's checks of what is typed into it, for whoever writes the file.
 *
 * A value is checked when its box is left, and EmbedPDF puts every letter
 * into the file as it is typed. So a date that does not exist, still in its
 * box when Save was pressed, was in the saved file; pressing the Save button
 * leaves the box, but the file was read before the check was made
 * (2026-12-31).
 */
export interface FormChecks {
  /** Leaves the box being typed into, when its form checks what it takes: the value in it is then checked as any other. Puts the cursor back where it was on the call it returns. */
  leaveBox(): () => void;
  /** Resolves `true` once no value is waiting to be checked or put back; `false` if one still is after `limitMs`. */
  settled(limitMs: number): Promise<boolean>;
  /** The field whose value was refused since this was last asked, as the person knows it, or null. */
  takeRefused(): string | null;
}
