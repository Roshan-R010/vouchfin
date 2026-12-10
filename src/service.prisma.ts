import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { one, all, run, transaction } from './prisma-db.ts';
import { loanTermChanges, hasActivePayments } from './domain/loan-edit.ts';
import { calculateLoan, contributions, allocate, applyMediatorCommission } from './domain/money.ts';
import { classifyAccount } from './domain/accounts.ts';
import { scheduleByAmount, scheduleByCount, manualSchedule, scheduleDates } from './domain/schedule.ts';
import { externalManagerRule } from './external-managers.ts';
import { postLoanCash, postReceiptCash, reverseCashSource, loanCashChoices } from './cash.prisma.ts';
import { getOwnerPartyId } from './owner-party.ts';
import type { GoogleIdentity } from './auth/google.ts';
import { ALL_PAGE_KEYS, ALL_ACTION_KEYS } from './auth/permissions.ts';

import { db } from './prisma-db.ts';
export { db };
export const uuid = () => randomUUID();
export const now = () => new Date().toISOString();
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Kolkata', year:'numeric', month:'2-digit', day:'2-digit' }).format(new Date());
export const fail = (message: string, status = 400): never => { throw Object.assign(new Error(message), { status }); };
export function date(value: unknown): string { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail('Enter a valid date.'); scheduleDates(value as string,1,1); return value as string; }
export function str(value: unknown, label: string, max = 255): string { if (typeof value !== 'string' || !value.trim() || value.trim().length > max) fail(`Enter ${label}.`); return (value as string).trim(); }
export function optional(value: unknown, max = 2000) { return typeof value === 'string' ? value.trim().slice(0,max) : ''; }
export function money(value: unknown): bigint { if (typeof value !== 'string' || !/^\d{1,13}(\.\d{1,2})?$/.test(value)) fail('Enter a valid rupee amount.'); const [a,b=''] = (value as string).split('.'); const n=BigInt(a)*100n+BigInt(b.padEnd(2,'0')); if(n>BigInt(Number.MAX_SAFE_INTEGER))fail('Amount is too large.'); return n; }
export function num(n: bigint): number { if(n<0n||n>BigInt(Number.MAX_SAFE_INTEGER))fail('Amount is too large.'); return Number(n); }
export async function audit(actor: string,entity: string,id: string,action: string,detail='') { await run(db,'INSERT INTO audit_events VALUES (?,?,?,?,?,?,?)',uuid(),actor,entity,id,action,detail,now()); }
export async function idempotent(key: string|undefined,actor: string,fn:()=>Promise<any>) { if(!key||!/^[a-f0-9-]{36}$/.test(key))fail('Idempotency key required.'); return await transaction(db,async()=>{const old=await one(db,'SELECT response_json FROM request_keys WHERE key=? AND actor_id=?',key,actor);if(old)return JSON.parse(old.response_json);const result=await fn();await run(db,'INSERT INTO request_keys VALUES (?,?,?,?)',key,actor,JSON.stringify(result),now());return result;}); }

const sessionDigest=(value:string)=>createHash('sha256').update(value).digest('hex');
export async function completeGoogleLogin(identity: GoogleIdentity): Promise<{userId:string;csrfToken:string;username:string;sessionToken:string}> {
  return await transaction(db,async()=>{
    const user=await one(db,'SELECT id,username,google_sub,revoked_at FROM users WHERE email=?',identity.email);
    if(!user||user.revoked_at)fail('Not approved for access.',403);
    if(user.google_sub===null){
      let claim;
      try{claim=await run(db,'UPDATE users SET google_sub=? WHERE id=? AND google_sub IS NULL',identity.sub,user.id);}
      catch(e:any){if(e?.meta?.driverAdapterError?.cause?.originalCode==='40001')fail('Not approved for access.',403);throw e;} // a concurrent claim lost the write-write race; same rejection as "0 rows affected"
      if(claim.changes===0)fail('Not approved for access.',403);
    } else if(user.google_sub!==identity.sub)fail('Not approved for access.',403);
    const token=randomBytes(32).toString('hex'),csrf=randomBytes(24).toString('hex');
    const expiresAt=new Date(Date.now()+7*86400000).toISOString();
    await run(db,'INSERT INTO sessions VALUES (?,?,?,?)',sessionDigest(token),user.id,csrf,expiresAt);
    return {userId:user.id,csrfToken:csrf,username:user.username,sessionToken:token};
  });
}

export function scheduleInput(data: any, face: bigint, required: boolean) {
  if (!data.schedule && !required) return [];
  const s=data.schedule;
  if(!s||!['COUNT','AMOUNT','MANUAL'].includes(s.mode))fail('Choose an installment schedule.');
  let amounts: bigint[];
  if(s.mode==='COUNT') amounts=scheduleByCount(face,Number(s.count));
  else if(s.mode==='AMOUNT')amounts=scheduleByAmount(face,money(s.amount));
  else {const groups=(s.groups||[]).map((g:any)=>({amount:money(g.amount),count:Number(g.count)}));if(groups.every((g:any)=>g.amount>0n&&Number.isSafeInteger(g.count)&&g.count>0)&&groups.reduce((n:bigint,g:any)=>n+g.amount*BigInt(g.count),0n)!==face)fail('Installment amounts must add up to the loan amount.',422);amounts=manualSchedule(face,groups);}
  const dates=scheduleDates(date(s.firstDate),amounts.length,s.intervalDays===''||s.intervalDays==null?7:Number(s.intervalDays),s.weekday===''||s.weekday==null?undefined:Number(s.weekday));
  const changed=new Set<number>();
  if(Array.isArray(s.overrides))for(const change of s.overrides){if(!Number.isInteger(change.index)||change.index<0||change.index>=dates.length||changed.has(change.index))fail('Invalid schedule override.');changed.add(change.index);if(change.date!==undefined)dates[change.index]=date(change.date);if(change.amount!==undefined)amounts[change.index]=money(change.amount);}
  if(amounts.some(x=>x<=0n)||amounts.reduce((n,x)=>n+x,0n)!==face)fail('Installment amounts must add up to the loan amount.',422);
  return amounts.map((amount,i)=>({date:dates[i],amount:num(amount),overridden:changed.has(i)}));
}

// Joint partners come from the Partners directory: Investor or Manager role (e.g. Ganesh). Other loan types keep the Investor-only rule.
function jointPartnerRoleSql(type:string,isOwner:boolean){
  return type==='JOINT_SELF_MANAGED'&&!isOwner?"SELECT id FROM parties WHERE id=? AND active=true AND (roles ILIKE '%INVESTOR%' OR roles ILIKE '%MANAGER%')":"SELECT id FROM parties WHERE id=? AND active=true AND roles ILIKE '%INVESTOR%'";
}
function assertJointPartners(partnerEntries:{id:string}[],ownerPartyId:string){
  const seen=new Set<string>();
  for(const entry of partnerEntries){
    if(entry.id===ownerPartyId)fail('Ayyappan is already the default contributor; choose a different partner.');
    if(seen.has(entry.id))fail('Each partner can only be added once.');
    seen.add(entry.id);
  }
}

export async function createAccount(data:any,actor:string) {
  const ownerPartyId=await getOwnerPartyId();
  const face=money(data.face),rate=str(data.rate,'the interest rate',20);
  if(!/^\d{1,2}(\.\d{1,4})?$/.test(rate))fail('Rate must be below 100%.');
  const [whole,fraction='']=rate.split('.');
  const rawLoan=calculateLoan(face,BigInt(whole+fraction),10n**BigInt(fraction.length),'half-up');
  const type=data.type,partners=Array.isArray(data.partners)?data.partners:[];
  const commissionRaw=data.commissionPercent!==undefined&&data.commissionPercent!==null&&String(data.commissionPercent).trim()!==''?str(data.commissionPercent,'the mediator commission',20):'';
  if(commissionRaw&&!/^\d{1,2}(\.\d{1,4})?$/.test(commissionRaw))fail('Mediator commission must be a valid percentage below 100%.');
  const [cWhole,cFraction='']=(commissionRaw||'0').split('.');
  const cNumerator=BigInt(cWhole+cFraction),cDenominator=10n**BigInt(cFraction.length);
  const hasCommission=cNumerator>0n; // a literal "0"/"0.00" normalizes to "no commission", same as blank
  const commissionText=hasCommission?commissionRaw:'';
  const mediatorName=optional(data.mediatorName,120);
  if(mediatorName&&!hasCommission)fail('Enter the mediator commission to save a mediator name.');
  const commissionResult=(()=>{try{return applyMediatorCommission(rawLoan,cNumerator,cDenominator,'half-up');}catch(e:any){return fail(e.message);}})();
  const loan=commissionResult.effectiveLoan,commissionPaise=commissionResult.commission;
  const managerRule=type==='EXTERNAL'?externalManagerRule(data.managerId):undefined;
  if(type==='EXTERNAL'&&!managerRule)fail('Select Ganesh or True Finance in Through.');
  const arrangement=managerRule?.arrangement||data.arrangement;
  // Through: the arrangement comes from the manager; a client may omit it but never contradict it
  if((data.arrangement||(managerRule?arrangement:undefined))!==arrangement)fail('Loan type and Through selection do not match.');
  const basis=data.basis==='NET_CASH'?'NET_CASH':'FACE_SHARE';
  const expected=basis==='NET_CASH'?loan.netCash:loan.face;
  const partnerEntries=partners.map((p:any)=>({id:str(p.partyId,'an investor'),amount:money(p.amount)}));
  if((type==='SOLO_SELF_MANAGED'||arrangement==='OWN_STAKE_EXTERNALLY_MANAGED')&&partners.length)fail('This account cannot have other investors.');
  if(type==='JOINT_SELF_MANAGED'&&!partners.length)fail('Add at least one investor.');
  if(type==='JOINT_SELF_MANAGED')assertJointPartners(partnerEntries,ownerPartyId);
  if(managerRule&&partnerEntries.some((entry:any)=>!managerRule.allowedContributorIds.includes(entry.id)))fail('This Through manager does not allow that contributor.');
  const remainder=expected-partnerEntries.reduce((n:bigint,p:any)=>n+p.amount,0n);
  if(remainder<=0n)fail('Ayyappan must have a positive contribution until zero-capital management is approved.');
  const entries=[{id:ownerPartyId,amount:remainder},...partnerEntries];
  const scope=classifyAccount({type,arrangement,borrowerId:data.borrowerId||undefined,externalManagerId:data.managerId||undefined,ownerId:ownerPartyId,contributorIds:entries.map(x=>x.id),hasSchedule:!!data.schedule});
  if(scope.scheduleRequired&&!data.schedule)fail('A schedule is required.');
  for(const entry of entries)if(!await one(db,jointPartnerRoleSql(type,entry.id===ownerPartyId),entry.id))fail('Select an active registered investor.');
  if(data.borrowerId&&!await one(db,"SELECT id FROM parties WHERE id=? AND active=true AND (roles ILIKE '%BORROWER%' OR kind='ORGANIZATION')",data.borrowerId))fail('Select an active registered borrower or organisation.');
  if(type!=='EXTERNAL'&&!data.borrowerId)fail('Choose the borrower for this loan.');
  if(data.managerId&&!await one(db,"SELECT id FROM parties WHERE id=? AND active=true AND roles ILIKE '%MANAGER%'",data.managerId))fail('Select an active registered manager.');
  const splits=contributions(loan,basis,entries),installments=scheduleInput(data,face,scope.scheduleRequired);
  const agreementDate=date(data.agreementDate);
  const dayNumber=Number(agreementDate.slice(8,10));
  const month=['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'][Number(agreementDate.slice(5,7))-1];
  const dateCount=await one(db,'SELECT COUNT(*) AS total FROM accounts WHERE agreement_date=?',agreementDate);
  const dateRefs=await all(db,'SELECT reference FROM accounts WHERE reference LIKE ?',`LN${month}${dayNumber}-%`);
  const sequence=Math.max(Number(dateCount.total),...dateRefs.map(row=>Number(row.reference.match(/-(\d+)$/)?.[1]||0)))+1;
  const id=uuid(),reference=`LN${month}${dayNumber}-${sequence}`,stamp=now();
  await run(db,'INSERT INTO accounts (id,reference,type,arrangement,borrower_id,manager_id,face_paise,interest_paise,net_paise,rate_text,commission_percent,commission_paise,rounding_policy,agreement_date,funded_date,status,notes,created_at,updated_at,contact_name,mediator_name) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',id,reference,type,arrangement,data.borrowerId||null,data.managerId||null,num(face),num(loan.interest),num(loan.netCash),rate,commissionText||null,num(commissionPaise),'half-up',agreementDate,null,'ACTIVE',optional(data.notes),stamp,stamp,optional(data.contactName,120),mediatorName);
  for(const s of splits)await run(db,'INSERT INTO contributions VALUES (?,?,?,?,?,?,?,?)',uuid(),id,s.id,basis,num(entries.find(x=>x.id===s.id)!.amount),num(s.face),num(s.netCash),num(s.expectedProfit));
  for(const [i,row] of installments.entries()){const installmentId=uuid();await run(db,'INSERT INTO installments VALUES (?,?,?,?,?,?)',installmentId,id,i+1,row.date,row.amount,row.overridden?1:0);if(type==='SOLO_SELF_MANAGED'||type==='JOINT_SELF_MANAGED')await run(db,'INSERT INTO cheques (id,account_id,installment_id,scheduled_date,amount_paise,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',uuid(),id,installmentId,row.date,row.amount,'PENDING',stamp,stamp);}
  await postLoanCash(id,actor,data);
  await audit(actor,'account',id,'created',reference);
  return {id,reference};
}

export async function accountView(id:string) {
  const account=await one(db,`SELECT a.*,
    CASE WHEN b.kind = 'PERSON' THEN b.name ELSE '' END AS borrower_person_name,
    CASE WHEN b.kind = 'ORGANIZATION' THEN b.name ELSE o.name END AS organization_name,
    COALESCE(o.name,b.name) borrower_name,
    m.name manager_name
    FROM accounts a
    LEFT JOIN parties b ON b.id=a.borrower_id
    LEFT JOIN parties o ON o.id=b.organization_id
    LEFT JOIN parties m ON m.id=a.manager_id
    WHERE a.id=?`,id);
  if(!account)fail('Loan not found.',404);
  const contributions=await all(db,'SELECT c.*,p.name party_name FROM contributions c JOIN parties p ON p.id=c.party_id WHERE account_id=? ORDER BY (CASE WHEN p.roles ILIKE \'%OWNER%\' THEN 0 ELSE 1 END),p.name',id);
  const installments=await all(db,`SELECT i.*,c.id cheque_id,c.status cheque_status,c.scheduled_date cheque_date,c.replaces_cheque_id,(SELECT br.bounce_date FROM bounce_reminders br WHERE br.cheque_id=c.id AND br.status<>'CANCELLED') bounced_on,(SELECT d.decision FROM installment_decisions d WHERE d.installment_id=i.id) decision,COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.installment_id=i.id),0) paid_paise,(SELECT COUNT(*) FROM receipts r WHERE r.installment_id=i.id AND r.reversal_of IS NULL AND r.method<>'PART' AND NOT EXISTS (SELECT 1 FROM receipts x WHERE x.reversal_of=r.id)) passed_receipts,(SELECT MAX(r.received_date) FROM receipts r WHERE r.installment_id=i.id AND r.reversal_of IS NULL AND NOT EXISTS (SELECT 1 FROM receipts x WHERE x.reversal_of=r.id)) received_on FROM installments i LEFT JOIN cheques c ON c.installment_id=i.id AND ${CURRENT_CHEQUE('c')} WHERE i.account_id=? ORDER BY i.sequence_no`,id);
  const earlier=await all(db,`SELECT c.id,c.installment_id,c.scheduled_date,c.amount_paise,c.status,c.result_confirmed_on FROM cheques c WHERE c.account_id=? AND NOT ${CURRENT_CHEQUE('c')} ORDER BY c.created_at`,id);
  for(const i of installments)i.earlier_cheques=earlier.filter(c=>c.installment_id===i.id).map(({installment_id,...c})=>c);
  const parts=await all(db,`SELECT id,installment_id,received_date,amount_paise FROM receipts WHERE account_id=? AND ${ACTIVE_PART} ORDER BY received_date,created_at`,id);
  for(const i of installments)i.part_payments=parts.filter(p=>p.installment_id===i.id).map(({id,received_date,amount_paise})=>({id,received_date,amount_paise}));
  const receipts=await all(db,`SELECT r.*,i.sequence_no,(SELECT COUNT(*) FROM receipts x WHERE x.reversal_of=r.id) reversed FROM receipts r LEFT JOIN installments i ON i.id=r.installment_id WHERE r.account_id=? ORDER BY r.created_at DESC`,id);
  const distributions=await all(db,'SELECT d.*,p.name party_name FROM distributions d JOIN contributions c ON c.id=d.contribution_id JOIN parties p ON p.id=c.party_id WHERE d.account_id=? ORDER BY d.paid_date DESC',id);
  const collected=receipts.reduce((n,r)=>n+(r.reversal_of?-r.amount_paise:r.amount_paise),0);
  const shares=contributions.length?allocate(BigInt(collected),contributions.map(c=>({id:c.id,weight:BigInt(c.face_paise)}))):[];
  const collectedByContribution=new Map(shares.map(s=>[s.id,num(s.amount)]));
  const owner=await one(db,"SELECT id FROM parties WHERE roles ILIKE '%OWNER%' ORDER BY created_at LIMIT 1");
  const cashChoices=owner?await loanCashChoices(id,owner.id):{ownerCashSource:'MANAGED',partnerCustody:[]};
  return {account,contributions:contributions.map(c=>({...c,collected_paise:collectedByContribution.get(c.id)||0})),installments,receipts,distributions,collected_paise:collected,cashChoices};
}

export async function updateAccount(id:string,data:any,actor:string) {
  const ownerPartyId=await getOwnerPartyId();
  const existing=await one(db,'SELECT * FROM accounts WHERE id=?',id);
  if(!existing)fail('Loan not found.',404);
  const receipts=await all(db,'SELECT id,reversal_of FROM receipts WHERE account_id=?',id);
  const hasActiveReceipts=hasActivePayments(receipts);

  let borrowerId=existing.borrower_id;
  if(data.borrowerId!==undefined){
    if(!data.borrowerId&&existing.type!=='EXTERNAL')fail('A borrower or organisation is required.');
    if(data.borrowerId){const b=await one(db,"SELECT id FROM parties WHERE id=? AND active=true AND (roles ILIKE '%BORROWER%' OR kind='ORGANIZATION')",data.borrowerId);if(!b)fail('Select an active registered borrower or organisation.');}
    borrowerId=data.borrowerId||null;
  }

  let managerId=existing.manager_id;
  if(data.managerId!==undefined&&existing.type==='EXTERNAL'){
    if(!data.managerId)fail('An external manager is required.');
    const m=await one(db,"SELECT id FROM parties WHERE id=? AND active=true AND roles ILIKE '%MANAGER%'",data.managerId);
    if(!m)fail('Select an active registered manager.');
    const rule=externalManagerRule(data.managerId);
    if(!rule)return fail('Select Ganesh or True Finance in Through.');
    if(data.managerId!==existing.manager_id&&rule.arrangement!==existing.arrangement)fail('Changing Through would change this investment arrangement. Create a separate loan instead.');
    managerId=data.managerId;
  }

  const agreementDate=data.agreementDate?date(data.agreementDate):existing.agreement_date;
  const notes=data.notes!==undefined?optional(data.notes):existing.notes;
  const contactName=data.contactName!==undefined?optional(data.contactName,120):existing.contact_name;

  let rate=existing.rate_text;
  if(data.rate!==undefined){
    rate=str(data.rate,'the interest rate',20);
    if(!/^\d{1,2}(\.\d{1,4})?$/.test(rate))fail('Rate must be below 100%.');
  }

  let commissionRaw=existing.commission_percent||'';
  if(data.commissionPercent!==undefined){
    commissionRaw=data.commissionPercent!==null&&String(data.commissionPercent).trim()!==''?str(data.commissionPercent,'the mediator commission',20):'';
    if(commissionRaw&&!/^\d{1,2}(\.\d{1,4})?$/.test(commissionRaw))fail('Mediator commission must be a valid percentage below 100%.');
  }

  const mediatorName=data.mediatorName!==undefined?optional(data.mediatorName,120):existing.mediator_name;
  if(mediatorName&&!(Number(commissionRaw)>0))fail('Enter the mediator commission to save a mediator name.');

  let status=existing.status;
  if(data.status!==undefined){
    const valid:Record<string,string>={ACTIVE:'ACTIVE',COMPLETED:'COMPLETED',DEFAULTED:'DEFAULTED',STOPPED_PAYING:'DEFAULTED'};
    status=valid[String(data.status).toUpperCase()]||status;
  }

  // the form sends every field back: compare values, never treat "sent" as "changed"
  const priorCash=await loanCashChoices(id,actor);
  const storedContribs=await all(db,'SELECT party_id,input_basis,entered_paise FROM contributions WHERE account_id=?',id);
  const changes=loanTermChanges(data,existing,storedContribs,ownerPartyId,priorCash,money);
  const isChangingFace=changes.face,isChangingRate=changes.rate,isChangingCommission=changes.commission;
  const isChangingSchedule=!!data.schedule;
  const isChangingContributors=changes.contributors,isChangingCash=changes.cash,isChangingDate=changes.date;
  if(!isChangingRate)rate=existing.rate_text;
  if(!isChangingCommission)commissionRaw=existing.commission_percent||'';

  if(isChangingFace||isChangingRate||isChangingCommission||isChangingSchedule||isChangingContributors||isChangingCash||isChangingDate){
    if(hasActiveReceipts){
      fail('Cannot edit financial terms or schedule because payments have already been recorded. Reverse payments first.');
    }
    if(await one(db,'SELECT id FROM distributions WHERE account_id=? LIMIT 1',id))fail('Contributor allocations cannot be edited after a distribution is recorded.');
    if((isChangingFace||isChangingRate||isChangingCommission||isChangingSchedule)&&await one(db,"SELECT id FROM cheques WHERE account_id=? AND status<>'PENDING' LIMIT 1",id))fail('Financial terms or schedule cannot be edited after a cheque result is confirmed.');
    const face=data.face!==undefined?money(data.face):BigInt(existing.face_paise);
    const [whole,fraction='']=rate.split('.');
    const rawLoan=calculateLoan(face,BigInt(whole+fraction),10n**BigInt(fraction.length),'half-up');
    const type=existing.type,arrangement=existing.arrangement;
    const [cWhole,cFraction='']=(commissionRaw||'0').split('.');
    const cNumerator=BigInt(cWhole+cFraction),cDenominator=10n**BigInt(cFraction.length);
    const hasCommission=cNumerator>0n;
    const commissionText=hasCommission?commissionRaw:'';
    const commissionResult=(()=>{try{return applyMediatorCommission(rawLoan,cNumerator,cDenominator,'half-up');}catch(e:any){return fail(e.message);}})();
    const loan=commissionResult.effectiveLoan,commissionPaise=commissionResult.commission;
    const oldContribs=await all(db,'SELECT * FROM contributions WHERE account_id=?',id);
    // basis only switches with freshly entered partner amounts; reused old entries keep their stored basis
    const newPartners=isChangingContributors&&data.partners!==undefined;
    const basis=newPartners&&(data.basis==='NET_CASH'||data.basis==='FACE_SHARE')?data.basis:(oldContribs.find(c=>c.party_id!==ownerPartyId)||oldContribs[0])?.input_basis||'FACE_SHARE';
    const expected=basis==='NET_CASH'?loan.netCash:loan.face;

    const partners=newPartners&&Array.isArray(data.partners)?data.partners:[];
    let partnerEntries=partners.map((p:any)=>({id:str(p.partyId,'an investor'),amount:money(p.amount)}));
    if(!newPartners&&(type==='JOINT_SELF_MANAGED'||arrangement==='MANAGED_POOL')){
      const partnerOld=oldContribs.filter(c=>c.party_id!==ownerPartyId);
      if(partnerOld.length)partnerEntries=partnerOld.map(c=>({id:c.party_id,amount:BigInt(c.entered_paise)}));
    }

    if((type==='SOLO_SELF_MANAGED'||arrangement==='OWN_STAKE_EXTERNALLY_MANAGED')&&partnerEntries.length)fail('This account cannot have other investors.');
    if(type==='JOINT_SELF_MANAGED'&&!partnerEntries.length)fail('Add at least one investor.');
    if(type==='JOINT_SELF_MANAGED'){
      assertJointPartners(partnerEntries,ownerPartyId);
      if(newPartners)for(const entry of partnerEntries)if(!await one(db,jointPartnerRoleSql(type,false),entry.id))fail('Select an active registered partner.');
    }
    if(type==='EXTERNAL'){
      const rule=externalManagerRule(managerId);
      if(!rule)return fail('Select Ganesh or True Finance in Through.');
      const allowed=rule.allowedContributorIds;
      if(partnerEntries.some((entry:any)=>!allowed.includes(entry.id)))fail('This Through manager does not allow that contributor.');
    }

    const remainder=expected-partnerEntries.reduce((n:bigint,p:any)=>n+p.amount,0n);
    if(remainder<=0n)fail('Ayyappan must have a positive contribution.');
    const entries=[{id:ownerPartyId,amount:remainder},...partnerEntries];

    const scope=classifyAccount({
      type,
      arrangement,
      borrowerId:borrowerId||undefined,
      externalManagerId:managerId||undefined,
      ownerId:ownerPartyId,
      contributorIds:entries.map(x=>x.id),
      hasSchedule:!!(data.schedule||(type!=='EXTERNAL'))
    });

    let installments:Array<{date:string;amount:number;overridden:boolean}>=[];
    if(data.schedule){
      installments=scheduleInput(data,face,scope.scheduleRequired);
    }else if(scope.scheduleRequired&&(isChangingFace||isChangingRate||isChangingSchedule)){
      const oldInst=await all(db,'SELECT sequence_no,due_date FROM installments WHERE account_id=? ORDER BY sequence_no',id);
      const count=oldInst.length||10;
      const firstDate=oldInst[0]?.due_date||agreementDate;
      installments=scheduleInput({schedule:{mode:'COUNT',count,firstDate,intervalDays:7}},face,true);
    }

    const splits=contributions(loan,basis,entries);
    const stamp=now();

    await reverseCashSource(id,actor);

    await run(db,'UPDATE accounts SET borrower_id=?,manager_id=?,face_paise=?,interest_paise=?,net_paise=?,rate_text=?,commission_percent=?,commission_paise=?,agreement_date=?,status=?,notes=?,updated_at=?,contact_name=? WHERE id=?',
      borrowerId,managerId,num(face),num(loan.interest),num(loan.netCash),rate,commissionText||null,num(commissionPaise),agreementDate,status,notes,stamp,contactName,id);

    await run(db,'DELETE FROM contributions WHERE account_id=?',id);
    for(const s of splits){
      await run(db,'INSERT INTO contributions VALUES (?,?,?,?,?,?,?,?)',uuid(),id,s.id,basis,num(entries.find(x=>x.id===s.id)!.amount),num(s.face),num(s.netCash),num(s.expectedProfit));
    }

    if(installments.length){
      await run(db,'DELETE FROM cheques WHERE account_id=?',id);
      await run(db,'DELETE FROM installment_decisions WHERE installment_id IN (SELECT id FROM installments WHERE account_id=?)',id);
      await run(db,'DELETE FROM installments WHERE account_id=?',id);
      for(const [i,row] of installments.entries()){
        const installmentId=uuid();
        await run(db,'INSERT INTO installments VALUES (?,?,?,?,?,?)',installmentId,id,i+1,row.date,row.amount,row.overridden?1:0);
        if(type==='SOLO_SELF_MANAGED'||type==='JOINT_SELF_MANAGED'){
          await run(db,'INSERT INTO cheques (id,account_id,installment_id,scheduled_date,amount_paise,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',uuid(),id,installmentId,row.date,row.amount,'PENDING',stamp,stamp);
        }
      }
    }
    await postLoanCash(id,actor,{ownerCashSource:data.ownerCashSource??priorCash.ownerCashSource,partnerCustody:data.partnerCustody??priorCash.partnerCustody});
  }else{
    const stamp=now();
    await run(db,'UPDATE accounts SET borrower_id=?,manager_id=?,agreement_date=?,notes=?,status=?,updated_at=?,contact_name=? WHERE id=?',
      borrowerId,managerId,agreementDate,notes,status,stamp,contactName,id);
  }

  await run(db,'UPDATE accounts SET mediator_name=? WHERE id=?',mediatorName,id);
  await audit(actor,'account',id,'updated',`Updated loan ${existing.reference}`);
  return {id,ok:true};
}

export async function deleteAccount(id:string,actor:string) {
  const account=await one(db,'SELECT * FROM accounts WHERE id=?',id);
  if(!account)fail('Loan not found.',404);

  const receiptIds=await all(db,'SELECT id FROM receipts WHERE account_id=?',id);
  for(const row of receiptIds)await reverseCashSource(row.id,actor);
  const distributionIds=await all(db,'SELECT id FROM distributions WHERE account_id=?',id);
  for(const row of distributionIds)await reverseCashSource(row.id,actor);
  await reverseCashSource(id,actor);

  await run(db,'DELETE FROM installment_decisions WHERE installment_id IN (SELECT id FROM installments WHERE account_id=?)',id);
  await run(db,'DELETE FROM cheques WHERE account_id=?',id);
  await run(db,'DELETE FROM receipts WHERE account_id=? AND reversal_of IS NOT NULL',id);
  await run(db,'DELETE FROM receipts WHERE account_id=?',id);
  await run(db,'DELETE FROM distributions WHERE account_id=?',id);
  await run(db,'DELETE FROM installments WHERE account_id=?',id);
  await run(db,'DELETE FROM contributions WHERE account_id=?',id);
  const documents=await all(db,'SELECT storage_path FROM loan_documents WHERE account_id=?',id);
  await run(db,'DELETE FROM loan_documents WHERE account_id=?',id);
  await run(db,'DELETE FROM accounts WHERE id=?',id);

  await audit(actor,'account',id,'deleted',`Deleted loan ${account.reference}`);
  return {id,ok:true,documentStoragePaths:documents.map((d:any)=>d.storage_path)};
}

export async function deleteParty(id:string,actor:string) {
  const party=await one(db,'SELECT * FROM parties WHERE id=?',id);
  if(!party)fail('Directory record not found.',404);
  if(/OWNER/i.test(party.roles||''))fail('The owner account cannot be deleted.');
  const linked=await all(db,'SELECT reference FROM accounts WHERE borrower_id=? OR manager_id=? OR EXISTS(SELECT 1 FROM contributions WHERE account_id=accounts.id AND party_id=?)',id,id,id);
  if(linked.length>0){
    fail(`Cannot delete "${party.name}" because it is linked to loan(s): ${linked.map(l=>l.reference).join(', ')}. Delete or reassign those loans first.`);
  }
  // loans first: that message names what to fix; cash history still blocks once the loans are gone
  if(await one(db,'SELECT id FROM cash_allocations WHERE party_id=? LIMIT 1',id))fail('This partner has cash history. Mark the directory record inactive to preserve that history.');

  await run(db,'UPDATE parties SET organization_id=NULL WHERE organization_id=?',id);
  await run(db,'DELETE FROM parties WHERE id=?',id);
  await audit(actor,'party',id,'deleted',party.name);
  return {id,ok:true};
}

export async function listContacts(borrowerId:string) {
  return await all(db,'SELECT * FROM borrower_contacts WHERE borrower_id=? ORDER BY sort_order',borrowerId);
}

export async function saveContacts(borrowerId:string,contacts:{label:string;phoneNumber:string;isPrimary?:boolean}[],actor:string) {
  const rows=contacts.map(c=>({label:String(c.label||'').trim(),phoneNumber:String(c.phoneNumber||'').trim(),isPrimary:!!c.isPrimary})).filter(c=>{
    if(!c.phoneNumber)return false;
    if(!c.label)fail('Each phone number needs a label.');
    return true;
  });
  const markedIndex=rows.findIndex(c=>c.isPrimary);
  rows.forEach((c,i)=>{c.isPrimary=markedIndex===-1?i===0:i===markedIndex;});
  const stamp=now();
  await transaction(db,async()=>{
    await run(db,'DELETE FROM borrower_contacts WHERE borrower_id=?',borrowerId);
    for(const [i,c] of rows.entries())await run(db,'INSERT INTO borrower_contacts (id,borrower_id,label,phone_number,is_primary,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',uuid(),borrowerId,str(c.label,'a label for the phone number',60),str(c.phoneNumber,'a phone number',30),c.isPrimary,i,stamp,stamp);
  });
  await audit(actor,'party',borrowerId,'contacts_updated');
}

export async function borrowerProfile(id:string) {
  const record=await one(db,'SELECT p.*,o.name organization_name FROM parties p LEFT JOIN parties o ON o.id=p.organization_id WHERE p.id=?',id);
  if(!record)fail('Directory record not found.',404);
  const contacts=await listContacts(id);
  const scope=`a.borrower_id=? OR EXISTS(SELECT 1 FROM parties member WHERE member.id=a.borrower_id AND member.organization_id=?)`;
  const loans=await all(db,`SELECT a.id,a.reference,a.type,a.agreement_date,a.face_paise,a.status,a.manager_id,m.name manager_name,COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.account_id=a.id),0) collected_paise FROM accounts a LEFT JOIN parties m ON m.id=a.manager_id WHERE ${scope} ORDER BY a.created_at DESC`,id,id);
  const outstandingPaise=loans.filter(l=>l.type==='SOLO_SELF_MANAGED'||l.type==='JOINT_SELF_MANAGED').reduce((sum,l)=>sum+(l.face_paise-l.collected_paise),0);
  const totalLoans=loans.length,activeLoans=loans.filter(l=>l.status==='ACTIVE').length;
  const bounced=await one(db,`SELECT COUNT(*) count FROM cheques c JOIN accounts a ON a.id=c.account_id WHERE c.status='BOUNCED' AND (${scope})`,id,id);
  const bounceHistory=await all(db,`SELECT a.id account_id,a.reference,c.amount_paise,c.result_confirmed_on bounce_date,br.status resolved_status FROM cheques c JOIN accounts a ON a.id=c.account_id LEFT JOIN bounce_reminders br ON br.cheque_id=c.id WHERE c.status='BOUNCED' AND (${scope}) ORDER BY c.result_confirmed_on DESC`,id,id);
  const documents=await all(db,`SELECT d.id,d.account_id,a.reference account_reference,d.original_filename,d.category,d.mime_type,d.created_at FROM loan_documents d JOIN accounts a ON a.id=d.account_id WHERE ${scope} ORDER BY d.created_at DESC`,id,id);
  return {record,contacts,overview:{totalLoans,activeLoans,outstandingPaise,bouncedChequeCount:bounced.count},loans,bounceHistory,documents};
}

export async function recordReceipt(data:any,accountId:string,actor:string) {
  const account=await one(db,'SELECT * FROM accounts WHERE id=?',accountId);if(!account)fail('Loan not found.',404);
  const amount=money(data.amount);if(amount<=0n)fail('Receipt must be positive.');
  const installmentId=data.installmentId||null;
  if(account.type!=='EXTERNAL'&&!installmentId)fail('Choose the installment paid.');
  if(installmentId){const i=await one(db,'SELECT * FROM installments WHERE id=? AND account_id=?',installmentId,accountId);if(!i)fail('Invalid installment.');const applied=(await one(db,`SELECT COALESCE(SUM(CASE WHEN reversal_of IS NULL THEN amount_paise ELSE -amount_paise END),0) total FROM receipts WHERE installment_id=?`,installmentId)).total;if(amount>BigInt(i.amount_paise-applied))fail('Receipt exceeds the remaining installment amount.');if(data.method!=='PART'&&await one(db,`SELECT id FROM receipts WHERE installment_id=? AND ${ACTIVE_PART} LIMIT 1`,installmentId))fail('This installment is being paid in parts. Add the payment in its part payments panel.',409);}
  const collected=(await one(db,`SELECT COALESCE(SUM(CASE WHEN reversal_of IS NULL THEN amount_paise ELSE -amount_paise END),0) total FROM receipts WHERE account_id=?`,accountId)).total;
  if(amount>BigInt(account.face_paise-collected))fail('Receipt exceeds outstanding face value.');
  const id=uuid();await run(db,'INSERT INTO receipts VALUES (?,?,?,?,?,?,?,?,?,?,?)',id,accountId,installmentId,account.type==='EXTERNAL'?'EXTERNAL_MANAGER':'BORROWER',str(data.method,'a payment method',30),num(amount),date(data.receivedDate),optional(data.reference,120),'CONFIRMED',null,now());await postReceiptCash(id,actor,account.type==='EXTERNAL'?data.cashDestination||'MANAGED':'MANAGED');await audit(actor,'receipt',id,'recorded',`${num(amount)} paise`);
  return {id};
}

/** Nothing left to collect: loan amount minus Cancelled (Through) installments has all been received. */
async function isSettled(accountId:string){
  const a=await one(db,`SELECT a.face_paise,
    COALESCE((SELECT SUM(i.amount_paise) FROM installments i JOIN installment_decisions d ON d.installment_id=i.id AND d.decision='CANCELLED' WHERE i.account_id=a.id),0) cancelled_paise,
    COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.account_id=a.id),0) collected_paise
    FROM accounts a WHERE a.id=?`,accountId);
  return !!a&&Number(a.collected_paise)>=Number(a.face_paise)-Number(a.cancelled_paise);
}

/** Every way money comes in (or an installment is cancelled) ends here: an Active loan with nothing left to collect completes. */
export async function completeIfSettled(accountId:string,actor:string){
  const a=await one(db,'SELECT status FROM accounts WHERE id=?',accountId);
  if(a?.status!=='ACTIVE'||!await isSettled(accountId))return false;
  await run(db,"UPDATE accounts SET status='COMPLETED',updated_at=? WHERE id=? AND status='ACTIVE'",now(),accountId);
  await audit(actor,'account',accountId,'status_changed','COMPLETED (everything received)');
  return true;
}

/** Money taken back off a Completed loan means it is owed again: reopen the loan as Active (only if something is now owed). */
async function reopenIfCompleted(accountId:string,actor:string) {
  if(await isSettled(accountId))return;
  const changed=await run(db,"UPDATE accounts SET status='ACTIVE',updated_at=? WHERE id=? AND status='COMPLETED'",now(),accountId);
  if(changed.changes>0)await audit(actor,'account',accountId,'status_changed','ACTIVE (reopened: payment undone)');
}

export async function reverseReceipt(id:string,data:any,actor:string) {
  const r=await one(db,'SELECT * FROM receipts WHERE id=?',id);if(!r||r.reversal_of||await one(db,'SELECT id FROM receipts WHERE reversal_of=?',id))fail('Receipt cannot be reversed.');
  if(await one(db,"SELECT id FROM cheques WHERE receipt_id=? AND status='PASSED'",id))fail('A confirmed cheque result cannot be reversed here.');
  const reason=str(data.reason,'a reversal reason',500),newId=uuid();
  await run(db,'INSERT INTO receipts VALUES (?,?,?,?,?,?,?,?,?,?,?)',newId,r.account_id,r.installment_id,r.source,r.method,r.amount_paise,date(data.receivedDate||today()),reason,'REVERSAL',id,now());
  await reverseCashSource(id,actor);
  await reopenIfCompleted(r.account_id,actor);
  if(r.method==='PART'&&r.installment_id)await syncPartMode(r.installment_id);
  await audit(actor,'receipt',id,'reversed',reason);return {id:newId};
}

/** SQL: `alias` is its installment's current cheque (no new deposit replaces it). Older ones are locked references. */
export const CURRENT_CHEQUE=(alias:string)=>`NOT EXISTS (SELECT 1 FROM cheques nx WHERE nx.replaces_cheque_id=${alias}.id)`;

export type PartPaymentRow={id?:string;receivedDate:string;amount:string};
type PartPayment={id:string;received_date:string;amount_paise:number};
const ACTIVE_PART=`method='PART' AND reversal_of IS NULL AND NOT EXISTS (SELECT 1 FROM receipts x WHERE x.reversal_of=receipts.id)`;

/** Active part payments (not reversed) for one installment. */
async function partPayments(installmentId:string):Promise<PartPayment[]> {
  return all(db,`SELECT id,received_date,amount_paise FROM receipts WHERE installment_id=? AND ${ACTIVE_PART} ORDER BY received_date,created_at`,installmentId);
}

/** Cheque follows part mode: SET_ASIDE while part payments exist; when none are left it goes back to
 *  BOUNCED if it had bounced (the bounce is only a mark), otherwise PENDING. */
export async function syncPartMode(installmentId:string):Promise<void> {
  const count=(await partPayments(installmentId)).length;
  if(count>0){await run(db,`UPDATE cheques c SET status='SET_ASIDE',updated_at=? WHERE c.installment_id=? AND c.status IN ('PENDING','BOUNCED') AND ${CURRENT_CHEQUE('c')}`,now(),installmentId);return;}
  // older data: a bounced cheque that was part-paid goes back to Bounced
  const bounced=await one(db,`SELECT 1 FROM cheques c JOIN bounce_reminders br ON br.cheque_id=c.id AND br.status<>'CANCELLED' WHERE c.installment_id=? AND ${CURRENT_CHEQUE('c')}`,installmentId);
  await run(db,`UPDATE cheques c SET status=?,updated_at=? WHERE c.installment_id=? AND c.status='SET_ASIDE' AND ${CURRENT_CHEQUE('c')}`,bounced?'BOUNCED':'PENDING',now(),installmentId);
}

/** Replace an installment's part payments with `rows` (the whole panel). Unchanged rows are kept; changed/removed ones are reversed. */
export async function savePartPayments(installmentId:string,rows:PartPaymentRow[],actor:string,canReverse=true) {
  if(!Array.isArray(rows))fail('Send the part payment rows.');
  return transaction(db,async()=>{
    const i=await one(db,`SELECT i.*,a.status account_status,c.status cheque_status,(SELECT d.decision FROM installment_decisions d WHERE d.installment_id=i.id) decision
      FROM installments i JOIN accounts a ON a.id=i.account_id LEFT JOIN cheques c ON c.installment_id=i.id AND ${CURRENT_CHEQUE('c')} WHERE i.id=?`,installmentId);
    if(!i)fail('Installment not found.',404);
    if(i.account_status!=='ACTIVE')fail('Part payments can only be recorded on an active loan.');
    if(i.decision==='CANCELLED')fail('This installment is cancelled.');
    if(i.cheque_status==='PASSED')fail('Undo the cheque result first.',409);
    if(i.cheque_status==='BOUNCED')fail('This cheque bounced. Add a new date for it, then record part payments on the new one.',409);
    if(await one(db,`SELECT id FROM receipts WHERE installment_id=? AND method<>'PART' AND reversal_of IS NULL AND NOT EXISTS (SELECT 1 FROM receipts x WHERE x.reversal_of=receipts.id) LIMIT 1`,installmentId))
      fail('This installment already has a payment recorded another way.');
    const existing=await partPayments(installmentId),current=today();
    const seen=new Set<string>();
    const parsed=rows.map(row=>{
      if(row.id&&!existing.some(p=>p.id===row.id))fail('Part payment not found.');
      if(row.id){if(seen.has(row.id))fail('A part payment is listed twice.');seen.add(row.id);}
      const receivedDate=date(row.receivedDate);
      if(receivedDate>current)fail('A part payment cannot be dated in the future.');
      const paise=money(row.amount);if(paise<=0n)fail('Each part payment must be more than zero.');
      return {id:row.id,receivedDate,paise};
    });
    const total=parsed.reduce((n,r)=>n+r.paise,0n);
    if(total>BigInt(i.amount_paise))fail('Part payments exceed the installment amount.');
    const kept=new Set(parsed.filter(r=>r.id&&existing.some(p=>p.id===r.id&&p.received_date===r.receivedDate&&BigInt(p.amount_paise)===r.paise)).map(r=>r.id));
    if(!canReverse&&existing.some(p=>!kept.has(p.id)))fail('Changing or removing a recorded part payment needs the Reverse payments permission.',403);
    for(const p of existing)if(!kept.has(p.id))await reverseReceipt(p.id,{reason:'Part payment changed'},actor);
    for(const r of parsed)if(!r.id||!kept.has(r.id))await recordReceipt({amount:`${r.paise/100n}.${String(r.paise%100n).padStart(2,'0')}`,method:'PART',installmentId,receivedDate:r.receivedDate,reference:''},i.account_id,actor);
    await syncPartMode(installmentId);
    await audit(actor,'installment',installmentId,'part_payments_saved',`${parsed.length} part payments`);
    await completeIfSettled(i.account_id,actor);
    const part_payments=await partPayments(installmentId);
    return {installmentId,paid_paise:part_payments.reduce((n,p)=>n+p.amount_paise,0),part_payments};
  });
}

export const shiftDate = (value:string, days:number) => { const d=new Date(value+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10); };

export async function businessDashboard() {
  const current=today(),yesterday=shiftDate(current,-1),weekEnd=shiftDate(current,7);
  const metrics=await one(db,`WITH operational AS (
    SELECT c.status,c.scheduled_date,c.amount_paise,i.amount_paise installment_amount,
      COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.installment_id=i.id),0) paid_paise
    FROM cheques c JOIN installments i ON i.id=c.installment_id JOIN accounts a ON a.id=c.account_id
    WHERE a.type IN ('SOLO_SELF_MANAGED','JOINT_SELF_MANAGED') AND a.status='ACTIVE' AND ${CURRENT_CHEQUE('c')}
  ), eligible AS (SELECT * FROM operational WHERE paid_paise<installment_amount),
  dates AS (SELECT ?::text today_date,?::text yesterday_date,?::text week_end_date)
  SELECT
    COUNT(*) FILTER (WHERE status='PENDING' AND scheduled_date=today_date) today_count,
    COALESCE(SUM(amount_paise) FILTER (WHERE status='PENDING' AND scheduled_date=today_date),0) today_amount,
    COUNT(*) FILTER (WHERE status='PENDING' AND scheduled_date=yesterday_date) yesterday_count,
    COALESCE(SUM(amount_paise) FILTER (WHERE status='PENDING' AND scheduled_date=yesterday_date),0) yesterday_amount,
    COUNT(*) FILTER (WHERE status='PENDING' AND scheduled_date<yesterday_date) older_count,
    COALESCE(SUM(amount_paise) FILTER (WHERE status='PENDING' AND scheduled_date<yesterday_date),0) older_amount,
    COUNT(*) FILTER (WHERE status='BOUNCED') bounced_count,
    COALESCE(SUM(amount_paise) FILTER (WHERE status='BOUNCED'),0) bounced_amount,
    COUNT(*) FILTER (WHERE status='BOUNCED' OR (status='PENDING' AND scheduled_date<yesterday_date)) followup_count,
    COALESCE(SUM(amount_paise) FILTER (WHERE status='BOUNCED' OR (status='PENDING' AND scheduled_date<yesterday_date)),0) followup_amount,
    COUNT(*) FILTER (WHERE status='PENDING' AND scheduled_date>today_date AND scheduled_date<=week_end_date) upcoming_count,
    COALESCE(SUM(amount_paise) FILTER (WHERE status='PENDING' AND scheduled_date>today_date AND scheduled_date<=week_end_date),0) upcoming_amount
  FROM eligible CROSS JOIN dates`,current,yesterday,weekEnd);
  const group=(prefix:string)=>({count:metrics[prefix+'_count'],amount:metrics[prefix+'_amount']});
  return {today:current,yesterday,weekEnd,metrics:{today:group('today'),yesterday:group('yesterday'),olderPending:group('older'),bounced:group('bounced'),followup:group('followup'),upcoming:group('upcoming')}};
}

export async function collectionsForecast() {
  const start=today(),end=shiftDate(start,9);
  const rows=await all(db,`WITH operational AS (
    SELECT c.scheduled_date,c.amount_paise,i.amount_paise installment_amount,
      COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.installment_id=i.id),0) paid_paise
    FROM cheques c JOIN installments i ON i.id=c.installment_id JOIN accounts a ON a.id=c.account_id
    WHERE a.type IN ('SOLO_SELF_MANAGED','JOINT_SELF_MANAGED') AND a.status='ACTIVE'
      AND c.status='PENDING' AND c.scheduled_date>=? AND c.scheduled_date<=?
  )
  SELECT scheduled_date AS date,COALESCE(SUM(amount_paise),0) total
  FROM operational WHERE paid_paise<installment_amount GROUP BY scheduled_date`,start,end);
  const byDate=new Map(rows.map((r:any)=>[r.date,Number(r.total)]));
  const days=Array.from({length:10},(_,i)=>{const d=shiftDate(start,i);return {date:d,total:byDate.get(d)??0};});
  return {days,grandTotal:days.reduce((n,d)=>n+d.total,0),start,end};
}

export async function collectionsDetail(d:string) {
  date(d);
  const rows=await all(db,`WITH operational AS (
    SELECT a.reference,a.id account_id,c.amount_paise,
      COALESCE(org.name,p.name,'') borrower_name,
      COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.installment_id=i.id),0) paid_paise,
      i.amount_paise installment_amount
    FROM cheques c JOIN installments i ON i.id=c.installment_id JOIN accounts a ON a.id=c.account_id
    LEFT JOIN parties p ON p.id=a.borrower_id LEFT JOIN parties org ON org.id=p.organization_id
    WHERE a.type IN ('SOLO_SELF_MANAGED','JOINT_SELF_MANAGED') AND a.status='ACTIVE'
      AND c.status='PENDING' AND c.scheduled_date=?
  )
  SELECT reference,account_id,borrower_name,amount_paise FROM operational
  WHERE paid_paise<installment_amount ORDER BY borrower_name`,d);
  return {date:d,rows};
}

const DOCUMENT_CATEGORIES = ['AGREEMENT','CHEQUE','BORROWER_DOCUMENT','OTHER'];

export async function listDocuments(accountId:string) {
  return await all(db,'SELECT * FROM loan_documents WHERE account_id=? ORDER BY created_at DESC',accountId);
}

export async function createDocumentRecord(accountId:string,data:{category:string;originalFilename:string;storagePath:string;mimeType:string;originalSizeBytes:number;storedSizeBytes:number},actor:string,id?:string) {
  const category=data.category?data.category:'OTHER';
  if(!DOCUMENT_CATEGORIES.includes(category))fail('Choose a valid category.');
  const docId=id??uuid();
  await run(db,'INSERT INTO loan_documents (id,account_id,category,original_filename,storage_path,mime_type,original_size_bytes,stored_size_bytes,uploaded_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',docId,accountId,category,data.originalFilename,data.storagePath,data.mimeType,data.originalSizeBytes,data.storedSizeBytes,actor,now());
  await audit(actor,'document',docId,'created',data.originalFilename);
  return {id:docId};
}

export async function getDocumentOrFail(accountId:string,docId:string) {
  const row=await one(db,'SELECT * FROM loan_documents WHERE id=? AND account_id=?',docId,accountId);
  if(!row)fail('Document not found.',404);
  return row;
}

export async function deleteDocumentRecord(accountId:string,docId:string,actor:string) {
  await getDocumentOrFail(accountId,docId);
  await run(db,'DELETE FROM loan_documents WHERE id=?',docId);
  await audit(actor,'document',docId,'deleted');
}

export async function chequeList(view:string,selectedDate?:string,endDate?:string) {
  const current=today(),yesterday=shiftDate(current,-1),weekEnd=shiftDate(current,7);
  const selected=date(selectedDate||(view==='yesterday'?yesterday:current));
  const selectedEnd=date(endDate||selected);
  if((view==='today'||view==='schedule')&&selectedEnd<selected)fail('End date must be on or after start date.');
  const filters:Record<string,{where:string;params:string[]}>={
    today:{where:"scheduled_date>=? AND scheduled_date<=? AND status='PENDING' AND paid_paise<installment_amount",params:[selected,selectedEnd]},
    // every cheque in the range whatever its result (Cheque Schedule PDF default); completed loans included
    schedule:{where:"scheduled_date>=? AND scheduled_date<=?",params:[selected,selectedEnd]},
    yesterday:{where:"scheduled_date=? AND status<>'SET_ASIDE' AND (status='PASSED' OR paid_paise<installment_amount)",params:[selected]},
    older:{where:"scheduled_date<? AND status='PENDING' AND paid_paise<installment_amount",params:[selected]},
    followup:{where:"(status='BOUNCED' OR (status='PENDING' AND scheduled_date<?)) AND paid_paise<installment_amount AND NOT superseded",params:[yesterday]},
    upcoming:{where:"scheduled_date>? AND scheduled_date<=? AND status='PENDING' AND paid_paise<installment_amount",params:[current,weekEnd]}
  };
  const filter=filters[view];if(!filter)fail('Unknown cheque list.');
  const rows=await all(db,`WITH operational AS (
    SELECT c.*,NOT ${CURRENT_CHEQUE('c')} superseded,i.sequence_no,(SELECT COUNT(*) FROM installments x WHERE x.account_id=i.account_id) installment_count,i.amount_paise installment_amount,a.reference,
      CASE WHEN p.kind = 'PERSON' THEN p.name ELSE '' END AS borrower_person_name,
      CASE WHEN p.kind = 'ORGANIZATION' THEN p.name ELSE org.name END AS organization_name,
      COALESCE(org.name,p.name) borrower_name,
      COALESCE(NULLIF(org.phone,''),NULLIF(p.phone,''),'') borrower_phone,
      COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.installment_id=i.id),0) paid_paise
    FROM cheques c JOIN installments i ON i.id=c.installment_id
    JOIN accounts a ON a.id=c.account_id LEFT JOIN parties p ON p.id=a.borrower_id LEFT JOIN parties org ON org.id=p.organization_id
    WHERE a.type IN ('SOLO_SELF_MANAGED','JOINT_SELF_MANAGED') AND ${view==='schedule'?"a.status IN ('ACTIVE','COMPLETED')":"a.status='ACTIVE'"}
  ) SELECT * FROM operational WHERE ${filter.where} ORDER BY scheduled_date,borrower_name,sequence_no`,...filter.params);
  return {view,date:selected,endDate:selectedEnd,today:current,yesterday,weekEnd,rows,count:rows.length,amount:rows.reduce((n,r)=>n+r.amount_paise,0)};
}

export async function setInstallmentDate(id:string,dueDate:string,actor:string) {
  const due=date(dueDate);
  // checks and the write in one transaction, so a result saved at the same moment cannot slip between them
  return transaction(db,async()=>{
  const row=await one(db,`SELECT i.due_date,i.amount_paise,a.status account_status,c.id cheque_id,c.status cheque_status,c.scheduled_date cheque_date,c.replaces_cheque_id,(SELECT p.scheduled_date FROM cheques p WHERE p.id=c.replaces_cheque_id) bounced_date,(SELECT d.decision FROM installment_decisions d WHERE d.installment_id=i.id) decision,
    COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.installment_id=i.id),0) paid_paise
    FROM installments i JOIN accounts a ON a.id=i.account_id LEFT JOIN cheques c ON c.installment_id=i.id AND ${CURRENT_CHEQUE('c')} WHERE i.id=?`,id);
  if(!row)fail('Installment not found.',404);
  if(row.account_status!=='ACTIVE')fail('This loan is not active. Set it back to Active first.',409);
  if(row.decision==='CANCELLED')fail('This installment is cancelled.',409);
  if(Number(row.paid_paise)>=Number(row.amount_paise))fail('This installment is already paid, so its date cannot change.',409);
  if(row.cheque_status==='BOUNCED')fail('This cheque bounced. Add a new date for it instead.',409);
  if(row.cheque_status&&!['PENDING','SET_ASIDE'].includes(row.cheque_status))fail('This cheque already has a bank result, so its date cannot change.',409);
  if(row.replaces_cheque_id){
    if(due<row.bounced_date)fail('The new date cannot be before the bounced cheque date.'); // same rule as adding it
    if(row.cheque_date===due)return {id,dueDate:due};
    await run(db,'UPDATE cheques SET scheduled_date=?,updated_at=? WHERE id=?',due,now(),row.cheque_id);
    await audit(actor,'cheque',row.cheque_id,'redeposit_date_changed',`${row.cheque_date} -> ${due}`);
    return {id,dueDate:due};
  }
  if(row.due_date===due)return {id,dueDate:due};
  await run(db,'UPDATE installments SET due_date=?,manually_overridden=1 WHERE id=?',due,id);
  if(row.cheque_id)await run(db,'UPDATE cheques SET scheduled_date=?,updated_at=? WHERE id=?',due,now(),row.cheque_id);
  await audit(actor,'installment',id,'date_changed',`${row.due_date} -> ${due}`);
  return {id,dueDate:due};
  });
}

/** External loans have no cheques: an installment is marked Passed (records a return) or Cancelled (no money expected). OPEN undoes a cancel. */
/** Active payments on an installment that are not part payments: what Through "Passed" (or a recorded payment) put there. */
const PASSED_RECEIPTS=`SELECT r.id FROM receipts r WHERE r.installment_id=? AND r.reversal_of IS NULL AND r.method<>'PART' AND NOT EXISTS (SELECT 1 FROM receipts x WHERE x.reversal_of=r.id) ORDER BY r.created_at`;

/**
 * Undo Passed on a Through installment: reverse the payment Passed recorded (and its cash), so the amount is owed again.
 * Part payments are kept. A loan that completed because of it goes back to Active (reverseReceipt → reopenIfCompleted).
 */
export async function undoInstallmentPassed(id:string,actor:string) {
  const row=await one(db,`SELECT i.account_id,a.type,a.status account_status,(SELECT d.decision FROM installment_decisions d WHERE d.installment_id=i.id) decision
    FROM installments i JOIN accounts a ON a.id=i.account_id WHERE i.id=?`,id);
  if(!row)fail('Installment not found.',404);
  if(row.type!=='EXTERNAL')fail('Undo the cheque result for this loan instead.');
  if(!['ACTIVE','COMPLETED'].includes(row.account_status))fail('This loan is not active. Set it back to Active first.',409);
  if(row.decision==='CANCELLED')fail('This installment is cancelled, not passed.',409);
  return transaction(db,async()=>{
    const receipts=await all(db,PASSED_RECEIPTS,id);
    if(!receipts.length)fail('Nothing was marked Passed on this installment.',409);
    for(const r of receipts)await reverseReceipt(r.id,{reason:'Undo Passed'},actor);
    await audit(actor,'installment',id,'passed_undone');
    return {id,reversed:receipts.length};
  });
}

/** The date money came in: chosen (or today), never in the future, never before the loan date when chosen. */
function receivedOn(value:unknown,agreementDate:string|null){
  const received=date(value||today());
  if(received>today())fail('The received date cannot be in the future.');
  if(value&&agreementDate&&received<agreementDate)fail('The received date cannot be before the loan date.');
  return received;
}

/** Move one payment to another date: reverse it on its old date and record it again (same amount, method, cash destination). No status change. */
async function moveReceiptDate(receiptId:string,received:string,actor:string){
  const r=await one(db,`SELECT r.*,(SELECT m.managed_in_paise FROM cash_movements m WHERE m.event_key=?) managed_in FROM receipts r WHERE r.id=?`,'receipt:'+receiptId,receiptId);
  if(!r||r.reversal_of||await one(db,'SELECT id FROM receipts WHERE reversal_of=?',receiptId))fail('This payment cannot be changed.',409);
  await run(db,'INSERT INTO receipts VALUES (?,?,?,?,?,?,?,?,?,?,?)',uuid(),r.account_id,r.installment_id,r.source,r.method,r.amount_paise,r.received_date,`Received date changed to ${received}`,'REVERSAL',receiptId,now());
  await reverseCashSource(receiptId,actor);
  await audit(actor,'receipt',receiptId,'reversed',`Received date changed to ${received}`);
  const destination=r.managed_in!=null&&Number(r.managed_in)===0?'OUTSIDE':'MANAGED';
  return recordReceipt({amount:(Number(r.amount_paise)/100).toFixed(2),method:r.method,installmentId:r.installment_id,receivedDate:received,reference:r.reference||'',cashDestination:destination},r.account_id,actor);
}

/**
 * Change the received date of an installment already marked Passed, any loan type. Each payment is reversed on its old
 * date and recorded again on the new one, so receipts and the cash ledger stay append-only and the loan status is unchanged.
 * Solo / Joint: the current cheque must be Passed; it is relinked to the new receipt and its result date follows.
 * Part payments are not touched: their dates are edited in the part payments panel.
 */
export async function setInstallmentReceivedDate(id:string,receivedDate:string,actor:string) {
  const row=await one(db,`SELECT i.account_id,a.type,a.status account_status,a.agreement_date,(SELECT d.decision FROM installment_decisions d WHERE d.installment_id=i.id) decision,
    c.id cheque_id,c.status cheque_status,c.receipt_id
    FROM installments i JOIN accounts a ON a.id=i.account_id LEFT JOIN cheques c ON c.installment_id=i.id AND ${CURRENT_CHEQUE('c')} WHERE i.id=?`,id);
  if(!row)fail('Installment not found.',404);
  if(!['ACTIVE','COMPLETED'].includes(row.account_status))fail('This loan is not active. Set it back to Active first.',409);
  if(row.decision==='CANCELLED')fail('This installment is cancelled, not passed.',409);
  if(!receivedDate)fail('Choose the date the money was received.');
  const received=receivedOn(receivedDate,row.agreement_date);
  return transaction(db,async()=>{
    if(row.type!=='EXTERNAL'){
      if(row.cheque_status!=='PASSED'||!row.receipt_id)fail('Nothing was marked Passed on this installment.',409);
      const old=await one(db,'SELECT received_date FROM receipts WHERE id=?',row.receipt_id);
      if(old?.received_date===received)return {id,receivedDate:received,changed:0};
      const moved=await moveReceiptDate(row.receipt_id,received,actor);
      await run(db,'UPDATE cheques SET receipt_id=?,result_confirmed_on=?,updated_at=? WHERE id=?',moved.id,received,now(),row.cheque_id);
      await audit(actor,'installment',id,'received_date_changed',`Received on ${received}`);
      return {id,receivedDate:received,changed:1};
    }
    const passed=await all(db,PASSED_RECEIPTS,id);
    if(!passed.length)fail('Nothing was marked Passed on this installment.',409);
    let changed=0;
    for(const p of passed){
      const r=await one(db,'SELECT received_date FROM receipts WHERE id=?',p.id);
      if(r.received_date===received)continue;
      await moveReceiptDate(p.id,received,actor);changed++;
    }
    if(changed)await audit(actor,'installment',id,'received_date_changed',`Received on ${received}`);
    return {id,receivedDate:received,changed};
  });
}

/** Through installment: Passed (records the remaining amount as received on receivedDate, default today), Cancelled, or OPEN (undo cancel). */
export async function setInstallmentDecision(id:string,decision:string,actor:string,receivedDate?:string) {
  if(!['PASSED','CANCELLED','OPEN'].includes(decision))fail('Choose Passed or Cancelled.');
  const row=await one(db,`SELECT i.account_id,i.amount_paise,a.type,a.status account_status,a.agreement_date,(SELECT d.decision FROM installment_decisions d WHERE d.installment_id=i.id) decision,
    COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.installment_id=i.id),0) paid_paise
    FROM installments i JOIN accounts a ON a.id=i.account_id WHERE i.id=?`,id);
  if(!row)fail('Installment not found.',404);
  if(row.type!=='EXTERNAL')fail('Confirm the cheque result for this loan instead.');
  // undoing a Cancel may reopen a loan that completed because of it
  if(row.account_status!=='ACTIVE'&&!(decision==='OPEN'&&row.account_status==='COMPLETED'))fail('This loan is not active. Set it back to Active first.',409);
  const remaining=Number(row.amount_paise)-Number(row.paid_paise);
  if(decision==='PASSED'){
    if(row.decision==='CANCELLED')fail('This installment is cancelled. Undo the cancel first.',409);
    if(remaining<=0)fail('This installment is already paid.',409);
    const received=receivedOn(receivedDate,row.agreement_date);
    await transaction(db,async()=>{
      await recordReceipt({amount:(remaining/100).toFixed(2),method:'BANK_TRANSFER',installmentId:id,receivedDate:received,reference:'',cashDestination:'MANAGED'},row.account_id,actor);
      await completeIfSettled(row.account_id,actor);
    });
    return {id,decision};
  }
  if(decision==='CANCELLED'&&Number(row.paid_paise)>0)fail('A return is recorded on this installment. Reverse it before cancelling.',409);
  await transaction(db,async()=>{
    if(decision==='OPEN')await run(db,'DELETE FROM installment_decisions WHERE installment_id=?',id);
    else await run(db,'INSERT INTO installment_decisions (installment_id,decision,decided_on,actor_id,updated_at) VALUES (?,?,?,?,?) ON CONFLICT (installment_id) DO UPDATE SET decision=EXCLUDED.decision,decided_on=EXCLUDED.decided_on,actor_id=EXCLUDED.actor_id,updated_at=EXCLUDED.updated_at',id,decision,today(),actor,now());
    await audit(actor,'installment',id,decision==='OPEN'?'cancel_undone':'cancelled');
    if(decision==='OPEN')await reopenIfCompleted(row.account_id,actor);
    else await completeIfSettled(row.account_id,actor);
  });
  return {id,decision};
}

/** Passed (money received on receivedDate, default today) or Bounced (dated today). */
export async function confirmChequeResult(id:string,result:string,actor:string,receivedDate?:string) {
  if(!['PASSED','BOUNCED'].includes(result))fail('Choose Passed or Bounced.');
  const cheque=await one(db,`SELECT c.*,a.type,a.status account_status,a.agreement_date,i.amount_paise installment_amount,
    COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.installment_id=i.id),0) paid_paise
    FROM cheques c JOIN accounts a ON a.id=c.account_id JOIN installments i ON i.id=c.installment_id WHERE c.id=?`,id);
  if(!cheque||!['SOLO_SELF_MANAGED','JOINT_SELF_MANAGED'].includes(cheque.type))fail('Cheque not found.',404);
  if(cheque.account_status!=='ACTIVE')fail('This loan is not active. Set it back to Active first.',409);
  if(cheque.status==='SET_ASIDE')fail('This installment is being paid in parts. Use its part payments panel.',409);
  if(result==='BOUNCED'&&cheque.scheduled_date>today())fail('A cheque that is not due yet cannot be marked Bounced.');
  if(cheque.status==='BOUNCED')fail('This cheque bounced. Add a new date for it and mark that one instead.',409);
  if(cheque.status!=='PENDING')fail('This cheque already has a confirmed result.',409);
  const remaining=cheque.installment_amount-cheque.paid_paise;
  const received=result==='PASSED'?receivedOn(receivedDate,cheque.agreement_date):today();
  let receiptId:string|null=null;
  if(result==='PASSED'){
    if(remaining<cheque.amount_paise)fail('Cheque amount exceeds the open installment. Reconcile earlier payments before confirming it.');
    const receipt=await recordReceipt({amount:(cheque.amount_paise/100).toFixed(2),method:'CHEQUE',installmentId:cheque.installment_id,receivedDate:received,reference:''},cheque.account_id,actor);
    receiptId=receipt.id;
  }
  let confirmedOn=received;
  await transaction(db,async()=>{
    const stamp=now();
    confirmedOn=result==='PASSED'?received:today();
    await run(db,'UPDATE cheques SET status=?,result_confirmed_on=?,result_confirmed_at=?,result_actor_id=?,receipt_id=?,updated_at=? WHERE id=?',result,confirmedOn,stamp,actor,receiptId,stamp,id);
    await audit(actor,'cheque',id,result==='PASSED'?'passed_confirmed':'bounced_confirmed',`${cheque.replaces_cheque_id?'New date; ':''}Scheduled ${cheque.scheduled_date}; amount ${cheque.amount_paise} paise`);
    if(result==='PASSED')await completeIfSettled(cheque.account_id,actor);
    if(result==='BOUNCED'){
      const account=await one(db,'SELECT borrower_id FROM accounts WHERE id=?',cheque.account_id);
      const reminderId=uuid();
      await run(db,`INSERT INTO bounce_reminders (id,cheque_id,account_id,borrower_id,amount_paise,bounce_date,status,created_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT (cheque_id) DO UPDATE SET status='PENDING',bounce_date=EXCLUDED.bounce_date,amount_paise=EXCLUDED.amount_paise,resolved_at=NULL,resolved_by=NULL`,reminderId,id,cheque.account_id,account.borrower_id,cheque.amount_paise,confirmedOn,'PENDING',stamp);
      const inserted=await one(db,'SELECT id FROM bounce_reminders WHERE cheque_id=?',id);
      if(inserted){
        await run(db,`INSERT INTO notifications (id,kind,bounce_reminder_id,read_at,created_at) VALUES (?,?,?,NULL,?) ON CONFLICT (bounce_reminder_id) DO UPDATE SET read_at=NULL,created_at=EXCLUDED.created_at`,uuid(),'CHEQUE_BOUNCED',inserted.id,stamp);
      }
    }
  });
  return {id,status:result,confirmedOn,receiptId};
}

/** Passed / Bounced for several cheques of one loan at once; all or nothing. A cheque not yet due cannot bounce. */
export async function confirmChequeResults(ids:unknown,result:string,actor:string,receivedDate?:string) {
  if(!['PASSED','BOUNCED'].includes(result))fail('Choose Passed or Bounced.');
  if(!Array.isArray(ids)||ids.length===0)fail('Select at least one installment.');
  const unique=[...new Set((ids as unknown[]).map(String))];
  if(unique.length>500)fail('Too many installments selected.');
  return transaction(db,async()=>{
    const rows=await all(db,`SELECT id,account_id,scheduled_date,status FROM cheques WHERE id IN (${unique.map(()=>'?').join(',')})`,...unique);
    if(rows.length!==unique.length)fail('Cheque not found.',404);
    if(new Set(rows.map((r:any)=>r.account_id)).size>1)fail('Select installments from one loan only.');
    // Check every cheque before writing any, so a refusal leaves nothing half-done even inside a caller's transaction
    if(result==='BOUNCED'&&rows.some((r:any)=>r.scheduled_date>today()))fail('A cheque that is not due yet cannot be marked Bounced.');
    if(rows.some((r:any)=>r.status==='BOUNCED'))fail('This cheque bounced. Add a new date for it and mark that one instead.',409);
    if(rows.some((r:any)=>r.status==='SET_ASIDE'))fail('This installment is being paid in parts. Use its part payments panel.',409);
    if(rows.some((r:any)=>r.status!=='PENDING'))fail('This cheque already has a confirmed result.',409);
    const done=[];
    for(const r of [...rows].sort((x:any,y:any)=>x.scheduled_date.localeCompare(y.scheduled_date)))done.push(await confirmChequeResult(r.id,result,actor,receivedDate));
    return {status:result,count:done.length,results:done};
  },60000);
}

/** Borrower paid everything early: pay every open installment on `receivedDate` and mark the loan Completed (Solo / Joint only). */
export async function closeLoan(accountId:string,data:any,actor:string) {
  const receivedDate=date(data?.receivedDate||today());
  if(receivedDate>today())fail('The payment date cannot be in the future.');
  const method='EARLY_CLOSE'; // a label only; amounts and cash are the same whatever the method
  return transaction(db,async()=>{
    const account=await one(db,'SELECT id,type,status,reference FROM accounts WHERE id=?',accountId);
    if(!account)fail('Loan not found.',404);
    if(!['SOLO_SELF_MANAGED','JOINT_SELF_MANAGED'].includes(account.type))fail('Only Solo and Joint loans can be closed here.');
    if(account.status!=='ACTIVE')fail('Only an active loan can be closed.');
    const open=await all(db,`SELECT i.id,i.sequence_no,i.amount_paise,c.id cheque_id,c.status cheque_status,
      COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.installment_id=i.id),0) paid_paise
      FROM installments i LEFT JOIN cheques c ON c.installment_id=i.id AND ${CURRENT_CHEQUE('c')} WHERE i.account_id=? ORDER BY i.sequence_no`,accountId);
    let total=0,count=0;
    const stamp=now();
    for(const i of open){
      const remaining=Number(i.amount_paise)-Number(i.paid_paise);
      if(remaining<=0)continue;
      const amount=(remaining/100).toFixed(2);
      if(i.cheque_status==='SET_ASIDE'){
        await recordReceipt({amount,method:'PART',installmentId:i.id,receivedDate,reference:'Loan closed early'},accountId,actor);
      }else{
        const receipt=await recordReceipt({amount,method,installmentId:i.id,receivedDate,reference:'Loan closed early'},accountId,actor);
        if(i.cheque_status==='PENDING'&&Number(i.paid_paise)===0){
          await run(db,"UPDATE cheques SET status='PASSED',result_confirmed_on=?,result_confirmed_at=?,result_actor_id=?,receipt_id=?,updated_at=? WHERE id=? AND status='PENDING'",receivedDate,stamp,actor,receipt.id,stamp,i.cheque_id);
          await audit(actor,'cheque',i.cheque_id,'passed_confirmed',`Loan closed early; amount ${remaining} paise`);
        }else if(i.cheque_status==='BOUNCED'&&Number(i.paid_paise)===0){
          // the bounced cheque stays as the reference; the payment is its new deposit, already passed
          const next=uuid();
          await run(db,`INSERT INTO cheques (id,account_id,installment_id,replaces_cheque_id,scheduled_date,amount_paise,status,result_confirmed_on,result_confirmed_at,result_actor_id,receipt_id,created_at,updated_at)
            VALUES (?,?,?,?,?,?,'PASSED',?,?,?,?,?,?)`,next,accountId,i.id,i.cheque_id,receivedDate,remaining,receivedDate,stamp,actor,receipt.id,stamp,stamp);
          await audit(actor,'cheque',next,'passed_confirmed',`Loan closed early; new date; amount ${remaining} paise`);
        }
      }
      total+=remaining;count++;
    }
    await run(db,"UPDATE accounts SET status='COMPLETED',updated_at=? WHERE id=?",stamp,accountId);
    await audit(actor,'account',accountId,'closed_early',`${count} installments; ${total} paise; received ${receivedDate}`);
    return {id:accountId,status:'COMPLETED',installments:count,amount_paise:total};
  },60000);
}

/** A bounced cheque gets a new deposit of the same installment on `dueDate` (any cheque). The bounced one stays as a locked reference. */
export async function addRedeposit(chequeId:string,dueDate:string,actor:string) {
  const due=date(dueDate);
  return transaction(db,async()=>{
    const c=await one(db,`SELECT c.*,a.type,a.status account_status,i.amount_paise installment_amount,
      COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.installment_id=i.id),0) paid_paise
      FROM cheques c JOIN accounts a ON a.id=c.account_id JOIN installments i ON i.id=c.installment_id WHERE c.id=?`,chequeId);
    if(!c||!['SOLO_SELF_MANAGED','JOINT_SELF_MANAGED'].includes(c.type))fail('Cheque not found.',404);
    if(c.account_status!=='ACTIVE')fail('This loan is not active. Set it back to Active first.',409);
    if(c.status!=='BOUNCED')fail('Only a bounced cheque gets a new date.',409);
    if(await one(db,'SELECT id FROM cheques WHERE replaces_cheque_id=?',chequeId))fail('This cheque already has a new date.',409);
    if(due<c.scheduled_date)fail('The new date cannot be before the bounced cheque date.');
    const remaining=Number(c.installment_amount)-Number(c.paid_paise);
    if(remaining<=0)fail('This installment is already paid.',409);
    const id=uuid(),stamp=now();
    await run(db,'INSERT INTO cheques (id,account_id,installment_id,replaces_cheque_id,scheduled_date,amount_paise,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',id,c.account_id,c.installment_id,chequeId,due,remaining,'PENDING',stamp,stamp);
    await audit(actor,'cheque',id,'redeposit_added',`New date ${due} for the cheque bounced on ${c.result_confirmed_on||c.scheduled_date}; amount ${remaining} paise`);
    return {id,scheduledDate:due,amount_paise:remaining};
  });
}

/** Take back a new date added by mistake (only while it has nothing recorded): the bounced cheque is current again. */
export async function removeRedeposit(chequeId:string,actor:string) {
  return transaction(db,async()=>{
    const c=await one(db,'SELECT id,status,replaces_cheque_id FROM cheques WHERE id=?',chequeId);
    if(!c||!c.replaces_cheque_id)fail('New date not found.',404);
    if(c.status!=='PENDING')fail('This new date already has a result or part payments. Undo those first.',409);
    if(await one(db,'SELECT id FROM cheques WHERE replaces_cheque_id=?',chequeId))fail('This new date has its own new date. Remove that first.',409);
    await run(db,'DELETE FROM cheques WHERE id=?',chequeId);
    await audit(actor,'cheque',chequeId,'redeposit_removed','New date removed');
    return {id:chequeId,removed:true};
  });
}

/** Undo a Passed/Bounced click made by mistake: cheque back to PENDING; Passed also reverses its receipt and cash. */
export async function resetChequeResult(id:string,actor:string) {
  const cheque=await one(db,'SELECT c.*,a.type FROM cheques c JOIN accounts a ON a.id=c.account_id WHERE c.id=?',id);
  if(!cheque||!['SOLO_SELF_MANAGED','JOINT_SELF_MANAGED'].includes(cheque.type))fail('Cheque not found.',404);
  if(cheque.status==='SET_ASIDE')fail('This installment has part payments. Change them from the installment.',409);
  if(cheque.status==='PENDING')fail('This cheque has no result to undo.',409);
  const next=await one(db,'SELECT id,status FROM cheques WHERE replaces_cheque_id=?',id);
  if(next&&next.status!=='PENDING')fail('Its new deposit already has a result or part payments. Undo those first.',409);
  let status='PENDING';
  await transaction(db,async()=>{
    const stamp=now();
    if(next){await run(db,"DELETE FROM cheques WHERE id=? AND status='PENDING'",next.id);await audit(actor,'cheque',next.id,'redeposit_removed','Bounce undone');}
    if(cheque.status==='PASSED'&&cheque.receipt_id&&!await one(db,'SELECT id FROM receipts WHERE reversal_of=?',cheque.receipt_id)){
      const r=await one(db,'SELECT * FROM receipts WHERE id=?',cheque.receipt_id);
      await run(db,'INSERT INTO receipts VALUES (?,?,?,?,?,?,?,?,?,?,?)',uuid(),r.account_id,r.installment_id,r.source,r.method,r.amount_paise,today(),'Cheque result undone','REVERSAL',r.id,stamp);
      await reverseCashSource(r.id,actor);
      await reopenIfCompleted(r.account_id,actor);
    }
    if(cheque.status==='BOUNCED'){
      await run(db,"UPDATE bounce_reminders SET status='CANCELLED',resolved_at=?,resolved_by=? WHERE cheque_id=? AND status='PENDING'",stamp,actor,id);
      await run(db,'UPDATE notifications SET read_at=? WHERE bounce_reminder_id IN (SELECT id FROM bounce_reminders WHERE cheque_id=?) AND read_at IS NULL',stamp,id);
    }
    const bounce=cheque.status==='PASSED'?await one(db,"SELECT bounce_date FROM bounce_reminders WHERE cheque_id=? AND status<>'CANCELLED'",id):null;
    const back=bounce?'BOUNCED':'PENDING';
    const changed=await run(db,"UPDATE cheques SET status=?,result_confirmed_on=?,result_confirmed_at=?,result_actor_id=?,receipt_id=NULL,updated_at=? WHERE id=? AND status=?",
      back,bounce?bounce.bounce_date:null,bounce?stamp:null,bounce?actor:null,stamp,id,cheque.status);
    if(changed.changes===0)fail('This cheque result just changed. Refresh and try again.',409);
    await audit(actor,'cheque',id,'result_undone',`Was ${cheque.status}; now ${back}; scheduled ${cheque.scheduled_date}; amount ${cheque.amount_paise} paise`);
    status=back;
  });
  return {id,status};
}

export async function getBounceReminders() {
  const pending=await all(db,`SELECT br.id,br.cheque_id,br.account_id,br.borrower_id,br.amount_paise,br.bounce_date,br.status,
    COALESCE(o.name,p.name) borrower_name
    FROM bounce_reminders br
    LEFT JOIN parties p ON p.id=br.borrower_id
    LEFT JOIN parties o ON o.id=p.organization_id
    WHERE br.status='PENDING' ORDER BY br.created_at DESC`);
  return {pending,pending_count:pending.length};
}

/** A bounce reminder is only a follow-up nudge; Seen dismisses it (and its bell item). No money is involved. */
export async function markBounceReminderSeen(id:string,actor:string) {
  const existing=await one(db,'SELECT status FROM bounce_reminders WHERE id=?',id);
  if(!existing)fail('Bounce reminder not found.',404);
  if(existing.status==='RESOLVED')return {id,ok:true};
  if(existing.status==='CANCELLED')fail('This bounce was undone, so there is no reminder.',409);
  await transaction(db,async()=>{
    const stamp=now();
    await run(db,'UPDATE bounce_reminders SET status=?,resolved_at=?,resolved_by=? WHERE id=? AND status=?','RESOLVED',stamp,actor,id,'PENDING');
    await run(db,'UPDATE notifications SET read_at=? WHERE bounce_reminder_id=? AND read_at IS NULL',stamp,id);
    await audit(actor,'bounce_reminder',id,'seen');
  });
  return {id,ok:true};
}

export async function getNotifications() {
  const items=await all(db,`SELECT n.id,n.kind,n.bounce_reminder_id,n.read_at,n.created_at,
    br.amount_paise,br.bounce_date,
    COALESCE(o.name,p.name) borrower_name
    FROM notifications n
    JOIN bounce_reminders br ON br.id=n.bounce_reminder_id
    LEFT JOIN parties p ON p.id=br.borrower_id
    LEFT JOIN parties o ON o.id=p.organization_id
    WHERE br.status<>'CANCELLED'
    ORDER BY n.created_at DESC`);
  const unread_count=items.filter((x:any)=>!x.read_at).length;
  return {unread_count,items};
}

export async function markNotificationRead(id:string) {
  await run(db,'UPDATE notifications SET read_at=? WHERE id=? AND read_at IS NULL',now(),id);
  return {id,ok:true};
}

type TeamRow={id:string;email:string|null;username:string;role:string;allowed_pages:string[];allowed_actions:string[];revoked_at:string|null};
const cleanKeys=(value:unknown,allowed:string[],label:string)=>{
  const list=Array.isArray(value)?value:[];
  const bad=list.find(k=>typeof k!=='string'||!allowed.includes(k));
  if(bad!==undefined)fail(`Unknown ${label}.`);
  return [...new Set(list as string[])];
};
/** What `actor` may do to `target`. The Owner row is never editable; only the Owner touches Admins or roles. */
export function teamPermissions(actor:TeamRow,target:TeamRow){
  const none={manage:false,editRole:false};
  if(actor.revoked_at||target.role==='OWNER'||actor.id===target.id)return none;
  if(actor.role==='OWNER')return {manage:true,editRole:true};
  if(target.role!=='EMPLOYEE')return none;
  if(actor.role==='ADMIN')return {manage:true,editRole:false};
  if(actor.role==='EMPLOYEE'&&actor.allowed_pages.includes('employees'))return {manage:true,editRole:false};
  return none;
}
// Anyone who is not Admin/Owner may only hand out what they hold themselves, and never Employee Management.
function assertCanGrant(actor:TeamRow,pages:string[],actions:string[]){
  if(actor.role==='OWNER'||actor.role==='ADMIN')return;
  if(pages.includes('employees'))fail('Only an Admin can give Employee Management access.',403);
  if(pages.some(k=>!actor.allowed_pages.includes(k))||actions.some(k=>!actor.allowed_actions.includes(k)))fail('You can only give permissions you have yourself.',403);
}
const teamRow=async(id:string):Promise<TeamRow|undefined>=>one(db,'SELECT id,email,username,role,allowed_pages,allowed_actions,revoked_at FROM users WHERE id=?',id);
const teamActor=async(id:string)=>{const a=await teamRow(id);if(!a||a.revoked_at)fail('Not permitted.',403);return a!;};

export async function listEmployees(actorId:string){
  const actor=await teamActor(actorId);
  const rows=await all(db,"SELECT id,email,username,role,allowed_pages,allowed_actions,revoked_at FROM users ORDER BY (CASE role WHEN 'OWNER' THEN 0 WHEN 'ADMIN' THEN 1 ELSE 2 END),created_at") as TeamRow[];
  return rows.map(r=>{const can=teamPermissions(actor,r);return {id:r.id,name:r.username,email:r.email,role:r.role,allowedPages:r.allowed_pages,allowedActions:r.allowed_actions,revokedAt:r.revoked_at,isYou:r.id===actor.id,canManage:can.manage,canEditRole:can.editRole};});
}

export async function inviteEmployee(actorId:string,emailRaw:string,pagesRaw:unknown,actionsRaw:unknown):Promise<{id:string}> {
  const email=emailRaw.trim().toLowerCase();
  if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))fail('Enter a valid email address.');
  const pages=cleanKeys(pagesRaw,ALL_PAGE_KEYS,'page'),actions=cleanKeys(actionsRaw,ALL_ACTION_KEYS,'action');
  return transaction(db,async()=>{
    const actor=await teamActor(actorId);
    if(actor.role==='EMPLOYEE'&&!actor.allowed_pages.includes('employees'))fail('Not permitted.',403);
    assertCanGrant(actor,pages,actions);
    if(await one(db,'SELECT id FROM users WHERE lower(email)=?',email))fail('That email already has an account.');
    const base=email.split('@')[0].replace(/[^a-z0-9._-]/g,'')||'user';
    let username=base,n=1;
    while(await one(db,'SELECT id FROM users WHERE username=?',username))username=`${base}${++n}`;
    const id=uuid();
    await run(db,'INSERT INTO users (id,username,password_hash,created_at,email,role,allowed_pages,allowed_actions) VALUES (?,?,?,?,?,?,?,?)',id,username,randomBytes(32).toString('hex'),now(),email,'EMPLOYEE',pages,actions);
    await audit(actorId,'user',id,'invited',JSON.stringify({email,pages,actions}));
    return {id};
  });
}

export async function updateEmployee(actorId:string,targetId:string,change:{role?:unknown;allowedPages?:unknown;allowedActions?:unknown;revoke?:unknown;restore?:unknown}):Promise<void> {
  const hasPerms=change.allowedPages!==undefined||change.allowedActions!==undefined;
  await transaction(db,async()=>{
    const actor=await teamActor(actorId),target=await teamRow(targetId);
    if(!target)fail('Account not found.',404);
    const can=teamPermissions(actor,target!);
    if(!can.manage)fail('You cannot change this account.',403);
    const before={role:target!.role,pages:target!.allowed_pages,actions:target!.allowed_actions,revoked:!!target!.revoked_at};
    let role=target!.role,pages=target!.allowed_pages,actions=target!.allowed_actions;
    if(change.role!==undefined&&change.role!==role){
      if(!can.editRole)fail('Only the Owner can change roles.',403);
      if(change.role!=='ADMIN'&&change.role!=='EMPLOYEE')fail('Choose Admin or Employee.');
      role=change.role as string;
    }
    if(hasPerms){
      pages=cleanKeys(change.allowedPages??pages,ALL_PAGE_KEYS,'page');actions=cleanKeys(change.allowedActions??actions,ALL_ACTION_KEYS,'action');
      assertCanGrant(actor,pages,actions);
    }
    const owners=await one(db,"SELECT COUNT(*) AS n FROM users WHERE role='OWNER' AND revoked_at IS NULL");
    if(Number(owners.n)>0&&target!.role==='OWNER')fail('The Owner account cannot be changed.',403); // last-Owner guard: Owner rows are immutable here
    const revoking=change.revoke===true&&!target!.revoked_at,restoring=change.restore===true&&!!target!.revoked_at;
    if(revoking)await run(db,'UPDATE users SET revoked_at=? WHERE id=?',now(),targetId);
    if(restoring)await run(db,'UPDATE users SET revoked_at=NULL WHERE id=?',targetId);
    if(role!==target!.role||hasPerms)await run(db,'UPDATE users SET role=?,allowed_pages=?,allowed_actions=? WHERE id=?',role,pages,actions,targetId);
    if(revoking||role!==target!.role)await run(db,'DELETE FROM sessions WHERE user_id=?',targetId); // role/access change signs them in again with fresh state
    const email=target!.email;
    if(role!==target!.role)await audit(actorId,'user',targetId,'role_changed',JSON.stringify({email,before:before.role,after:role}));
    if(hasPerms&&(JSON.stringify(before.pages)!==JSON.stringify(pages)||JSON.stringify(before.actions)!==JSON.stringify(actions)))await audit(actorId,'user',targetId,'permissions_updated',JSON.stringify({email,before:{pages:before.pages,actions:before.actions},after:{pages,actions}}));
    if(revoking)await audit(actorId,'user',targetId,'revoked',JSON.stringify({email}));
    if(restoring)await audit(actorId,'user',targetId,'restored',JSON.stringify({email}));
  });
}

export async function personalDashboard(actor:string) {
  const ownerPartyId=await getOwnerPartyId();
  const rows=await all(db,`SELECT a.id,a.reference,a.type,a.arrangement,a.face_paise,a.manager_id,m.name manager_name,
    COALESCE(o.name,b.name) borrower_name,c.id own_contribution_id,c.face_paise own_face,c.net_paise own_net,c.profit_paise own_profit,
    COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.account_id=a.id),0) collected_paise,
    (SELECT COUNT(*) FROM receipts r WHERE r.account_id=a.id AND r.reversal_of IS NULL) receipt_count
    FROM accounts a JOIN contributions c ON c.account_id=a.id AND c.party_id=?
    LEFT JOIN parties b ON b.id=a.borrower_id LEFT JOIN parties o ON o.id=b.organization_id LEFT JOIN parties m ON m.id=a.manager_id
    WHERE a.status='ACTIVE' ORDER BY a.created_at DESC`,ownerPartyId);
  const contributors=rows.length?await all(db,`SELECT account_id,id,face_paise FROM contributions WHERE account_id IN (${rows.map(()=>'?').join(',')})`,...rows.map(row=>row.id)):[];
  const accounts=rows.map(row=>{
    const shares=contributors.filter(c=>c.account_id===row.id);
    const allocated=shares.length?allocate(BigInt(row.collected_paise),shares.map(c=>({id:c.id,weight:BigInt(c.face_paise)}))):[];
    const ownCollected=num(allocated.find(c=>c.id===row.own_contribution_id)?.amount||0n);
    return {...row,own_collected_recorded:ownCollected,own_remaining_recorded:row.type==='EXTERNAL'&&!row.receipt_count?null:Math.max(0,row.own_face-ownCollected)};
  });
  const breakdown=Object.values(accounts.reduce((groups:any,row)=>{const key=row.type;groups[key]??={type:key,count:0,ownFace:0,ownNet:0,ownProfit:0};groups[key].count++;groups[key].ownFace+=row.own_face;groups[key].ownNet+=row.own_net;groups[key].ownProfit+=row.own_profit;return groups;},{}));
  const externalBreakdown=Object.values(accounts.filter(row=>row.type==='EXTERNAL').reduce((groups:any,row)=>{const key=row.manager_id||'unknown';groups[key]??={managerId:row.manager_id,managerName:row.manager_name||'Unknown manager',count:0,poolFace:0,ownFace:0,ownNet:0,ownProfit:0};groups[key].count++;groups[key].poolFace+=row.face_paise;groups[key].ownFace+=row.own_face;groups[key].ownNet+=row.own_net;groups[key].ownProfit+=row.own_profit;return groups;},{}));
  return {accounts,breakdown,externalBreakdown,totals:{ownFace:accounts.reduce((n,r)=>n+r.own_face,0),ownNetExpected:accounts.reduce((n,r)=>n+r.own_net,0),ownProfitExpected:accounts.reduce((n,r)=>n+r.own_profit,0),ownCollectedRecorded:accounts.reduce((n,r)=>n+r.own_collected_recorded,0)}};
}
