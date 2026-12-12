// Host-only logo trimming. Portable action code cannot decode
// images (no Bun.Image, no Node modules), so fetchImageToBlob in
// actions.ts sends logo bytes here through this contract and stores
// the trimmed PNG it gets back. Signage photos never come here.
// When no privileged host is available, the action stores the
// original logo bytes untrimmed instead of failing.

import {
definePrivilegedContracts,
definePrivilegedHandlers,
z,
} from "@hatch/space-sdk";
import { trimLogoImage } from "./trimLogo";

export const imageContracts = definePrivilegedContracts({
  trimLogoImage: {
    request: z.object({
      dataBase64: z.string(),
      contentType: z.string(),
    }),
    response: z.object({
      pngBase64: z.string().nullable(),
      trimmed: z.boolean(),
    }),
    timeoutMs: 30000,
  },
});

export const imageHandlers = definePrivilegedHandlers(imageContracts, {
  async trimLogoImage({ dataBase64, contentType }) {
    try {
      const bytes = new Uint8Array(Buffer.from(dataBase64, "base64"));
      const result = await trimLogoImage(bytes, contentType);
      if (!result) return { pngBase64: null, trimmed: false };
      return {
        pngBase64: Buffer.from(result.bytes).toString("base64"),
        trimmed: result.trimmed,
      };
    } catch {
      return { pngBase64: null, trimmed: false };
    }
  },
});
