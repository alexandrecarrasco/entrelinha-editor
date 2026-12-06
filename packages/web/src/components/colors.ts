const COLORS = ["#d1242f", "#0969da", "#1a7f37", "#8250df", "#bf8700", "#bc4c00", "#1b7c83", "#cf222e"];

/** The same colour the server gives this user's cursor. */
export function userColor(userId: string) {
  let h = 0;
  for (const c of userId) h = (h * 31 + c.charCodeAt(0)) | 0;
  return COLORS[Math.abs(h) % COLORS.length]!;
}
