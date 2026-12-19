const imageRatios = new Map<string, readonly [number, number]>([
  ['1:1', [1, 1]],
  ['16:9', [16, 9]],
  ['9:16', [9, 16]],
  ['3:4', [3, 4]],
  ['4:3', [4, 3]],
  ['3:2', [3, 2]],
  ['2:3', [2, 3]],
  ['5:4', [5, 4]],
  ['4:5', [4, 5]],
  ['2:1', [2, 1]],
  ['1:2', [1, 2]],
  ['21:9', [7, 3]],
  ['9:21', [3, 7]],
]);

export const FIXED_IMAGE_RATIOS = [...imageRatios.keys()];

export function imageSizeForRatio(ratio: string, pixelBudget: number, alignment: number, maxEdge = Infinity): string | undefined {
  const parts = imageRatios.get(ratio);
  if (!parts) return undefined;
  const [w, h] = parts;
  const scale = alignment * Math.floor(Math.min(Math.sqrt(pixelBudget / (w * h)), maxEdge / Math.max(w, h)) / alignment);
  return `${w * scale}x${h * scale}`;
}
