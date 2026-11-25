import { db, one, run, transaction } from './prisma-db.ts';
import { uuid, now, audit } from './service.prisma.ts';

export type RolePlan = { steps: string[]; applied: boolean };

/** One-time setup: tie the Owner and Admin roles to real accounts by email. Never matches on names. */
export async function assignRoles(ownerEmailRaw: string, adminEmailRaw: string, apply: boolean): Promise<RolePlan> {
  const ownerEmail = ownerEmailRaw.trim().toLowerCase(), adminEmail = adminEmailRaw.trim().toLowerCase();
  if (!ownerEmail || !adminEmail || ownerEmail === adminEmail) throw new Error('Owner and Admin must be two different emails.');
  return transaction(db, async () => {
    const steps: string[] = [];
    const ownerParty = await one(db, 'SELECT id FROM parties WHERE is_owner=true');
    if (!ownerParty) throw new Error('No owner record (parties.is_owner) exists. Nothing changed.');
    let owner = await one(db, 'SELECT id,role,revoked_at FROM users WHERE lower(email)=?', ownerEmail);
    if (owner?.revoked_at) throw new Error('The Owner account is revoked. Nothing changed.');
    const otherOwner = await one(db, "SELECT email FROM users WHERE role='OWNER' AND lower(email)<>?", ownerEmail);
    if (otherOwner) throw new Error(`Another user (${otherOwner.email}) is already Owner. Nothing changed.`);
    const createUser = async (email: string, role: string) => {
      const base = email.split('@')[0].replace(/[^a-z0-9._-]/g, '') || 'user';
      let username = base, n = 1;
      while (await one(db, 'SELECT id FROM users WHERE username=?', username)) username = `${base}${++n}`;
      const id = uuid();
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at,email,role,allowed_pages,allowed_actions) VALUES (?,?,?,?,?,?,?,?)', id, username, uuid() + uuid(), now(), email, role, [], []);
      return id;
    };
    // The audit actor must be a real user; the Owner row is created first so it can sign the entries.
    let actorId: string | undefined = owner?.id;
    if (!owner) {
      steps.push(`Owner: ${ownerEmail} not found -> create invited OWNER (claims access on first Google sign-in)`);
      if (apply) { actorId = await createUser(ownerEmail, 'OWNER'); await audit(actorId, 'user', actorId, 'role_changed', JSON.stringify({ email: ownerEmail, before: null, after: 'OWNER' })); }
    } else if (owner.role !== 'OWNER') {
      steps.push(`Owner: ${ownerEmail} ${owner.role} -> OWNER`);
      if (apply) { await run(db, "UPDATE users SET role='OWNER' WHERE id=?", owner.id); await audit(owner.id, 'user', owner.id, 'role_changed', JSON.stringify({ email: ownerEmail, before: owner.role, after: 'OWNER' })); }
    } else steps.push(`Owner: ${ownerEmail} already OWNER`);
    const admin = await one(db, 'SELECT id,role,revoked_at FROM users WHERE lower(email)=?', adminEmail);
    if (!admin) {
      steps.push(`Admin: ${adminEmail} not found -> create invited ADMIN (claims access on first Google sign-in)`);
      if (apply) { const id = await createUser(adminEmail, 'ADMIN'); await audit(actorId!, 'user', id, 'role_changed', JSON.stringify({ email: adminEmail, before: null, after: 'ADMIN' })); }
    } else if (admin.role === 'OWNER') throw new Error('The Admin email is currently the Owner account. Nothing changed.');
    else if (admin.role !== 'ADMIN' || admin.revoked_at) {
      steps.push(`Admin: ${adminEmail} ${admin.role} -> ADMIN`);
      if (apply) { await run(db, "UPDATE users SET role='ADMIN',revoked_at=NULL WHERE id=?", admin.id); await audit(actorId!, 'user', admin.id, 'role_changed', JSON.stringify({ email: adminEmail, before: admin.role, after: 'ADMIN' })); }
    } else steps.push(`Admin: ${adminEmail} already ADMIN`);
    return { steps, applied: apply };
  });
}
