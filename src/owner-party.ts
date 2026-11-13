import { db, all } from './prisma-db.ts';

const fail=(message:string,status=500):never=>{throw Object.assign(new Error(message),{status});};

export async function getOwnerPartyId():Promise<string>{
  const rows=await all(db,'SELECT id FROM parties WHERE is_owner=true');
  if(rows.length!==1)return fail('Owner party is not configured correctly.');
  return rows[0].id;
}
