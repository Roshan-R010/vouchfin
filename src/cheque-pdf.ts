type DepositRow={scheduled_date?:string|null;borrower_name?:string|null;borrower_person_name?:string|null;organization_name?:string|null;borrower_phone?:string|null;amount_paise:number};
type DepositReport={view?:string;date:string;endDate?:string;rows:DepositRow[];count:number;amount:number};
export const formatInr=(paise:number)=>{const value=BigInt(paise);return 'INR '+(value/100n).toLocaleString('en-IN')+'.'+String(value%100n).padStart(2,'0');};
const safe=(value:string)=>value.normalize('NFKD').replace(/[^\x20-\x7E]/g,'?').replace(/[\\()]/g,'\\$&');
const shortDate=(value:string)=>{const [year,month,day]=value.split('-');return `${Number(day)} ${['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'][Number(month)-1]} ${year.slice(-2)}`;};
export function chequeDepositPdf(report:DepositReport):Buffer{
  const everything=report.view==='schedule';
  const pages:string[][]=[],add=(page:string[],font:'F1'|'F2',size:number,x:number,y:number,value:string)=>{
    page.push('BT',`/${font} ${size} Tf`,`${x} ${y} Td`,`(${safe(value)}) Tj`,'ET');
  };
  const startPage=(pageNo:number)=>{
    const commands:string[]=['0.10 0.13 0.11 rg'];
    add(commands,'F2',19,42,790,everything?'Cheque Schedule':'Cheques to Deposit');
    add(commands,'F1',10,42,768,`Scheduled dates: ${report.date}${report.endDate&&report.endDate!==report.date?' to '+report.endDate:''}`);
    add(commands,'F1',10,42,752,`${report.count} scheduled cheque${report.count===1?'':'s'}  |  ${everything?'All cheques, marked or not':'Deposit status not recorded'}`);
    commands.push('0.92 0.93 0.91 rg','42 709 511 27 re f','0.10 0.13 0.11 rg');
    add(commands,'F2',10,50,718,'Borrower / Organisation');
    add(commands,'F2',10,424,718,'Cheque Amount');
    add(commands,'F1',9,42,36,`Page ${pageNo}`);
    pages.push(commands);
    return commands;
  };
  let page=startPage(1),y=689;
  if(!report.rows.length)add(page,'F1',11,50,y,everything?'No cheques for these dates.':'No pending cheques for these dates.');
  const groups=new Map<string,DepositRow[]>();
  for(const row of report.rows){const date=row.scheduled_date||report.date;if(!groups.has(date))groups.set(date,[]);groups.get(date)!.push(row);}
  const dateHeading=(date:string,rows:DepositRow[],continued=false)=>{
    page.push('0.93 0.96 0.99 rg',`42 ${y-10} 511 27 re f`,'0.10 0.13 0.11 rg');
    add(page,'F2',10,50,y,`${shortDate(date)}${continued?' (continued)':`  |  ${rows.length} cheque${rows.length===1?'':'s'}`}`);
    if(!continued)add(page,'F2',10,424,y,formatInr(rows.reduce((total,row)=>total+row.amount_paise,0)));
    y-=34;
  };
  for(const [date,rows] of [...groups.entries()].sort(([a],[b])=>a.localeCompare(b))){
    if(y<135){page=startPage(pages.length+1);y=689;}
    dateHeading(date,rows);
    for(const row of rows){
      if(y<100){page=startPage(pages.length+1);y=689;dateHeading(date,rows,true);}
      const displayName=row.borrower_name||row.organization_name||row.borrower_person_name||'Borrower';
      add(page,'F2',10,50,y,String(displayName).slice(0,52));
      add(page,'F1',10,424,y,formatInr(row.amount_paise));
      page.push('0.86 0.88 0.85 RG',`42 ${y-8} m 553 ${y-8} l S`,'0.10 0.13 0.11 rg');
      y-=26;
    }
  }
  if(y<85){page=startPage(pages.length+1);y=689;}
  page.push('0.93 0.94 0.91 rg',`42 ${y-20} 511 33 re f`,'0.10 0.13 0.11 rg');
  add(page,'F2',11,50,y-8,'Grand total');
  add(page,'F2',11,424,y-8,formatInr(report.amount));
  return buildPdf(pages);
}

/** Writes A4 pages of content-stream commands (fonts F1 regular, F2 bold) into a PDF file. */
function buildPdf(pages:string[][]):Buffer{
  const objects:string[]=[''],addObject=(value:string)=>{objects.push(value);return objects.length-1;};
  const catalog=addObject(''),root=addObject('');
  const regular=addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const bold=addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  const pageIds:number[]=[];
  for(const commands of pages){
    const stream=commands.join('\n'),content=addObject(`<< /Length ${Buffer.byteLength(stream,'ascii')} >>\nstream\n${stream}\nendstream`);
    pageIds.push(addObject(`<< /Type /Page /Parent ${root} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${regular} 0 R /F2 ${bold} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objects[root]=`<< /Type /Pages /Kids [${pageIds.map(id=>`${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  objects[catalog]=`<< /Type /Catalog /Pages ${root} 0 R >>`;
  let output='%PDF-1.4\n';const offsets=[0];
  for(let i=1;i<objects.length;i++){offsets[i]=Buffer.byteLength(output,'ascii');output+=`${i} 0 obj\n${objects[i]}\nendobj\n`;}
  const xref=Buffer.byteLength(output,'ascii');output+=`xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for(let i=1;i<objects.length;i++)output+=`${String(offsets[i]).padStart(10,'0')} 00000 n \n`;
  output+=`trailer\n<< /Size ${objects.length} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(output,'ascii');
}

type ExpectedPdfRow={due_date:string;amount_paise:number;sequence_no:number;installment_count:number;part_paid_paise?:number|null;borrower_name?:string|null;borrower_person_name?:string|null;organization_name?:string|null};
type ExpectedPdfReport={date:string;endDate:string;count:number;amount:number;sections:{key?:string;label:string;rows:ExpectedPdfRow[];count:number;amount:number}[];yetToCollect?:{rows:ExpectedPdfRow[];count:number;amount:number}};
/** Expected collections by date: each day lists Solo/Joint, Ganesh, True Finance and a day total; then an overall block. */
export function expectedCollectionsPdf(report:ExpectedPdfReport):Buffer{
  const pages:string[][]=[],add=(page:string[],font:'F1'|'F2',size:number,x:number,y:number,value:string)=>{
    page.push('BT',`/${font} ${size} Tf`,`${x} ${y} Td`,`(${safe(value)}) Tj`,'ET');
  };
  const sum=(rows:{amount_paise:number}[])=>rows.reduce((total,row)=>total+row.amount_paise,0);
  const startPage=(pageNo:number)=>{
    const commands:string[]=['0.10 0.13 0.11 rg'];
    add(commands,'F2',19,42,790,'Expected Collections');
    add(commands,'F1',10,42,768,`Dates: ${shortDate(report.date)}${report.endDate!==report.date?' to '+shortDate(report.endDate):''}`);
    add(commands,'F1',10,42,752,`${report.count} expected payment${report.count===1?'':'s'}  |  Total ${formatInr(report.amount)}`);
    add(commands,'F1',9,42,36,`Page ${pageNo}`);
    pages.push(commands);
    return commands;
  };
  let page=startPage(1),y=718;
  const need=(space:number,onNewPage?:()=>void)=>{if(y<space){page=startPage(pages.length+1);y=718;onNewPage?.();}};
  const dateBar=(label:string,continued=false)=>{
    page.push('0.92 0.93 0.91 rg',`42 ${y-10} 511 27 re f`,'0.10 0.13 0.11 rg');
    add(page,'F2',12,50,y,`${label}${continued?' (continued)':''}`);
    y-=30;
  };
  const sectionLine=(label:string,amount:number)=>{
    page.push('0.93 0.96 0.99 rg',`42 ${y-7} 511 21 re f`,'0.10 0.13 0.11 rg');
    add(page,'F2',10,50,y,label.slice(0,40));
    add(page,'F2',10,438,y,formatInr(amount));
    y-=24;
  };
  const totalLine=(label:string,amount:number,size=11)=>{
    page.push('0.10 0.13 0.11 RG',`42 ${y+14} m 553 ${y+14} l S`);
    add(page,'F2',size,50,y,label);
    add(page,'F2',size,438,y,formatInr(amount));
    y-=34;
  };
  const days=new Map<string,Map<string,{label:string;rows:ExpectedPdfRow[]}>>();
  report.sections.forEach((section,index)=>{for(const row of section.rows){
    if(!days.has(row.due_date))days.set(row.due_date,new Map());
    const day=days.get(row.due_date)!,key=section.key||String(index);
    if(!day.has(key))day.set(key,{label:section.label,rows:[]});
    day.get(key)!.rows.push(row);
  }});
  if(!days.size){add(page,'F1',11,50,y,'Nothing due in these dates.');y-=34;}
  for(const [date,day] of [...days.entries()].sort(([a],[b])=>a.localeCompare(b))){
    need(150);
    dateBar(shortDate(date));
    const ordered=report.sections.map((section,index)=>day.get(section.key||String(index))).filter(Boolean) as {label:string;rows:ExpectedPdfRow[]}[];
    for(const section of ordered){
      need(110,()=>dateBar(shortDate(date),true));
      sectionLine(section.label,sum(section.rows));
      for(const row of section.rows){
        need(90,()=>{dateBar(shortDate(date),true);sectionLine(section.label+' (continued)',sum(section.rows));});
        const name=String(row.borrower_name||row.organization_name||row.borrower_person_name||'Borrower').slice(0,40);
        add(page,'F2',10,58,y,name);
        // installment as "3|5", regular weight, just after the name (Helvetica-Bold ~0.6em per char)
        add(page,'F1',9,58+Math.min(name.length*6,300)+8,y,`${row.sequence_no}|${row.installment_count}`);
        add(page,'F1',10,438,y,formatInr(row.amount_paise));
        page.push('0.86 0.88 0.85 RG',`50 ${y-8} m 553 ${y-8} l S`,'0.10 0.13 0.11 rg');
        y-=22;
      }
      y-=4;
    }
    totalLine('Total',sum([...day.values()].flatMap(section=>section.rows)));
    y-=6;
  }
  need(60+report.sections.length*22);
  dateBar('Overall');
  for(const section of report.sections){
    add(page,'F1',10,50,y,`${section.label}  (${section.count} payment${section.count===1?'':'s'})`);
    add(page,'F1',10,438,y,formatInr(section.amount));
    y-=22;
  }
  totalLine('Grand total',report.amount,12);
  // part-paid on earlier dates and still short: shown for follow-up, never added to the totals above
  const leftover=report.yetToCollect?.rows||[];
  if(leftover.length){
    const title='Yet to collect - not included in the total';
    need(130);
    y-=6;
    dateBar(title);
    for(const row of leftover){
      need(90,()=>dateBar(title,true));
      const name=String(row.borrower_name||row.organization_name||row.borrower_person_name||'Borrower').slice(0,40);
      add(page,'F2',10,58,y,name);
      add(page,'F1',9,58+Math.min(name.length*6,300)+8,y,`${row.sequence_no}|${row.installment_count}`);
      add(page,'F1',10,438,y,formatInr(row.amount_paise));
      add(page,'F1',8,58,y-12,`due ${shortDate(row.due_date)} | ${formatInr(Number(row.part_paid_paise||0))} paid`);
      page.push('0.86 0.88 0.85 RG',`50 ${y-20} m 553 ${y-20} l S`,'0.10 0.13 0.11 rg');
      y-=32;
    }
    totalLine('Total yet to collect',report.yetToCollect!.amount);
  }
  return buildPdf(pages);
}
