import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { imageDimensions } from './playtest-capture.js';
import { MAX_IMAGE_BYTES } from './window-capture.js';

export const REVIEW_KINDS = ['scene', 'hud'];
export const MAX_REFERENCE_PATH_LENGTH = 4096;

const FORMATS = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg' };

function isCompletePng(bytes) {
  if (bytes.length < 45 || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') return false;
  let hasImageData = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    offset += length + 12;
    if (offset > bytes.length || type === 'acTL') return false;
    if (type === 'IDAT' && length > 0) hasImageData = true;
    if (type === 'IEND') return hasImageData && length === 0 && offset === bytes.length;
  }
  return false;
}

function isCompleteJpeg(bytes) {
  if (bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return false;
  for (let offset = 2; offset + 3 < bytes.length;) {
    if (bytes[offset++] !== 0xff) return false;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (offset + 2 > bytes.length || marker === 0xd9) return false;
    if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length - 2) return false;
    if (marker === 0xda) return length >= 6 && offset + length < bytes.length - 2;
    offset += length;
  }
  return false;
}

export async function readLocalReference(path) {
  if (typeof path !== 'string' || !path.trim() || path.length > MAX_REFERENCE_PATH_LENGTH || path.includes('\0')
    || /^[a-z][a-z\d+.-]*:\/\//i.test(path) || /^[\\/]{2}/.test(path)) throw new Error('reference_path_invalid');
  const format = FORMATS[extname(path).toLowerCase()];
  if (!format) throw new Error('reference_requires_png_or_jpeg');

  // A nonblocking open avoids waiting on a FIFO before we can verify the descriptor.
  const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    .catch(() => { throw new Error('reference_file_unavailable'); });
  let bytes;
  try {
    const info = await handle.stat().catch(() => { throw new Error('reference_file_unavailable'); });
    if (!info.isFile() || info.size === 0) throw new Error('reference_file_unavailable');
    if (info.size > MAX_IMAGE_BYTES) throw new Error('reference_image_too_large');

    // Read at most one byte beyond the measured file to detect growth without an unbounded read.
    const buffer = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
        .catch(() => { throw new Error('reference_file_unavailable'); });
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw new Error('reference_file_changed');
    bytes = buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
  const dimensions = (() => {
    try { return imageDimensions(bytes); } catch { throw new Error('reference_image_invalid'); }
  })();
  if (dimensions.mimeType !== `image/${format}` || !(format === 'png' ? isCompletePng(bytes) : isCompleteJpeg(bytes))) {
    throw new Error('reference_image_invalid');
  }
  if ([dimensions.width, dimensions.height].some(size => size < 280 || size > 1568)) throw new Error('reference_dimensions_out_of_range');
  return { bytes, format };
}
