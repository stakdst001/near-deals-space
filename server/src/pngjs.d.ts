// Minimal typings for pngjs (the package ships no TypeScript types).
// Only the synchronous decode/encode surface used by trimLogo.ts.
declare module "pngjs" {
  export class PNG {
    width: number;
    height: number;
    data: Uint8Array;
    constructor(options?: { width: number; height: number });
    static sync: {
      read(buffer: Uint8Array): PNG;
      write(png: PNG): Uint8Array;
    };
  }
}
