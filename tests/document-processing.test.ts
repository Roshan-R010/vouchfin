import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { compressImage, compressPdf, processDocument } from '../src/domain/document-processing.ts';

async function makeMultiPagePdfFixture(pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([400, 400]);
    page.drawText(`Page ${i + 1} of ${pageCount} — loan agreement filler text.`, { x: 20, y: 380 });
  }
  return Buffer.from(await doc.save());
}

async function makeSignedPdfFixture(): Promise<Buffer> {
  const base = await makeMultiPagePdfFixture(1);
  // Not a cryptographically real signature — compressPdf only does a raw byte-marker
  // scan, so appending the markers it looks for is sufficient to exercise the skip path.
  return Buffer.concat([base, Buffer.from('\n%/Type /Sig /ByteRange [0 1 2 3]\n')]);
}

test('compressImage shrinks an oversized image to <=2000px and WebP', async () => {
  const big = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: '#fff' } }).png().toBuffer();
  const result = await compressImage(big, 'image/png');
  const meta = await sharp(result.buffer).metadata();
  assert.ok(meta.width! <= 2000 && meta.height! <= 2000);
  assert.equal(result.mimeType, 'image/webp');
  assert.ok(result.buffer.length < big.length);
});

test('compressImage keeps the original when re-encoding would be larger', async () => {
  // A heavily-quantized low-quality WebP of noise re-encodes larger at quality 85
  // than it started: this exercises the "keep smaller original" fallback branch.
  const size = 48;
  const noise = Buffer.alloc(size * size * 3);
  for (let i = 0; i < noise.length; i++) noise[i] = Math.floor(Math.random() * 256);
  const lowQuality = await sharp(noise, { raw: { width: size, height: size, channels: 3 } }).webp({ quality: 10 }).toBuffer();
  const result = await compressImage(lowQuality, 'image/webp');
  assert.equal(result.mimeType, 'image/webp');
  assert.deepEqual(result.buffer, lowQuality);
});

function crc32(buf: Buffer): number {
  let crc = ~0;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4); crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}
function makePixelBombPng(): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(0xffff, 0); // width 65535
  ihdrData.writeUInt32BE(0xffff, 4); // height 65535 -> ~4.3 billion pixels, far past sharp's default limitInputPixels
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // color type RGB
  const ihdr = pngChunk('IHDR', ihdrData);
  const iend = pngChunk('IEND', Buffer.alloc(0));
  return Buffer.concat([sig, ihdr, iend]);
}

test('compressImage fails safely on a pixel-flood bomb header', async () => {
  const bomb = makePixelBombPng();
  const result = await compressImage(bomb, 'image/png');
  assert.deepEqual(result.buffer, bomb); // falls back to original rather than throwing/hanging
});

test('compressPdf returns a smaller-or-equal, still-valid PDF with the same page count', async () => {
  const original = await makeMultiPagePdfFixture(5);
  const result = await compressPdf(original);
  const reloaded = await PDFDocument.load(result.buffer);
  assert.equal(reloaded.getPageCount(), 5);
  assert.ok(result.buffer.length <= original.length);
});

test('compressPdf leaves a digitally-signed PDF untouched', async () => {
  const signed = await makeSignedPdfFixture();
  const result = await compressPdf(signed);
  assert.deepEqual(result.buffer, signed);
});

test('compressPdf also skips optimization when only /ByteRange is present (/Type is optional in real signature dictionaries)', async () => {
  const base = await makeMultiPagePdfFixture(1);
  const signedWithoutTypeMarker = Buffer.concat([base, Buffer.from('\n%/ByteRange [0 1 2 3]\n')]);
  const result = await compressPdf(signedWithoutTypeMarker);
  assert.deepEqual(result.buffer, signedWithoutTypeMarker);
});

test('processDocument dispatches by mime type and rejects unknown types', async () => {
  await assert.rejects(() => processDocument(Buffer.from('x'), 'application/zip'));
});
