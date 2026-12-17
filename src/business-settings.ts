// A lender's own settings: the business name and which loan types Add Loan offers.
// They live on the lender's businesses row. Changes apply going forward only: they never
// touch existing loans or reports.
//
// businesses and business_members are the tables that say which lender a request is for,
// so the policies cannot scope them and these queries filter by the business themselves.
import { one, run, transaction, currentBusinessId, withoutBusiness, adoptBusiness } from './database.ts';
import { audit } from './service.prisma.ts';
import { parseBusinessSettings, settingsView, type BusinessSettings } from './domain/business-settings.ts';

// audit_events.entity_id is a UUID, so settings changes are recorded against a fixed one
export const BUSINESS_SETTINGS_ENTITY_ID='00000000-0000-0000-0000-000000000001';

export async function getBusinessSettings():Promise<BusinessSettings>{
  const id=currentBusinessId();
  if(!id)return settingsView(null); // signed in but no lender chosen yet
  return settingsView(await one('SELECT name business_name,solo_enabled,joint_enabled,through_enabled FROM businesses WHERE id=?',id));
}

export async function saveBusinessSettings(data:any,actor:string):Promise<BusinessSettings>{
  const {businessName,loanTypes}=parseBusinessSettings(data);
  return transaction(async()=>{
    const changed=await run('UPDATE businesses SET name=?,solo_enabled=?,joint_enabled=?,through_enabled=?,updated_at=now() WHERE id=?',
      businessName,loanTypes.solo,loanTypes.joint,loanTypes.through,currentBusinessId());
    if(changed.changes===0)throw Object.assign(new Error('Business not found.'),{status:404});
    const on=Object.entries(loanTypes).filter(([,v])=>v).map(([k])=>k).join(',');
    await audit(actor,'business_settings',BUSINESS_SETTINGS_ENTITY_ID,'updated',`${businessName} · ${on}`);
    return {configured:true,businessName,loanTypes};
  });
}

/**
 * Set up a lender: the business, the person who owns it, and the party row standing for
 * their own money. Runs before any lender is chosen, so it names the business itself.
 * Returns the new business id for the caller to put on the session.
 */
export async function createBusiness(data:any,userId:string):Promise<{businessId:string}>{
  const {businessName,loanTypes}=parseBusinessSettings(data);
  return withoutBusiness(()=>transaction(async()=>{
    const business=await one('INSERT INTO businesses (name,solo_enabled,joint_enabled,through_enabled) VALUES (?,?,?,?) RETURNING id',
      businessName,loanTypes.solo,loanTypes.joint,loanTypes.through);
    await run(`INSERT INTO business_members (business_id,user_id,role) VALUES (?,?,'OWNER')`,business.id,userId);
    const person=await one('SELECT name FROM users WHERE id=?',userId);
    // from here the new business is this transaction's lender, so its own rows can be written
    await adoptBusiness(business.id);
    // the owner's own party row: whose money a Solo loan is, and who takes the remainder on a Joint one
    await run(`INSERT INTO parties (name,kind,roles,is_owner) VALUES (?,'PERSON','OWNER,INVESTOR',true)`,person?.name||businessName);
    return {businessId:business.id};
  }),userId);
}
