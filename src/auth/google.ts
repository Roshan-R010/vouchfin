import { OAuth2Client } from 'google-auth-library';

const fail=(message:string,status=400):never=>{throw Object.assign(new Error(message),{status});};

export interface GoogleIdentity { email: string; sub: string; emailVerified: boolean }
export type IdTokenClient = { verifyIdToken(opts: {idToken: string; audience: string}): Promise<{getPayload(): any}> };

export async function verifyGoogleIdToken(idToken: string, clientId: string, client: IdTokenClient = new OAuth2Client()): Promise<GoogleIdentity> {
  let ticket;
  try { ticket = await client.verifyIdToken({ idToken, audience: clientId }); } catch { return fail('Could not verify Google sign-in.', 401); }
  const payload = ticket.getPayload();
  if (!payload || payload.email_verified !== true || !payload.email || !payload.sub) return fail('Could not verify Google sign-in.', 401);
  return { email: payload.email, sub: payload.sub, emailVerified: true };
}
