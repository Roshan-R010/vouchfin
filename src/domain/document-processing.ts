import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';

export type ProcessedFile = { buffer: Buffer; mimeType: string };

export async function compressImage(buffer: Buffer, mimeType: string): Promise<ProcessedFile> {
  try {
    const out = await sharp(buffer)
      .rotate()
      .resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 85 })
      .toBuffer();
    if (out.length < buffer.length) return { buffer: out, mimeType: 'image/webp' };
    return { buffer, mimeType };
  } catch {
    return { buffer, mimeType };
  }
}

export async function compressPdf(buffer: Buffer): Promise<ProcessedFile> {
  const mimeType = 'application/pdf';
  const text = buffer.toString('latin1');
  const isSigned = text.includes('/ByteRange'); // /Type /Sig is optional in real signature dictionaries; /ByteRange alone is the reliable marker
  if (isSigned) return { buffer, mimeType };
  try {
    const doc = await PDFDocument.load(buffer);
    const out = await doc.save({ useObjectStreams: true });
    if (out.length < buffer.length) return { buffer: Buffer.from(out), mimeType };
    return { buffer, mimeType };
  } catch {
    return { buffer, mimeType };
  }
}

export async function processDocument(buffer: Buffer, mimeType: string): Promise<ProcessedFile> {
  if (mimeType === 'image/jpeg' || mimeType === 'image/png' || mimeType === 'image/webp') return compressImage(buffer, mimeType);
  if (mimeType === 'application/pdf') return compressPdf(buffer);
  throw new Error('Unsupported document type.');
}
