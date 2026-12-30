// The photo for the car owner. The browser made it smaller already, but nothing
// that a browser says is trusted. The server makes a NEW picture from it, so the
// place, the camera and anything hidden in the file are gone.
import { Buffer } from "node:buffer";

const LARGEST = 1024 * 1024; // bytes, as sent
const LARGEST_SAVED = 400 * 1024; // bytes. The database has the same rule.
const MOST_PIXELS = 16_000_000;
/** The longest side and the quality. The first one that is small enough counts. */
const TRIES = [
  [1600, 80],
  [1600, 60],
  [1200, 60],
  [800, 60],
  [600, 50],
];
/** The largest form with a photo: as text it is a third larger. */
export const LARGEST_PHOTO_FORM = 1_500_000;

const PROBLEMS = {
  tooLarge: "The photo is too large: at most 1 MB.",
  tooManyPixels: "The photo has too many pixels.",
  notAPhoto:
    "The photo can't be used: it is not a JPEG image, or it is damaged.",
  noProgram: "Photos can't be used in the app right now.",
};

/**
 * Loaded only when there is a photo. Without it, everything else still works.
 * @returns {Promise<typeof import("sharp") | null>}
 */
async function loadSharp() {
  try {
    const { default: sharp } = await import("sharp");
    sharp.cache(false);
    return sharp;
  } catch {
    return null;
  }
}

/**
 * The picture to save, or why there is none.
 * @param {string} text the photo as base64url
 * @returns {Promise<{ photo?: { picture: Uint8Array<ArrayBuffer>, width: number, height: number }, problem?: string }>}
 */
export async function makePhoto(text) {
  if ((text.length * 3) / 4 > LARGEST) return { problem: PROBLEMS.tooLarge };
  const sent = Buffer.from(text, "base64url");
  // Only a JPEG is given to the image program at all. Ours always is one.
  if (sent.subarray(0, 3).toString("hex") !== "ffd8ff")
    return { problem: PROBLEMS.notAPhoto };
  const sharp = await loadSharp();
  if (!sharp) return { problem: PROBLEMS.noProgram };
  try {
    for (const [side, quality] of TRIES) {
      // The number of pixels is read from the start of the file. With too many,
      // it stops there, before the image is unpacked.
      const { data, info } = await sharp(sent, {
        limitInputPixels: MOST_PIXELS,
      })
        .timeout({ seconds: 20 })
        .autoOrient()
        .resize({
          width: side,
          height: side,
          fit: "inside",
          withoutEnlargement: true,
        })
        .jpeg({ quality })
        .toBuffer({ resolveWithObject: true });
      if (data.length <= LARGEST_SAVED)
        return {
          photo: {
            picture: new Uint8Array(data),
            width: info.width,
            height: info.height,
          },
        };
    }
    return { problem: PROBLEMS.tooLarge };
  } catch (error) {
    // Its words are not shown or logged.
    return {
      problem: /pixel limit/.test(String(error))
        ? PROBLEMS.tooManyPixels
        : PROBLEMS.notAPhoto,
    };
  }
}
