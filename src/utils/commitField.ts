/** Suggestion lists that put their pick into the field being typed in, so it has to stay focused. */
const KEEPS_FOCUS = '.formula-autocomplete-popup, .gn-sim-suggest';

const isTextField = (el: Element | null): el is HTMLElement =>
  el instanceof HTMLElement && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);

/**
 * Finishes the text field being typed in, so that it saves. Fields save when they lose focus, and
 * the browser doesn't report that if the field is removed first, or if the press that would have
 * moved focus is cancelled (as the canvas does). Call this before either happens.
 */
export const commitFocusedField = (within?: Element | null) => {
  const field = document.activeElement;
  if (!isTextField(field) || (within !== undefined && !within?.contains(field))) return;
  field.blur();
};

/** For a press on `target`: finishes the field being typed in, unless the press belongs to it. */
export const commitFieldOnPress = (target: EventTarget | null) => {
  const field = document.activeElement;
  if (!(target instanceof Element) || !isTextField(field)) return;
  if (field.contains(target) || target.closest(KEEPS_FOCUS)) return;
  // Notes and captions save on their own, and keep their selection for the formatting tools.
  if (field.isContentEditable && !field.classList.contains('table-cell')) return;
  field.blur();
};
