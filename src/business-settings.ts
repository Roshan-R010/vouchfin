// Business settings read/write (table business_settings, one row id = 1).
// Changes apply going forward only: they never touch existing loans or reports.
import { db, one, run, transaction } from './prisma-db.ts';
import { audit, now } from './service.prisma.ts';
import { parseBusinessSettings, settingsView, type BusinessSettings } from './domain/business-settings.ts';

// audit_events.entity_id is a UUID, so the single settings row gets a fixed one
export const BUSINESS_SETTINGS_ENTITY_ID='00000000-0000-0000-0000-000000000001';

export async function getBusinessSettings():Promise<BusinessSettings>{
  return settingsView(await one(db,'SELECT business_name,solo_enabled,joint_enabled,through_enabled FROM business_settings WHERE id=1'));
}

export async function saveBusinessSettings(data:any,actor:string):Promise<BusinessSettings>{
  const {businessName,loanTypes}=parseBusinessSettings(data);
  return transaction(db,async()=>{
    const at=now();
    await run(db,`INSERT INTO business_settings (id,business_name,solo_enabled,joint_enabled,through_enabled,created_at,updated_at) VALUES (1,?,?,?,?,?,?)
      ON CONFLICT (id) DO UPDATE SET business_name=EXCLUDED.business_name,solo_enabled=EXCLUDED.solo_enabled,joint_enabled=EXCLUDED.joint_enabled,through_enabled=EXCLUDED.through_enabled,updated_at=EXCLUDED.updated_at`,
      businessName,loanTypes.solo,loanTypes.joint,loanTypes.through,at,at);
    const on=Object.entries(loanTypes).filter(([,v])=>v).map(([k])=>k).join(',');
    await audit(actor,'business_settings',BUSINESS_SETTINGS_ENTITY_ID,'updated',`${businessName} · ${on}`);
    return {configured:true,businessName,loanTypes};
  });
}
