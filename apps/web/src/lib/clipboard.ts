/**
 * Copies text, including inside in-app browsers such as X's on iOS and Android. False means nothing worked.
 *
 * Those browsers may lack the Clipboard API, reject it, or never answer. The older route only works during the tap itself,
 * so it runs first, and the newer one follows without having to succeed.
 */
export async function copyText(text: string): Promise<boolean> {
  const copied = copySelection(text);
  try {
    const answer = await Promise.race([
      navigator.clipboard.writeText(text).then(() => true),
      new Promise<false>((resolve) => { setTimeout(() => resolve(false), 1000); }),
    ]);
    return answer || copied;
  } catch { return copied; }
}

/** The listener fixes the payload to the exact text, and proves that the browser really ran the copy. */
function copySelection(text: string): boolean {
  let sent = false;
  const onCopy = (e: ClipboardEvent) => {
    if (!e.clipboardData) return;
    e.clipboardData.setData('text/plain', text);
    e.preventDefault();
    e.stopImmediatePropagation();
    sent = true;
  };
  const focused = document.activeElement;
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  // 16px stops iOS from zooming in. Fixed, so focusing it doesn't scroll the page.
  field.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
  document.body.append(field);
  field.focus({ preventScroll: true });
  field.setSelectionRange(0, text.length);
  document.addEventListener('copy', onCopy, true);
  try { return document.execCommand('copy') && sent; } catch { return false; } finally {
    document.removeEventListener('copy', onCopy, true);
    field.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}
