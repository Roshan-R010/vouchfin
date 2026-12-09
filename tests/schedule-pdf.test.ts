import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { repaymentSchedulePdf, installmentSummary, rupeeDigits, weekday } from '../src/schedule-pdf.ts';

test('summary groups real amounts, largest first',()=>{
  assert.deepEqual(installmentSummary([5000000,10000000,10000000]),[{paise:10000000,count:2},{paise:5000000,count:1}]);
  assert.deepEqual(installmentSummary(Array(10).fill(1000000)),[{paise:1000000,count:10}]);
});
test('Indian grouping and weekday',()=>{
  assert.equal(rupeeDigits(10000000),'1,00,000');
  assert.equal(rupeeDigits(123456),'1,234.56');
  assert.equal(weekday('2026-11-16'),'Monday');
});
test('pdf is produced, paginates, and refuses a schedule that does not match the loan amount',async()=>{
  const rows=Array.from({length:40},(_,i)=>({dueDate:`2026-12-${String(i%28+1).padStart(2,'0')}`,amountPaise:1000000}));
  const pdf=await repaymentSchedulePdf({borrowerName:'Test Traders',agreementDate:'2026-11-09',facePaise:40000000,installments:rows});
  assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
  assert.equal((await PDFDocument.load(pdf)).getPageCount(),3);
  await assert.rejects(repaymentSchedulePdf({borrowerName:'x',agreementDate:'2026-11-09',facePaise:1,installments:rows}),/does not add up/);
});

test('pending installments pdf: one table per party, paginates, empty report still renders',async()=>{
  const { pendingInstallmentsPdf } = await import('../src/schedule-pdf.ts');
  const rows=(n:number)=>Array.from({length:n},(_,i)=>({dueDate:`2026-11-${String(i%28+1).padStart(2,'0')}`,amountPaise:500000,paidPaise:i===0?100000:0,sequenceNo:i+1,installmentCount:30}));
  const pdf=await pendingInstallmentsPdf({managerName:'True Finance',asOf:'2026-12-09',parties:[{name:'AB Traders',rows:rows(3)},{name:'Very Long Party Name Enterprises Private Limited',rows:rows(25)}]});
  assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
  assert.ok((await PDFDocument.load(pdf)).getPageCount()>=2);
  const none=await pendingInstallmentsPdf({managerName:'True Finance',asOf:'2026-12-09',parties:[]});
  assert.equal((await PDFDocument.load(none)).getPageCount(),1);
});
