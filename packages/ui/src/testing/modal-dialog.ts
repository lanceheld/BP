/**
 * jsdom has no `showModal()` or `close()` on `<dialog>`. Minimal versions: they open and close, move the focus like a
 * browser, and report `close` later, in a task. Returns a function that removes them.
 */
export function installModalDialog(): () => void {
  const prototype = HTMLDialogElement.prototype;
  const original = { showModal: prototype.showModal, close: prototype.close };
  const previous = new WeakMap<HTMLDialogElement, Element | null>();
  prototype.showModal = function () {
    if (this.open) {
      throw new DOMException('already open', 'InvalidStateError');
    }
    previous.set(this, document.activeElement);
    this.setAttribute('open', '');
    const marked = this.querySelector<HTMLElement>('[autofocus]') ?? this.querySelector('button');
    marked?.focus();
  };
  prototype.close = function () {
    if (!this.open) {
      return;
    }
    this.removeAttribute('open');
    const before = previous.get(this);
    if (before instanceof HTMLElement && before.isConnected) {
      before.focus();
    } else if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setTimeout(() => this.dispatchEvent(new Event('close')));
  };
  return () => {
    Object.assign(prototype, original);
  };
}
