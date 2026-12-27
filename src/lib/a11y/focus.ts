// Where the keyboard focus goes when the app opens a panel, and when what had the focus leaves the page.
// Without this the browser drops it on <body>: the next Tab starts from the top and a screen reader goes quiet.

/** What had the focus when the first panel opened: closing gives it back. */
let opener: HTMLElement | null = null;

const isShown = (el: HTMLElement) => el.isConnected && el.getClientRects().length > 0;

/** Moves the focus to the heading of the panel that has just opened, so it is read and Tab goes on from there. */
export function focusPanel(heading: HTMLElement) {
  const before = document.activeElement;
  // From one panel to another, what opened the first one still counts.
  if (before instanceof HTMLElement && before !== document.body && !before.closest("section")) opener = before;
  heading.focus();
}

function home(): HTMLElement | null {
  const search = document.querySelector<HTMLElement>("input[role=combobox]");
  const target = opener && isShown(opener) ? opener : search;
  // On a touch screen the focus on a text field brings the keyboard up over the map.
  if (target === search && window.matchMedia("(pointer: coarse)").matches) return document.querySelector("h1");
  return target;
}

/**
 * Watches `root`: when the element with the focus is removed, the focus goes to the heading of the panel it
 * was in or, if the panel is gone too, back to what opened it. Returns what stops the watching.
 */
export function keepFocus(root: HTMLElement): () => void {
  let path: Element[] = [];
  const remember = (e: FocusEvent) => {
    path = [];
    for (let el = e.target as Element | null; el; el = el.parentElement) path.push(el);
  };
  const observer = new MutationObserver(() => {
    if (path.length === 0 || path[0].isConnected) return;
    const panel = path.find((el) => el.isConnected && el.matches("section"));
    path = [];
    if (document.activeElement !== document.body) return;
    (panel?.querySelector<HTMLElement>("h2") ?? home())?.focus();
  });
  root.addEventListener("focusin", remember);
  observer.observe(root, { childList: true, subtree: true });
  return () => {
    root.removeEventListener("focusin", remember);
    observer.disconnect();
  };
}
