declare module 'gifenc' {
  export function GIFEncoder(): {
    bytes: () => Uint8Array<ArrayBuffer>
    finish: () => void
    writeFrame: (
      indices: Uint8Array,
      width: number,
      height: number,
      options: { delay: number; palette: number[][]; repeat: number },
    ) => void
  }

  export function quantize(
    rgba: Uint8ClampedArray,
    maxColors: number,
  ): number[][]

  export function applyPalette(
    rgba: Uint8ClampedArray,
    palette: number[][],
  ): Uint8Array
}
