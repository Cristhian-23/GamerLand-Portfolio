import crypto from 'node:crypto';
import { HttpError } from './validation.js';

export const evidenceVersion = filename => crypto.createHash('sha256').update(String(filename)).digest('hex').slice(0,16);

export function imageFiles(files) {
  if (!files?.length) throw new HttpError(400, 'Adjunta por lo menos una foto');
  return files.map(file => {
    const b = file.buffer;
    let extension; let mime;
    if (b.length >= 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) { extension = '.jpg'; mime = 'image/jpeg'; }
    else if (b.length >= 24 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && b.subarray(12, 16).toString('ascii') === 'IHDR') { extension = '.png'; mime = 'image/png'; }
    else if (b.length >= 20 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' && ['VP8 ', 'VP8L', 'VP8X'].includes(b.subarray(12, 16).toString('ascii'))) { extension = '.webp'; mime = 'image/webp'; }
    else throw new HttpError(400, 'Sólo se permiten imágenes JPEG, PNG y WebP válidas');
    return { buffer: b, filename: `${crypto.randomUUID()}${extension}`, mime };
  });
}
