/** The text on the count badge: the number up to 9, then "9+". */
export function badgeText(count: number): string {
  return count > 9 ? '9+' : String(Math.max(0, Math.floor(count)));
}

/**
 * Draws the red count badge for the Windows taskbar overlay as a PNG data URL (the main process has
 * no canvas). Null when there is nothing to show or no 2D canvas is available.
 */
export function drawBadgeDataUrl(count: number): string | null {
  if (count <= 0 || typeof document === 'undefined') return null;
  const size = 32;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#e5362f';
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2 - 1, 0, Math.PI * 2);
  ctx.fill();
  const text = badgeText(count);
  ctx.fillStyle = '#ffffff';
  ctx.font = `bold ${text.length > 1 ? 17 : 22}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, size / 2, size / 2 + 1);
  return canvas.toDataURL('image/png');
}
