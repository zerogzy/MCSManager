/** Sends a pointer event of the mouse, by default with the primary button down. */
export function pointer(target: Element, type: string, clientX: number, init: object = {}) {
  target.dispatchEvent(
    new PointerEvent(type, {
      pointerId: 1,
      isPrimary: true,
      button: type === "pointermove" ? -1 : 0,
      buttons: type === "pointerup" ? 0 : 1,
      clientX,
      bubbles: true,
      cancelable: true,
      ...init
    })
  );
}

/** jsdom has no pointer capture: keeps track of it like a browser does. */
export function stubPointerCapture() {
  const captured = new WeakMap<Element, Set<number>>();
  Object.assign(Element.prototype, {
    setPointerCapture(this: Element, id: number) {
      captured.set(this, (captured.get(this) ?? new Set()).add(id));
    },
    releasePointerCapture(this: Element, id: number) {
      captured.get(this)?.delete(id);
    },
    hasPointerCapture(this: Element, id: number) {
      return captured.get(this)?.has(id) ?? false;
    }
  });
}
