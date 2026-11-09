function supabaseUrl(): string {
  const url = process.env.SUPABASE_URL;
  if (!url) throw new Error('SUPABASE_URL is not configured.');
  return url;
}
function serviceRoleKey(): string {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured.');
  return key;
}
function bucket(): string {
  return process.env.FINFAM_DOCUMENTS_BUCKET || 'loan-documents';
}

export async function uploadDocument(path: string, buffer: Buffer, mimeType: string): Promise<void> {
  const response = await fetch(`${supabaseUrl()}/storage/v1/object/${bucket()}/${path}`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${serviceRoleKey()}`, 'content-type': mimeType, 'x-upsert': 'true' },
    body: new Uint8Array(buffer),
  });
  if (!response.ok) throw new Error(await response.text());
}

export async function deleteDocument(path: string): Promise<void> {
  const response = await fetch(`${supabaseUrl()}/storage/v1/object/${bucket()}/${path}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${serviceRoleKey()}` },
  });
  if (response.status === 404) return;
  if (!response.ok) {
    const text = await response.text();
    try {
      const body = JSON.parse(text);
      if (body?.statusCode === '404' || body?.error === 'not_found') return;
    } catch { /* not JSON — fall through to throw */ }
    throw new Error(text);
  }
}

export async function signDocumentUrl(path: string, expiresInSeconds: number, downloadFilename?: string): Promise<string> {
  const response = await fetch(`${supabaseUrl()}/storage/v1/object/sign/${bucket()}/${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${serviceRoleKey()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ expiresIn: expiresInSeconds }),
  });
  if (!response.ok) throw new Error(await response.text());
  const { signedURL } = await response.json() as { signedURL: string };
  const downloadSuffix = downloadFilename ? `&download=${encodeURIComponent(downloadFilename)}` : '';
  return `${supabaseUrl()}/storage/v1${signedURL}${downloadSuffix}`;
}
