import { all, db } from './prisma-db.ts';
import { reportingPeriod } from './business-analytics.ts';
import { allocate } from './domain/money.ts';
import { getOwnerPartyId } from './owner-party.ts';

const safe=(value:bigint)=>{if(value>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('Amount exceeds safe range.');return Number(value);};
const shiftMonth=(v:string,delta:number)=>{const d=new Date(v.slice(0,7)+'-01T00:00:00Z');d.setUTCMonth(d.getUTCMonth()+delta);return d.toISOString().slice(0,7)+'-01';};

export async function personalAnalytics(actor:string,mode:string,start?:string,end?:string){
  const ownerPartyId=await getOwnerPartyId();
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const period=reportingPeriod(mode,today,start,end);

  // Build month keys from chartStart to chartEnd
  const months:string[]=[];
  for(let c=period.chartStart;c.slice(0,7)<=period.chartEnd.slice(0,7);c=shiftMonth(c,1)){months.push(c.slice(0,7));if(months.length>=240)break;}

  // Monthly investment rows for you (the owner)
  const investRows=await all(db,`SELECT a.agreement_date,a.type,c.net_paise FROM accounts a JOIN contributions c ON c.account_id=a.id AND c.party_id=? WHERE a.agreement_date>=? AND a.agreement_date<=? ORDER BY a.agreement_date`,ownerPartyId,period.chartStart,period.chartEnd) as Array<{agreement_date:string;type:string;net_paise:number}>;

  type Bucket={month:string;solo_net:number;joint_net:number;external_net:number;solo_count:number;joint_count:number;external_count:number};
  const monthMap=new Map<string,Bucket>(months.map(m=>[m,{month:m,solo_net:0,joint_net:0,external_net:0,solo_count:0,joint_count:0,external_count:0}]));
  for(const r of investRows){const m=r.agreement_date.slice(0,7),b=monthMap.get(m);if(!b)continue;if(r.type==='SOLO_SELF_MANAGED'){b.solo_net+=r.net_paise;b.solo_count++;}else if(r.type==='JOINT_SELF_MANAGED'){b.joint_net+=r.net_paise;b.joint_count++;}else{b.external_net+=r.net_paise;b.external_count++;}}
  const monthly=months.map(m=>monthMap.get(m)!);

  // Period totals (filtered to period.start..period.end)
  const pRows=investRows.filter(r=>r.agreement_date>=period.start&&r.agreement_date<=period.end);
  const soloNet=safe(pRows.filter(r=>r.type==='SOLO_SELF_MANAGED').reduce((s,r)=>s+BigInt(r.net_paise),0n));
  const jointNet=safe(pRows.filter(r=>r.type==='JOINT_SELF_MANAGED').reduce((s,r)=>s+BigInt(r.net_paise),0n));
  const externalNet=safe(pRows.filter(r=>r.type==='EXTERNAL').reduce((s,r)=>s+BigInt(r.net_paise),0n));
  const periodInvested={
    solo:soloNet,joint:jointNet,external:externalNet,
    total:soloNet+jointNet+externalNet,
    soloCount:pRows.filter(r=>r.type==='SOLO_SELF_MANAGED').length,
    jointCount:pRows.filter(r=>r.type==='JOINT_SELF_MANAGED').length,
    externalCount:pRows.filter(r=>r.type==='EXTERNAL').length,
  };

  // Expected returns forecast (active Solo + Joint, from installment schedules)
  const activeLoans=await all(db,`SELECT a.id,c_own.id AS own_id FROM accounts a JOIN contributions c_own ON c_own.account_id=a.id AND c_own.party_id=? WHERE a.type IN ('SOLO_SELF_MANAGED','JOINT_SELF_MANAGED') AND a.status='ACTIVE'`,ownerPartyId) as Array<{id:string;own_id:string}>;

  const forecast:Array<{month:string;scheduled:number;confirmed:number}>=[];
  if(activeLoans.length){
    const loanIds=activeLoans.map(l=>l.id),ph=loanIds.map(()=>'?').join(',');
    const ownIdByLoan=new Map(activeLoans.map(l=>[l.id,l.own_id]));
    const[installments,contributions,receipts]=await Promise.all([
      all(db,`SELECT id,account_id,due_date,amount_paise FROM installments WHERE account_id IN (${ph}) ORDER BY due_date,id`,...loanIds) as Promise<Array<{id:string;account_id:string;due_date:string;amount_paise:number}>>,
      all(db,`SELECT account_id,id,face_paise FROM contributions WHERE account_id IN (${ph})`,...loanIds) as Promise<Array<{account_id:string;id:string;face_paise:number}>>,
      all(db,`SELECT r.installment_id,r.received_date,r.amount_paise FROM receipts r WHERE r.account_id IN (${ph}) AND r.installment_id IS NOT NULL AND r.reversal_of IS NULL AND NOT EXISTS (SELECT 1 FROM receipts rev WHERE rev.reversal_of=r.id) ORDER BY r.received_date,r.id`,...loanIds) as Promise<Array<{installment_id:string;received_date:string;amount_paise:number}>>,
    ]);

    const fMap=new Map<string,{scheduled:bigint;confirmed:bigint}>();
    const getFM=(m:string)=>{if(!fMap.has(m))fMap.set(m,{scheduled:0n,confirmed:0n});return fMap.get(m)!;};

    for(const inst of installments){
      const lc=contributions.filter(c=>c.account_id===inst.account_id);if(!lc.length)continue;
      const ownId=ownIdByLoan.get(inst.account_id);if(!ownId)continue;
      const instAlloc=allocate(BigInt(inst.amount_paise),lc.map(c=>({id:c.id,weight:BigInt(c.face_paise)})));
      const ownE=instAlloc.find(a=>a.id===ownId)?.amount??0n;
      let ownC=0n;
      for(const r of receipts.filter(r=>r.installment_id===inst.id)){
        const ra=allocate(BigInt(r.amount_paise),lc.map(c=>({id:c.id,weight:BigInt(c.face_paise)})));
        const s=ra.find(a=>a.id===ownId)?.amount??0n;
        ownC+=s;getFM(r.received_date.slice(0,7)).confirmed+=s;
      }
      getFM(inst.due_date.slice(0,7)).scheduled+=ownE>ownC?ownE-ownC:0n;
    }
    for(const[month,row]of[...fMap.entries()].sort((a,b)=>a[0].localeCompare(b[0])))forecast.push({month,scheduled:safe(row.scheduled),confirmed:safe(row.confirmed)});
  }

  // External investments without a repayment schedule
  const extRow=(await all(db,`SELECT COUNT(*) AS count FROM accounts a JOIN contributions c ON c.account_id=a.id AND c.party_id=? WHERE a.type='EXTERNAL' AND a.status='ACTIVE'`,ownerPartyId) as Array<{count:number}>)[0];
  const externalUnscheduled=Number(extRow?.count??0);

  return{monthly,periodInvested,forecast,externalUnscheduled,period};
}
