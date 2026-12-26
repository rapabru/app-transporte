/** WCAG contrast between two "#rrggbb" colours, from 1 to 21. */
export function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const [r, g, blue] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * blue;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** `text` if it can be read over `background` (4.5, WCAG AA), or else black or white: one of the two always can. */
export function readableText(background: string, text: string): string {
  if (contrast(background, text) >= 4.5) return text;
  return contrast(background, "#ffffff") >= 4.5 ? "#ffffff" : "#000000";
}
