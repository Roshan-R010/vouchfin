import test from 'node:test';
import assert from 'node:assert/strict';
import { groupPending } from '../src/domain/through-pending.ts';

const row=(party_name:string,due_date:string,amount_paise:number)=>({party_name,account_id:'a',reference:'LN',due_date,amount_paise,paid_paise:0,sequence_no:1,installment_count:5});
test('pending installments are grouped by party in the order given, with counts and totals',()=>{
  const parties=groupPending([row('AB Traders','2026-11-01',500000),row('AB Traders','2026-11-08',250000),row('',`2026-11-02`,100000),row('Zed','2026-10-01',700000)]);
  assert.deepEqual(parties.map(p=>[p.name,p.count,p.amount]),[['AB Traders',2,750000],['Borrower',1,100000],['Zed',1,700000]]);
  assert.equal('party_name' in parties[0].rows[0],false);
});
