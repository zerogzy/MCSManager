export function findParentWithClass(element: HTMLElement, className: string): HTMLElement | null {
  if (element.classList.contains(className)) {
    return element;
  }
  let parentElement = element.parentElement;

  while (parentElement !== null) {
    if (parentElement.classList.contains(className)) {
      return parentElement;
    }
    parentElement = parentElement.parentElement;
  }

  return null;
}

/**
 * Scrolls every container of the element back to its top. The app scrolls inside its
 * mount point (or the sidebar layout's main area), not the window, and the router keeps
 * that position when it shows a new page.
 */
export function scrollContainersToTop(element: HTMLElement) {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent.scrollTop > 0) parent.scrollTop = 0;
  }
}

export function closeAppLoading() {
  (window as any).closeLoadingContainer();
}

export function setLoadingTitle(title: string) {
  (window as any).setLoadingTitle(title);
}

export function setAppLoadingError(error: string) {
  (window as any).setAppLoadingError(error);
}
