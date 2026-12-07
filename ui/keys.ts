/** A key press meant for a text field, a combobox or a dialog: bare-key shortcuts leave it alone (a modifier or Esc still acts). */
export const typing = (e: KeyboardEvent) =>
  (e.target as Element).closest?.("input, textarea, select, [contenteditable], [role=combobox], [role=dialog], [role=alertdialog]") != null;
