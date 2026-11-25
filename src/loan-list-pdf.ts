type Row={reference:string;name:string};
const safe=(value:string)=>value.normalize('NFKD').replace(/[^\x20-\x7E]/g,'?').replace(/[\()]/g,'\$&');
/** One heading, then a numbered table of loan number + borrower name. */
export function loanListPdf(title:string,subtitle:string,rows:Row[]):Buffer{
  const perPage=29,chunks:Row[][]=[];
  for(let i=0;i<rows.length;i+=perPage)chunks.push(rows.slice(i,i+perPage));
  if(!chunks.length)chunks.push([]);
  const pages=chunks.map((chunk,p)=>{
    const c:string[]=[],add=(f:string,size:number,x:number,y:number,v:string)=>c.push('BT',`/${f} ${size} Tf`,`${x} ${y} Td`,`(${safe(v)}) Tj`,'ET');
    add('F2',17,42,790,title);add('F1',10,42,770,subtitle);
    c.push('0.92 0.93 0.91 rg','42 724 511 24 re f','0 g');
    add('F2',10,50,732,'No.');add('F2',10,90,732,'Loan number');add('F2',10,230,732,'Name');
    let y=706;
    if(!chunk.length)add('F1',11,50,y,'No loans match these choices.');
    chunk.forEach((r,i)=>{add('F1',10,50,y,String(p*perPage+i+1));add('F2',10,90,y,r.reference.slice(0,24));add('F1',10,230,y,r.name.slice(0,48));c.push('0.86 0.88 0.85 RG',`42 ${y-8} m 553 ${y-8} l S`);y-=22;});
    add('F1',9,42,36,`Page ${p+1} of ${chunks.length}`);
    return c;
  });
  const objects:string[]=[''],addObject=(v:string)=>{objects.push(v);return objects.length-1;};
  const catalog=addObject(''),root=addObject('');
  const regular=addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),bold=addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  const ids=pages.map(c=>{const s=c.join('\n'),content=addObject(`<< /Length ${Buffer.byteLength(s,'ascii')} >>\nstream\n${s}\nendstream`);return addObject(`<< /Type /Page /Parent ${root} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${regular} 0 R /F2 ${bold} 0 R >> >> /Contents ${content} 0 R >>`);});
  objects[root]=`<< /Type /Pages /Kids [${ids.map(i=>`${i} 0 R`).join(' ')}] /Count ${ids.length} >>`;
  objects[catalog]=`<< /Type /Catalog /Pages ${root} 0 R >>`;
  let out='%PDF-1.4\n';const offsets=[0];
  for(let i=1;i<objects.length;i++){offsets[i]=Buffer.byteLength(out,'ascii');out+=`${i} 0 obj\n${objects[i]}\nendobj\n`;}
  const xref=Buffer.byteLength(out,'ascii');out+=`xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for(let i=1;i<objects.length;i++)out+=`${String(offsets[i]).padStart(10,'0')} 00000 n \n`;
  out+=`trailer\n<< /Size ${objects.length} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out,'ascii');
}
