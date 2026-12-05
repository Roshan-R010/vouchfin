import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, one, transaction } from '../src/prisma-db.ts';
import { uuid, now, today, createAccount, updateAccount, accountView } from '../src/service.prisma.ts';

test('joint partners: no duplicates, owner not a partner, manager-only partner allowed, saved and reloaded',async()=>{
  let owner='';const borrower=uuid(),p1=uuid(),p2=uuid(),day=today();
  const base={type:'JOINT_SELF_MANAGED',arrangement:'NONE',borrowerId:borrower,face:'3000',rate:'10',agreementDate:day,schedule:{mode:'COUNT',count:3,firstDate:day,intervalDays:1},basis:'FACE_SHARE'};
  try{
    await transaction(db,async()=>{
      owner=(await one(db,"SELECT id FROM parties WHERE roles ILIKE '%OWNER%' ORDER BY created_at LIMIT 1")).id;
      for(const [id,name,roles] of [[borrower,'Borrower','BORROWER'],[p1,'Investor P','INVESTOR'],[p2,'Manager P','MANAGER']])
        await run(db,'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)',id,name,'PERSON',roles,'','',now());
      await assert.rejects(createAccount({...base,partners:[{partyId:p1,amount:'500'},{partyId:p1,amount:'500'}]},owner),/only be added once/);
      await assert.rejects(createAccount({...base,partners:[{partyId:owner,amount:'500'}]},owner),/default contributor/);
      const loan=await createAccount({...base,partners:[{partyId:p1,amount:'500'},{partyId:p2,amount:'700'}],partnerCustody:[{partyId:p1,custody:'DIRECT'},{partyId:p2,custody:'DIRECT'}]},owner);
      const view=await accountView(loan.id);
      assert.equal(view.contributions.length,3);
      assert.equal(view.contributions[0].party_id,owner);
      assert.equal(view.contributions.reduce((n:number,c:any)=>n+Number(c.face_paise),0),300000);
      await updateAccount(loan.id,{partners:[{partyId:p2,amount:'900'}],partnerCustody:[{partyId:p2,custody:'DIRECT'}],basis:'FACE_SHARE'},owner);
      const after=await accountView(loan.id);
      assert.deepEqual(after.contributions.map((c:any)=>c.party_id).sort(),[owner,p2].sort());
      throw new Error('ROLLBACK_CHECK');
    });
  }catch(error:any){if(error.message!=='ROLLBACK_CHECK')throw error;}
});
