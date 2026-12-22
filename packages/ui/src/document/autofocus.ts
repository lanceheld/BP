/** `showModal()` focuses the element with this attribute. React's `autoFocus` sets none, and focuses too early. */
export function markAutofocus(element: HTMLElement | null): void {
  element?.setAttribute('autofocus', '');
}
