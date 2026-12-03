import { createHash } from 'node:crypto';
import { parentPort, workerData } from 'node:worker_threads';
import { PNG } from 'pngjs';

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const maxPixels = 20_000_000;

export function pixelDigest(input) {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(pngSignature)
      || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR'
      || bytes[24] !== 8 || bytes[28] !== 0) return null;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || !height || width * height > maxPixels) return null;

  for (let offset = 8; offset + 12 <= bytes.length;) {
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    // Preserve animation and images with potentially different EXIF orientation.
    if (type === 'acTL' || type === 'eXIf') return null;
    offset += bytes.readUInt32BE(offset) + 12;
    if (offset > bytes.length) return null;
  }
  try {
    const image = PNG.sync.read(bytes);
    const corner = Math.min(32, Math.floor(Math.min(width, height) / 20));
    // Clipboard providers may add or remove a small rounded-corner alpha mask.
    // Keep every RGB value and all alpha values outside the four corners.
    for (let y = 0; y < corner; y++) {
      const top = y * width;
      const bottom = (height - 1 - y) * width;
      for (let x = 0; x < corner; x++) {
        image.data[(top + x) * 4 + 3] = 255;
        image.data[(top + width - 1 - x) * 4 + 3] = 255;
        image.data[(bottom + x) * 4 + 3] = 255;
        image.data[(bottom + width - 1 - x) * 4 + 3] = 255;
      }
    }
    return createHash('sha256').update(bytes.subarray(16, 24)).update(image.data).digest('hex');
  } catch {
    return null;
  }
}

if (parentPort) parentPort.postMessage(pixelDigest(workerData));
