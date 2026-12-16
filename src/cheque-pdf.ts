import { countedCheques, lateLabel } from './domain/late-cheques.ts';
type DepositRow={status?:string|null;late_new_date?:string|null;scheduled_date?:string|null;borrower_name?:string|null;borrower_person_name?:string|null;organization_name?:string|null;borrower_phone?:string|null;amount_paise:number;sequence_no?:number|null;installment_count?:number|null};
type DepositReport={view?:string;date:string;endDate?:string;rows:DepositRow[];count:number;amount:number};
export const formatInr=(paise:number)=>'INR '+formatAmount(paise);
/** Indian-grouped rupees with paise, no currency prefix: 1,87,500.00 */
export const formatAmount=(paise:number)=>{const value=BigInt(paise);return (value/100n).toLocaleString('en-IN')+'.'+String(value%100n).padStart(2,'0');};
/** Text for a PDF string literal: ASCII only, with \ ( ) escaped so a name can never end the string and add drawing commands. */
export const safe=(value:string)=>value.normalize('NFKD').replace(/[^\x20-\x7E]/g,'?').replace(/[\\()]/g,'\\$&');
const MONTHS=['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
export const shortDate=(value:string)=>{const [year,month,day]=value.split('-');return `${Number(day)} ${MONTHS[Number(month)-1]} ${year.slice(-2)}`;};
const titleDate=(value:string)=>{const [,month,day]=value.split('-');return `${MONTHS[Number(month)-1]}${Number(day)}`;};
// Helvetica / Helvetica-Bold advance widths (1/1000 em) for the characters we right-align or measure; others fall back to 0.6em
const HELVETICA:Record<string,number>={' ':278,',':278,'.':278,'|':260,'-':333,'&':667,'0':556,'1':556,'2':556,'3':556,'4':556,'5':556,'6':556,'7':556,'8':556,'9':556};
export const textWidth=(value:string,size:number)=>[...value].reduce((total,char)=>total+(HELVETICA[char]??(char===char.toLowerCase()?556:667)),0)*size/1000;

/** Cheque Schedule: title and column headings on page 1 only, one bar per date, S.No / party (n|N) / amount rows, total at the end.
 *  A Late cheque stays on its old date, muted with "Late -> 5 DEC" / "Late - no date yet", with no S.No and outside every count and total. */
export function chequeDepositPdf(report:DepositReport):Buffer{
  const skipMarked=report.view!=='schedule';
  const INK='0.10 0.13 0.11',MUTED='0.45 0.48 0.46',LATE_INK='0.72 0.40 0.05',GRID='0.82 0.84 0.81',SNO_FILL='0.95 0.96 0.94',HEAD_FILL='0.92 0.93 0.91',DATE_FILL='0.93 0.96 0.99';
  const LEFT=42,RIGHT=553,SNO_W=40,NAME_X=LEFT+SNO_W+10,AMOUNT_RIGHT=RIGHT-10,ROW_H=20,TOP=800,BOTTOM=60;
  const pages:string[][]=[];let page:string[]=[],y=TOP;
  const text=(font:'F1'|'F2',size:number,x:number,at:number,value:string,color=INK)=>{page.push(`${color} rg`,'BT',`/${font} ${size} Tf`,`${x.toFixed(2)} ${at} Td`,`(${safe(value)}) Tj`,'ET');};
  const right=(font:'F1'|'F2',size:number,edge:number,at:number,value:string,color=INK)=>text(font,size,edge-textWidth(value,size),at,value,color);
  const band=(top:number,height:number,fill:string)=>page.push(`${fill} rg`,`${LEFT} ${top-height} ${RIGHT-LEFT} ${height} re f`);
  const rule=(at:number,color=GRID,width=0.6)=>page.push(`${color} RG`,`${width} w`,`${LEFT} ${at} m ${RIGHT} ${at} l S`);
  const sides=(top:number,height:number,withSno=true)=>page.push(`${GRID} RG`,'0.6 w',`${LEFT} ${top} m ${LEFT} ${top-height} l S`,...(withSno?[`${LEFT+SNO_W} ${top} m ${LEFT+SNO_W} ${top-height} l S`]:[]),`${RIGHT} ${top} m ${RIGHT} ${top-height} l S`);
  const newPage=()=>{page=[];pages.push(page);y=TOP;};
  const need=(height:number)=>{if(y-height<BOTTOM){newPage();rule(y);}};
  newPage();
  const endDate=report.endDate||report.date;
  text('F2',20,LEFT,y-12,`CHEQUE SCHEDULE ${titleDate(report.date)}${endDate!==report.date?'-'+titleDate(endDate):''}`);
  text('F1',11,LEFT,y-34,`Total no of cheques: ${report.count}`);
  y-=48;
  if(skipMarked){text('F1',8.5,LEFT,y-4,'Cheques marked are skipped',MUTED);y-=14;}
  y-=10;
  band(y,22,HEAD_FILL);sides(y,22);rule(y);
  text('F2',9.5,LEFT+8,y-15,'S.No');
  text('F2',9.5,NAME_X,y-15,'Party Name');
  right('F2',9.5,AMOUNT_RIGHT,y-15,'Amount');
  y-=22;rule(y);
  if(!report.rows.length){text('F1',10,NAME_X,y-15,'No cheques for these dates.',MUTED);y-=22;rule(y);}
  const groups=new Map<string,DepositRow[]>();
  for(const row of report.rows){const day=row.scheduled_date||report.date;if(!groups.has(day))groups.set(day,[]);groups.get(day)!.push(row);}
  let sno=0;
  for(const [day,rows] of [...groups.entries()].sort(([a],[b])=>a.localeCompare(b))){
    need(24+ROW_H*2);
    band(y,24,DATE_FILL);sides(y,24,false);
    const counted=countedCheques(rows.map(row=>({status:row.status||'',amount_paise:row.amount_paise})));
    text('F2',10,LEFT+8,y-16,`${shortDate(day)}  |  ${counted.count} cheque${counted.count===1?'':'s'}`);
    right('F2',10,AMOUNT_RIGHT,y-16,formatAmount(counted.amount));
    y-=24;rule(y);
    for(const row of rows){
      need(ROW_H);
      const late=row.status==='LATE';
      page.push(`${SNO_FILL} rg`,`${LEFT} ${y-ROW_H} ${SNO_W} ${ROW_H} re f`);
      sides(y,ROW_H);
      if(!late){sno++;right('F1',9.5,LEFT+SNO_W-8,y-14,String(sno),MUTED);}
      const name=String(row.borrower_name||row.organization_name||row.borrower_person_name||'Borrower').slice(0,46);
      text(late?'F1':'F2',10,NAME_X,y-14,name,late?MUTED:INK);
      let after=NAME_X+textWidth(name,10)+7;
      if(row.sequence_no&&row.installment_count){const no=`${row.sequence_no}|${row.installment_count}`;text('F1',9,after,y-14,no,MUTED);after+=textWidth(no,9)+8;}
      if(late)text('F2',9,after,y-14,lateLabel(row.late_new_date,true),LATE_INK);
      right('F1',10,AMOUNT_RIGHT,y-14,formatAmount(row.amount_paise),late?MUTED:INK);
      y-=ROW_H;rule(y);
    }
  }
  need(30);
  band(y,28,HEAD_FILL);rule(y,INK,1);
  text('F2',11,NAME_X,y-18,'TOTAL');
  right('F2',11,AMOUNT_RIGHT,y-18,formatAmount(report.amount));
  rule(y-28);
  pages.forEach((commands,index)=>{page=commands;text('F1',8.5,LEFT,30,`Page ${index+1} of ${pages.length}`,MUTED);});
  return buildPdf(pages);
}

/** Writes A4 pages of content-stream commands (fonts F1 regular, F2 bold) into a PDF file. */
export function buildPdf(pages:string[][]):Buffer{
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
/** Expected collections by date: each day lists Solo/Joint, then each Through partner, and a day total; then an overall block. */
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
