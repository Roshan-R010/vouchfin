import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { one, all, run, transaction } from './src/prisma-db.ts';
import { db, uuid, now, today, fail, date, str, optional, money, num, audit, idempotent, scheduleInput, createAccount, updateAccount, deleteAccount, deleteParty, accountView, recordReceipt, completeIfSettled, reverseReceipt, savePartPayments, businessDashboard, personalDashboard, chequeList, confirmChequeResult, confirmChequeResults, closeLoan, resetChequeResult, addRedeposit, removeRedeposit, setInstallmentDate, setInstallmentDecision, undoInstallmentPassed, setInstallmentReceivedDate, getBounceReminders, markBounceReminderSeen, getNotifications, markNotificationRead, collectionsForecast, collectionsDetail, listDocuments, createDocumentRecord, getDocumentOrFail, deleteDocumentRecord, listContacts, saveContacts, borrowerProfile, completeGoogleLogin, listEmployees, inviteEmployee, updateEmployee } from './src/service.prisma.ts';
import { verifyGoogleIdToken } from './src/auth/google.ts';
import { requiredPermission, isAuthorized } from './src/auth/permissions.ts';
import { getOwnerPartyId } from './src/owner-party.ts';
import { makePdf } from './src/pdf.ts';
import { outstandingReport } from './src/outstanding.ts';
import { outstandingPdf, parseOutstandingView } from './src/outstanding-pdf.ts';
import { isAdminOrOwner } from './src/auth/roles.ts';
import { PERMISSION_GROUPS } from './src/auth/permissions.ts';
import { chequeDepositPdf, expectedCollectionsPdf } from './src/cheque-pdf.ts';
import { expectedCollections } from './src/expected-collections.ts';
import { loanListPdf } from './src/loan-list-pdf.ts';
import { repaymentSchedulePdf, pendingInstallmentsPdf } from './src/schedule-pdf.ts';
import { throughPendingInstallments } from './src/through-pending.ts';
import { externalManagerRules } from './src/external-managers.ts';
import { activityFeed } from './src/activity.ts';
import { loanListRows, partyLoans } from './src/loan-list.ts';
import { cashSummary, openCash, addCashFund, postDistributionCash, cashStatement } from './src/cash.prisma.ts';
import { businessAnalytics } from './src/business-analytics.ts';
import { getBusinessSettings, saveBusinessSettings } from './src/business-settings.ts';
import { personalAnalytics } from './src/personal-analytics.ts';
import { processDocument } from './src/domain/document-processing.ts';
import { uploadDocument, deleteDocument, signDocumentUrl } from './src/document-storage.ts';
import Busboy from 'busboy';
import { fileTypeFromBuffer } from 'file-type';

const asset=(name:string)=>new URL(`./public/${name}`,import.meta.url);
const devMode=process.env.npm_lifecycle_event==='dev';
const attempts=new Map<string,{count:number;until:number}>();
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const passHash=(value:string)=>{const salt=randomBytes(16).toString('hex');return `${salt}:${scryptSync(value,salt,64).toString('hex')}`;};
const passCheck=(value:string,stored:string)=>{const [salt,key]=stored.split(':');if(!salt||!key)return false;const a=scryptSync(value,salt,64),b=Buffer.from(key,'hex');return a.length===b.length&&timingSafeEqual(a,b);};
function respond(res:ServerResponse,status:number,value:any){res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(value));}
function cookie(req:IncomingMessage,name:string){const pair=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='));return pair?pair.slice(name.length+1):'';}

let isConfigured: boolean | null = null;
const sessionCache = new Map<string, { user_id: string; csrf_token: string; username: string; expires_at: string; cached_at: number }>();
const SESSION_CACHE_TTL = 120_000; // 2 minutes

async function auth(req:IncomingMessage){
  const token=cookie(req,'session');
  if(!token)fail('Sign in required.',401);
  const tokenHash=digest(token);
  const nowMs=Date.now();
  const cached=sessionCache.get(tokenHash);
  let session:{user_id:string;csrf_token:string;username:string};
  if(cached&&(nowMs-cached.cached_at<SESSION_CACHE_TTL)&&new Date(cached.expires_at).getTime()>nowMs){
    session={user_id:cached.user_id,csrf_token:cached.csrf_token,username:cached.username};
  }else{
    const row=await one(db,'SELECT s.user_id,s.csrf_token,u.username,s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?',tokenHash,now());
    if(!row){sessionCache.delete(tokenHash);fail('Session expired. Sign in again.',401);}
    sessionCache.set(tokenHash,{user_id:row.user_id,csrf_token:row.csrf_token,username:row.username,expires_at:row.expires_at,cached_at:nowMs});
    session={user_id:row.user_id,csrf_token:row.csrf_token,username:row.username};
  }
  const perm=await one(db,'SELECT role,allowed_pages,allowed_actions,revoked_at FROM users WHERE id=?',session.user_id);
  if(!perm||perm.revoked_at){sessionCache.delete(tokenHash);fail('Access revoked.',403);}
  return {user_id:session.user_id,csrf_token:session.csrf_token,username:session.username,role:perm.role,allowed_pages:perm.allowed_pages,allowed_actions:perm.allowed_actions};
}

const queryCache=new Map<string,{data:any;time:number}>();
const QUERY_CACHE_TTL=30_000; // 30 seconds

async function cachedQuery<T>(key:string,fn:()=>Promise<T>):Promise<T>{
  const cached=queryCache.get(key);
  if(cached&&(Date.now()-cached.time<QUERY_CACHE_TTL))return cached.data;
  const data=await fn();
  queryCache.set(key,{data,time:Date.now()});
  return data;
}

function invalidateCache(){queryCache.clear();}
// /api/me carries the business setup so the app can route without a second call
async function businessForMe(){const s=await cachedQuery('business-settings',getBusinessSettings);return {businessConfigured:s.configured,businessName:s.businessName,loanTypes:s.loanTypes};}

const staticFiles:Record<string,string>={'/styles.css':'text/css','/responsive.css':'text/css','/design.css':'text/css','/yesterday.css':'text/css','/today.css':'text/css','/new-loan.css':'text/css','/dashboard.css':'text/css','/personal.css':'text/css','/team.css':'text/css','/home.css':'text/css','/settings.css':'text/css','/app.js':'text/javascript'};
const assetCache=new Map<string,{content:Buffer|string;etag:string;mtimeMs:number}>();

async function loadStaticAsset(name:string,isText=false){
  const filePath=asset(name);
  const s=await stat(filePath);
  const cached=assetCache.get(name);
  if(cached&&(!devMode||cached.mtimeMs===s.mtimeMs))return cached;
  const raw=await readFile(filePath);
  const content=isText?raw.toString('utf8'):raw;
  const etag=`"${createHash('md5').update(raw).digest('hex')}"`;
  const entry={content,etag,mtimeMs:s.mtimeMs};
  assetCache.set(name,entry);
  return entry;
}

async function readBody(req:IncomingMessage){let text='';for await(const chunk of req){text+=chunk;if(text.length>128000)fail('Request too large.',413);}try{return JSON.parse(text||'{}');}catch{fail('Invalid JSON.');}}

const ALLOWED_DOCUMENT_MIMES=['application/pdf','image/jpeg','image/png','image/webp'];
async function parseDocumentUpload(req:IncomingMessage):Promise<{buffer:Buffer;mime:string;category:string;filename:string}>{
  const maxBytes=Number(process.env.FINFAM_MAX_DOCUMENT_MB||10)*1024*1024;
  const bb=Busboy({headers:req.headers as any,limits:{fileSize:maxBytes,files:1}});
  let category='OTHER',filename='',sizeExceeded=false;
  const chunks:Buffer[]=[];
  await new Promise<void>((resolve,reject)=>{
    bb.on('field',(name,value)=>{if(name==='category'&&value)category=value;});
    bb.on('file',(_name,stream,info)=>{
      filename=info.filename||'';
      stream.on('data',(chunk:Buffer)=>chunks.push(chunk));
      stream.on('limit',()=>{sizeExceeded=true;});
    });
    bb.on('close',()=>resolve());
    bb.on('error',reject);
    req.pipe(bb);
  });
  if(sizeExceeded)fail('File exceeds the maximum upload size.',413);
  const buffer=Buffer.concat(chunks);
  if(buffer.length===0)fail('Choose a file to upload.');
  const detected=await fileTypeFromBuffer(buffer);
  const mime=detected?.mime;
  if(!mime||!ALLOWED_DOCUMENT_MIMES.includes(mime))fail('Unsupported file type. Upload a PDF, JPG, PNG, or WebP.',400);
  return {buffer,mime:mime!,category,filename};
}
function checkOrigin(req:IncomingMessage){const origin=req.headers.origin;if(origin&&origin!==`http://${req.headers.host}`&&origin!==`https://${req.headers.host}`)fail('Origin rejected.',403);}
function clientIp(req:IncomingMessage):string{const fwd=req.headers['x-forwarded-for'];if(typeof fwd==='string'&&fwd.length)return fwd.split(',')[0].trim();return req.socket.remoteAddress||'';}
function pdf(res:ServerResponse,lines:string[],filename:string){res.writeHead(200,{'content-type':'application/pdf','content-disposition':`attachment; filename="${filename}"`,'cache-control':'no-store'});res.end(makePdf(lines));}

async function handle(req:IncomingMessage,res:ServerResponse){
  const url=new URL(req.url||'/',`http://${req.headers.host||'localhost'}`),path=url.pathname;
  if(req.method==='GET'&&path==='/'){ // public Vouch home page: static, no API calls
    const item=await loadStaticAsset('home.html',true);
    let html=item.content as string;
    if(devMode)html=html.replace('</body>','<script src="/dev.js"></script></body>');
    res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-cache'});
    res.end(html);
    return;
  }
  if(req.method==='GET'&&(path==='/app'||path==='/app/')){ // the app itself; its asset paths are absolute
    const item=await loadStaticAsset('index.html',true);
    let html=item.content as string;
    html=html.replace('__GOOGLE_CLIENT_ID__',(process.env.GOOGLE_CLIENT_ID||'').replace(/"/g,'&quot;'));
    if(devMode)html=html.replace('</body>','<script src="/dev.js"></script></body>');
    res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-cache'});
    res.end(html);
    return;
  }
  if(devMode&&req.method==='GET'&&path==='/dev.js'){res.writeHead(200,{'content-type':'text/javascript; charset=utf-8','cache-control':'no-store'});res.end(`let revision;setInterval(async()=>{try{const r=await fetch('/__dev/revision',{cache:'no-store'});const v=await r.text();if(revision&&revision!==v)location.reload();revision=v;}catch{}},1000);`);return;}
  if(devMode&&req.method==='GET'&&path==='/__dev/revision'){const files=['home.html','home.css','index.html','styles.css','responsive.css','design.css','yesterday.css','today.css','new-loan.css','personal.css','team.css','settings.css','app.js'];const stamps=await Promise.all(files.map(f=>stat(asset(f)).then(x=>x.mtimeMs)));res.writeHead(200,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store'});res.end(String(Math.max(...stamps)));return;}
  if(req.method==='GET'&&staticFiles[path]){
    const item=await loadStaticAsset(path.slice(1));
    if(req.headers['if-none-match']===item.etag){res.writeHead(304,{'etag':item.etag,'cache-control':'no-cache'});res.end();return;} // repeat the rule, or a copy saved under the old max-age keeps it
    res.writeHead(200,{'content-type':staticFiles[path]+'; charset=utf-8','etag':item.etag,'cache-control':'no-cache'}); // revalidate by ETag every load, so a deploy shows at once
    res.end(item.content);
    return;
  }
  if(!path.startsWith('/api/'))fail('Not found.',404);
  if(req.method!=='GET')checkOrigin(req);
  if(req.method==='GET'&&path==='/api/me'){
    if(!isConfigured)isConfigured=!!await one(db,'SELECT id FROM users LIMIT 1'); // remember only "configured": a user added later must not leave the setup screen stuck
    if(!isConfigured)return respond(res,200,{setup:true});
    try{const user=await auth(req);return respond(res,200,{username:user.username,ownerId:user.user_id,csrf:user.csrf_token,role:user.role,allowedPages:user.allowed_pages,allowedActions:user.allowed_actions,ownerPartyId:await getOwnerPartyId(),...await businessForMe()});}
    catch(e:any){if(e?.status===401||e?.status===403)return respond(res,200,{login:true});throw e;} // only "not signed in" collapses to the login screen; a real misconfiguration (e.g. no owner party flagged) must surface as its own error, not a silent, undiagnosable login loop
  }
  if(req.method==='POST'&&path==='/api/setup'){
    if(isConfigured||await one(db,'SELECT id FROM users LIMIT 1')){isConfigured=true;fail('Already configured.',403);}
    const isLocal=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress||'');
    const setupToken=process.env.FINFAM_SETUP_TOKEN;
    if(!isLocal&&(!setupToken||req.headers['x-setup-token']!==setupToken))fail('Initial setup is local-only.',403);
    const data=await readBody(req),username=str(data.username,'a username',80),password=str(data.password,'a password',200);
    if(password.length<12)fail('Use at least 12 characters for the password.');
    const id=uuid();await transaction(db,async()=>{await run(db,'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)',id,'Ayyappan','PERSON','OWNER,INVESTOR','','',now(),true);await run(db,'INSERT INTO users (id,username,password_hash,created_at,role) VALUES (?,?,?,?,?)',id,username,passHash(password),now(),'OWNER');await audit(id,'user',id,'created');});
    isConfigured=true;invalidateCache();
    return respond(res,201,{ok:true});
  }
  if(req.method==='POST'&&path==='/api/login'){
    const data=await readBody(req),username=str(data.username,'a username',80),password=str(data.password,'a password',200);
    const key=clientIp(req)||'local',prior=attempts.get(key);
    if(prior&&prior.count>=5&&prior.until>Date.now())fail('Too many attempts. Try again later.',429);
    const user=await one(db,'SELECT * FROM users WHERE username=?',username);
    if(!user||!passCheck(password,user.password_hash)){attempts.set(key,{count:(prior?.count||0)+1,until:Date.now()+15*60000});fail('Invalid credentials.',401);}
    attempts.delete(key);const token=randomBytes(32).toString('hex'),csrf=randomBytes(24).toString('hex');
    const expiresAt=new Date(Date.now()+7*86400000).toISOString();
    await run(db,'INSERT INTO sessions VALUES (?,?,?,?)',digest(token),user.id,csrf,expiresAt);
    sessionCache.set(digest(token),{user_id:user.id,csrf_token:csrf,username:user.username,expires_at:expiresAt,cached_at:Date.now()});
    const secure=((req.socket as any).encrypted||req.headers['x-forwarded-proto']==='https')?'; Secure':'';
    res.setHeader('set-cookie',`session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${secure}`);
    return respond(res,200,{ok:true});
  }
  if(req.method==='POST'&&path==='/api/auth/google'){
    const data=await readBody(req),idToken=str(data.idToken,'a Google sign-in token',8192);
    if(!process.env.GOOGLE_CLIENT_ID)fail('Google sign-in is not configured.',500);
    const identity=await verifyGoogleIdToken(idToken,process.env.GOOGLE_CLIENT_ID!);
    const session=await completeGoogleLogin(identity);
    const secure=((req.socket as any).encrypted||req.headers['x-forwarded-proto']==='https')?'; Secure':'';
    res.setHeader('set-cookie',`session=${session.sessionToken}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${secure}`);
    return respond(res,200,{ok:true});
  }
  const user=await auth(req);
  if(req.method!=='GET'&&req.headers['x-csrf-token']!==user.csrf_token)fail('Session validation failed.',403);
  const actor=user.user_id;
  const requirement=requiredPermission(req.method||'',path);
  if(requirement.kind==='unknown')fail('Not permitted.',403);
  if(requirement.kind==='gated'&&!isAuthorized(requirement,user))fail('Not permitted.',403);
  if(requirement.kind==='owner_admin'&&!isAdminOrOwner(user.role))fail('Only the owner or an admin can do this.',403);
  if(req.method==='POST'&&path==='/api/logout'){
    const tokenHash=digest(cookie(req,'session'));
    sessionCache.delete(tokenHash);
    await run(db,'DELETE FROM sessions WHERE token_hash=?',tokenHash);
    res.setHeader('set-cookie','session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return respond(res,200,{ok:true});
  }
  if(req.method==='GET'&&path==='/api/admin/employees')return respond(res,200,{employees:await listEmployees(actor),groups:PERMISSION_GROUPS});
  if(req.method==='POST'&&path==='/api/admin/employees'){
    const data=await readBody(req);
    const result=await inviteEmployee(actor,str(data.email,'an email address',255),data.allowedPages,data.allowedActions);
    queryCache.clear();
    return respond(res,201,result);
  }
  const employeeId=path.match(/^\/api\/admin\/employees\/([a-f0-9-]+)$/);
  if(req.method==='PATCH'&&employeeId){
    const data=await readBody(req);
    await updateEmployee(actor,employeeId[1],{role:data.role,allowedPages:data.allowedPages,allowedActions:data.allowedActions,revoke:data.revoke,restore:data.restore});
    for(const [key,value] of sessionCache)if(value.user_id===employeeId[1])sessionCache.delete(key);
    queryCache.clear();
    return respond(res,200,{ok:true});
  }
  if(req.method==='GET'&&path==='/api/settings')return respond(res,200,await cachedQuery('business-settings',getBusinessSettings));
  if(req.method==='PUT'&&path==='/api/settings'){ // Owner/Admin only (owner_admin in permissions.ts)
    const data=await readBody(req);
    return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const result=await saveBusinessSettings(data,actor);invalidateCache();return result;}));
  }
  if(req.method==='GET'&&path==='/api/external-managers'){
    const rules=externalManagerRules();
    const registered=await all(db,"SELECT id,name FROM parties WHERE active=true AND roles ILIKE '%MANAGER%' AND id IN (?,?)",...rules.map(rule=>rule.id));
    return respond(res,200,rules.flatMap(rule=>{const party=registered.find(row=>row.id===rule.id);return party?[{...rule,name:party.name}]:[];}));
  }
  if(req.method==='GET'&&path==='/api/parties')return respond(res,200,await cachedQuery('parties',()=>all(db,`SELECT p.*,o.name organization_name,(SELECT COUNT(*) FROM accounts a WHERE a.borrower_id=p.id OR a.manager_id=p.id OR EXISTS(SELECT 1 FROM contributions c WHERE c.account_id=a.id AND c.party_id=p.id) OR EXISTS(SELECT 1 FROM parties member WHERE member.id=a.borrower_id AND member.organization_id=p.id)) loan_count,(SELECT COUNT(*) FROM cheques c2 JOIN accounts a2 ON a2.id=c2.account_id WHERE c2.status='BOUNCED' AND (a2.borrower_id=p.id OR EXISTS(SELECT 1 FROM parties m WHERE m.id=a2.borrower_id AND m.organization_id=p.id))) bounced_cheque_count,(SELECT phone_number FROM borrower_contacts bc WHERE bc.borrower_id=p.id AND bc.is_primary=true LIMIT 1) primary_phone FROM parties p LEFT JOIN parties o ON o.id=p.organization_id ORDER BY p.name`)));
  if(req.method==='POST'&&path==='/api/schedule/preview'){const data=await readBody(req);return respond(res,200,scheduleInput(data,money(data.face),true));}
  const profileRoute=path.match(/^\/api\/parties\/([a-f0-9-]+)\/profile$/);
  if(req.method==='GET'&&profileRoute)return respond(res,200,await cachedQuery(`party-profile:${profileRoute[1]}`,()=>borrowerProfile(profileRoute[1])));
  const partyLoanList=path.match(/^\/api\/parties\/([a-f0-9-]+)\/loans$/);
  if(req.method==='GET'&&partyLoanList)return respond(res,200,await cachedQuery(`party-loans:${partyLoanList[1]}`,()=>partyLoans(partyLoanList[1],today())));
  const party=path.match(/^\/api\/parties\/([a-f0-9-]+)$/);
  if(req.method==='GET'&&party){
    return respond(res,200,await cachedQuery(`party:${party[1]}`,async()=>{
      const record=await one(db,'SELECT p.*,o.name organization_name FROM parties p LEFT JOIN parties o ON o.id=p.organization_id WHERE p.id=?',party[1]);
      if(!record)fail('Directory record not found.',404);
      const loans=await all(db,`SELECT a.id,a.reference,a.type,a.face_paise,a.status,COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.account_id=a.id),0) collected_paise FROM accounts a WHERE a.borrower_id=? OR a.manager_id=? OR EXISTS(SELECT 1 FROM contributions c WHERE c.account_id=a.id AND c.party_id=?) OR EXISTS(SELECT 1 FROM parties member WHERE member.id=a.borrower_id AND member.organization_id=?) ORDER BY a.created_at DESC`,party[1],party[1],party[1],party[1]);
      const contacts=await listContacts(party[1]);
      return {record,loans,contacts};
    }));
  }
  if(req.method==='POST'&&path==='/api/parties'){
    const data=await readBody(req);return respond(res,201,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{
      const id=uuid(),name=str(data.name,'a name',120),kind=data.kind==='ORGANIZATION'?'ORGANIZATION':'PERSON';
      if(!data.allowSameName&&await one(db,'SELECT id FROM parties WHERE lower(trim(name))=lower(trim(?)) AND kind=?',name,kind))fail('A similar name already exists. Check the directory, or confirm that this is a different record.');
      const organizationId=data.organizationId||null;
      if(organizationId){const org=await one(db,"SELECT id FROM parties WHERE id=? AND kind='ORGANIZATION' AND active=true",organizationId);if(!org)fail('Choose an active organisation.');}
      await run(db,'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,address,contact_name,active,organization_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)',id,name,kind,optional(data.roles,100),optional(data.phone,50),optional(data.notes),now(),optional(data.address,500),optional(data.contactName,120),true,organizationId);
      if(data.contacts!==undefined)await saveContacts(id,data.contacts,actor);
      await audit(actor,'party',id,'created',name);
      invalidateCache();
      return{id};
    }));
  }
  if(req.method==='PATCH'&&party){
    const data=await readBody(req);return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{
      const old=await one(db,'SELECT * FROM parties WHERE id=?',party[1]);if(!old)fail('Directory record not found.',404);
      const name=data.name===undefined?old.name:str(data.name,'a name',120),organizationId=data.organizationId===undefined?old.organization_id:(data.organizationId||null);
      if(organizationId){if(organizationId===party[1])fail('An organisation cannot link to itself.');const org=await one(db,"SELECT id FROM parties WHERE id=? AND kind='ORGANIZATION' AND active=true",organizationId);if(!org)fail('Choose an active organisation.');}
      if(name!==old.name&&!data.allowSameName&&await one(db,'SELECT id FROM parties WHERE lower(trim(name))=lower(trim(?)) AND kind=? AND id<>?',name,old.kind,party[1]))fail('A similar name already exists. Check the directory first.');
      await run(db,'UPDATE parties SET name=?,roles=?,phone=?,notes=?,address=?,contact_name=?,active=?,organization_id=? WHERE id=?',name,data.roles===undefined?old.roles:optional(data.roles,100),data.phone===undefined?old.phone:optional(data.phone,50),data.notes===undefined?old.notes:optional(data.notes),data.address===undefined?old.address:optional(data.address,500),data.contactName===undefined?old.contact_name:optional(data.contactName,120),data.active===undefined?old.active:!!data.active,organizationId,party[1]);
      if(data.contacts!==undefined)await saveContacts(party[1],data.contacts,actor);
      await audit(actor,'party',party[1],'updated',name);
      invalidateCache();
      return{id:party[1]};
    }));
  }
  if(req.method==='DELETE'&&party){
    return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{
      const result=await deleteParty(party[1],actor);
      invalidateCache();
      return result;
    }));
  }
  if(req.method==='GET'&&path==='/api/accounts/list.pdf'){
    // shortcut: ids travel in the URL, fine for a few hundred loans; switch to POST beyond ~300
    const ids=(url.searchParams.get('ids')||'').split(',').filter(x=>/^[a-f0-9-]{36}$/.test(x)).slice(0,300);
    const found=ids.length?await all(db,`SELECT a.id,a.reference,COALESCE(o.name||' ('||b.name||')',b.name,m.name,'') name FROM accounts a LEFT JOIN parties b ON b.id=a.borrower_id LEFT JOIN parties o ON o.id=b.organization_id AND o.id<>b.id LEFT JOIN parties m ON m.id=a.manager_id WHERE a.id IN (${ids.map(()=>'?').join(',')})`,...ids):[];
    const byId=new Map(found.map((r:any)=>[r.id,r]));
    const title=(url.searchParams.get('title')||'Loans').slice(0,90);
    res.writeHead(200,{'content-type':'application/pdf','content-disposition':'attachment; filename="loan-list.pdf"','cache-control':'no-store'});
    res.end(loanListPdf(title,(url.searchParams.get('sub')||'').slice(0,120),ids.map(id=>byId.get(id)).filter(Boolean) as any));return;
  }
  if(req.method==='GET'&&path==='/api/accounts')return respond(res,200,await cachedQuery('accounts',()=>loanListRows(today())));
  if(req.method==='POST'&&path==='/api/accounts'){
    const data=await readBody(req);return respond(res,201,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{
      const result=await createAccount(data,actor);
      invalidateCache();
      return result;
    }));
  }
  const account=path.match(/^\/api\/accounts\/([a-f0-9-]+)$/);
  if(req.method==='GET'&&account)return respond(res,200,await cachedQuery(`account:${account[1]}`,()=>accountView(account[1])));
  if((req.method==='PATCH'||req.method==='PUT')&&account){
    const data=await readBody(req);
    if(!isAdminOrOwner(user.role)&&!user.allowed_actions.includes('edit_finalized_records')&&await one(db,"SELECT 1 AS x FROM receipts r WHERE r.account_id=? AND r.reversal_of IS NULL AND NOT EXISTS (SELECT 1 FROM receipts x WHERE x.reversal_of=r.id) UNION ALL SELECT 1 FROM cheques WHERE account_id=? AND status<>'PENDING' LIMIT 1",account[1],account[1]))fail('Editing a loan with confirmed payments or cheque results needs extra permission.',403);
    return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{
      const result=await updateAccount(account[1],data,actor);
      invalidateCache();
      return result;
    }));
  }
  if(req.method==='DELETE'&&account){
    const deleteResult=await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{
      const result=await deleteAccount(account[1],actor);
      invalidateCache();
      return result;
    });
    for(const path of deleteResult.documentStoragePaths||[])await deleteDocument(path).catch(()=>{});
    const {documentStoragePaths,...publicResult}=deleteResult;
    return respond(res,200,publicResult);
  }
  const fund=path.match(/^\/api\/accounts\/([a-f0-9-]+)\/fund$/);
  if(req.method==='POST'&&fund){const data=await readBody(req),result=await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const a=await one(db,'SELECT funded_date FROM accounts WHERE id=?',fund[1]);if(!a)fail('Loan not found.',404);if(a.funded_date)fail('Funding already confirmed.');await run(db,'UPDATE accounts SET funded_date=?,updated_at=? WHERE id=?',date(data.fundedDate),now(),fund[1]);await audit(actor,'account',fund[1],'funded');invalidateCache();return{ok:true};});return respond(res,200,result);}
  const accountStatus=path.match(/^\/api\/accounts\/([a-f0-9-]+)\/status$/);
  if((req.method==='POST'||req.method==='PATCH')&&accountStatus){
    const data=await readBody(req);
    return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{
      const a=await one(db,'SELECT id,status FROM accounts WHERE id=?',accountStatus[1]);
      if(!a)fail('Loan not found.',404);
      const rawStatus=str(data.status,'a status',50).toUpperCase();
      const validStatuses:Record<string,string>={'ACTIVE':'ACTIVE','COMPLETED':'COMPLETED','DEFAULTED':'DEFAULTED','STOPPED_PAYING':'DEFAULTED'};
      const status=validStatuses[rawStatus];
      if(!status)fail('Status must be ACTIVE, COMPLETED, or DEFAULTED.');
      await run(db,'UPDATE accounts SET status=?,updated_at=? WHERE id=?',status,now(),accountStatus[1]);
      await audit(actor,'account',accountStatus[1],'status_changed',status);
      invalidateCache();
      return{id:accountStatus[1],status};
    }));
  }
  if(req.method==='GET'&&path==='/api/cheques')return respond(res,200,await cachedQuery(`cheques:${url.searchParams.get('view')||'today'}:${url.searchParams.get('date')||''}:${url.searchParams.get('to')||''}`,()=>chequeList(url.searchParams.get('view')||'today',url.searchParams.get('date')||undefined,url.searchParams.get('to')||undefined)));
  if(req.method==='GET'&&path==='/api/cheques/today.pdf'){
    // default: every cheque in the dates; pending=1 leaves out the ones already marked (worklist only)
    const pendingOnly=url.searchParams.get('pending')==='1';
    const report=await chequeList(pendingOnly?'today':'schedule',url.searchParams.get('date')||undefined,url.searchParams.get('to')||undefined);
    res.writeHead(200,{'content-type':'application/pdf','content-disposition':`attachment; filename="cheques-to-deposit-${report.date}${report.endDate!==report.date?'-to-'+report.endDate:''}.pdf"`,'cache-control':'no-store'});
    res.end(chequeDepositPdf(report));return;
  }
  if(req.method==='GET'&&path==='/api/cheques/expected')return respond(res,200,await cachedQuery(`cheques-expected:${url.searchParams.get('date')||''}:${url.searchParams.get('to')||''}:${url.searchParams.get('only')||''}`,()=>expectedCollections(url.searchParams.get('date')||undefined,url.searchParams.get('to')||undefined,url.searchParams.get('only'))));
  // Pending tab: Through installments due before today and not paid, grouped by party
  if(req.method==='GET'&&path==='/api/cheques/pending-through')return respond(res,200,await throughPendingInstallments(url.searchParams.get('manager')));
  if(req.method==='GET'&&path==='/api/cheques/pending-through.pdf'){
    const report=await throughPendingInstallments(url.searchParams.get('manager'));
    const body=await pendingInstallmentsPdf({managerName:report.managerName,asOf:report.asOf,parties:report.parties.map(p=>({name:p.name,rows:p.rows.map(r=>({dueDate:r.due_date,amountPaise:r.amount_paise,paidPaise:r.paid_paise,sequenceNo:r.sequence_no,installmentCount:r.installment_count}))}))});
    res.writeHead(200,{'content-type':'application/pdf','content-disposition':`attachment; filename="pending-${report.manager==='ganesh'?'ganesh':'true-finance'}-${report.asOf}.pdf"`,'cache-control':'no-store'});
    return res.end(body);
  }
  if(req.method==='GET'&&path==='/api/cheques/expected.pdf'){
    const report=await expectedCollections(url.searchParams.get('date')||undefined,url.searchParams.get('to')||undefined,url.searchParams.get('only'));
    res.writeHead(200,{'content-type':'application/pdf','content-disposition':`attachment; filename="expected-collections-${report.date}-to-${report.endDate}.pdf"`,'cache-control':'no-store'});
    res.end(expectedCollectionsPdf(report));return;
  }
  const installmentDate=path.match(/^\/api\/installments\/([a-f0-9-]+)\/date$/);
  if(req.method==='POST'&&installmentDate){const data=await readBody(req);return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const result=await setInstallmentDate(installmentDate[1],data.dueDate,actor);invalidateCache();return result;}));}
  const installmentDecision=path.match(/^\/api\/installments\/([a-f0-9-]+)\/decision$/);
  if(req.method==='POST'&&installmentDecision){const data=await readBody(req);return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const result=await setInstallmentDecision(installmentDecision[1],data.decision,actor,data.receivedDate);invalidateCache();return result;}));}
  const receivedDateRoute=path.match(/^\/api\/installments\/([a-f0-9-]+)\/received-date$/);
  if(req.method==='POST'&&receivedDateRoute){const data=await readBody(req);return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const result=await setInstallmentReceivedDate(receivedDateRoute[1],data.receivedDate,actor);invalidateCache();return result;}));}
  const undoPassedRoute=path.match(/^\/api\/installments\/([a-f0-9-]+)\/undo-passed$/);
  if(req.method==='POST'&&undoPassedRoute)return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const result=await undoInstallmentPassed(undoPassedRoute[1],actor);invalidateCache();return result;}));
  const partPaymentsRoute=path.match(/^\/api\/installments\/([a-f0-9-]+)\/part-payments$/);
  if(req.method==='POST'&&partPaymentsRoute){const data=await readBody(req);const canReverse=isAdminOrOwner(user.role)||user.allowed_actions.includes('reverse_receipt');return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const result=await savePartPayments(partPaymentsRoute[1],Array.isArray(data.rows)?data.rows:[],actor,canReverse);invalidateCache();return result;}));}
  if(req.method==='POST'&&path==='/api/cheques/results'){const data=await readBody(req);return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const result=await confirmChequeResults(data.chequeIds,data.status,actor,data.receivedDate);invalidateCache();return result;}));}
  const closeRoute=path.match(/^\/api\/accounts\/([a-f0-9-]+)\/close$/);
  if(req.method==='POST'&&closeRoute){const data=await readBody(req);return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const result=await closeLoan(closeRoute[1],data,actor);invalidateCache();return result;}));}
  const redeposit=path.match(/^\/api\/cheques\/([a-f0-9-]+)\/redeposit$/);
  if(req.method==='POST'&&redeposit){const data=await readBody(req);return respond(res,201,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const result=await addRedeposit(redeposit[1],data.date,actor);invalidateCache();return result;}));}
  const redepositRemove=path.match(/^\/api\/cheques\/([a-f0-9-]+)\/remove$/);
  if(req.method==='POST'&&redepositRemove)return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const result=await removeRedeposit(redepositRemove[1],actor);invalidateCache();return result;}));
  const chequeReset=path.match(/^\/api\/cheques\/([a-f0-9-]+)\/reset$/);
  if(req.method==='POST'&&chequeReset)return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const result=await resetChequeResult(chequeReset[1],actor);invalidateCache();return result;}));
  const chequeResult=path.match(/^\/api\/cheques\/([a-f0-9-]+)\/result$/);
  if(req.method==='POST'&&chequeResult){const data=await readBody(req);return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const result=await confirmChequeResult(chequeResult[1],data.status,actor,data.receivedDate);invalidateCache();return result;}));}
  const receipt=path.match(/^\/api\/accounts\/([a-f0-9-]+)\/receipts$/);
  if(req.method==='POST'&&receipt){const data=await readBody(req);return respond(res,201,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>transaction(db,async()=>{const result=await recordReceipt(data,receipt[1],actor);await completeIfSettled(receipt[1],actor);invalidateCache();return result;})));}
  const reversal=path.match(/^\/api\/receipts\/([a-f0-9-]+)\/reverse$/);
  if(req.method==='POST'&&reversal){const data=await readBody(req);return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const result=await reverseReceipt(reversal[1],data,actor);invalidateCache();return result;}));}
  const distribution=path.match(/^\/api\/accounts\/([a-f0-9-]+)\/distributions$/);
  if(req.method==='POST'&&distribution){const data=await readBody(req),result=await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const ownerPartyId=await getOwnerPartyId();const c=await one(db,'SELECT * FROM contributions WHERE id=? AND account_id=? AND party_id<>?',data.contributionId,distribution[1],ownerPartyId);if(!c)fail('Choose an external investor.');const amount=num(money(data.amount)),paid=(await one(db,'SELECT COALESCE(SUM(amount_paise),0) total FROM distributions WHERE contribution_id=?',c.id)).total;if(amount<=0||amount>c.face_paise-paid)fail('Distribution exceeds investor entitlement.');const id=uuid(),paidDate=date(data.paidDate);await run(db,'INSERT INTO distributions VALUES (?,?,?,?,?,?,?)',id,distribution[1],c.id,amount,paidDate,optional(data.reference,120),now());await postDistributionCash(id,distribution[1],c.party_id,amount,paidDate,actor);await audit(actor,'distribution',id,'recorded');invalidateCache();return{id};});return respond(res,201,result);}
  const documentUpload=path.match(/^\/api\/accounts\/([a-f0-9-]+)\/documents$/);
  if(req.method==='POST'&&documentUpload){
    const accountId=documentUpload[1];
    if(!await one(db,'SELECT id FROM accounts WHERE id=?',accountId))fail('Loan not found.',404);
    const data=await parseDocumentUpload(req);
    const idempotencyKey=req.headers['idempotency-key'] as string;
    if(!idempotencyKey||!/^[a-f0-9-]{36}$/.test(idempotencyKey))fail('Idempotency key required.');
    const cached=await one(db,'SELECT response_json FROM request_keys WHERE key=? AND actor_id=?',idempotencyKey,actor);
    if(cached)return respond(res,201,JSON.parse(cached.response_json));
    const processed=await processDocument(data.buffer,data.mime);
    const ext=processed.mimeType==='application/pdf'?'pdf':processed.mimeType.split('/')[1];
    const id=uuid(),storagePath=`${accountId}/${id}.${ext}`;
    await uploadDocument(storagePath,processed.buffer,processed.mimeType);
    try{
      const payload={id,originalFilename:data.filename,category:data.category,mimeType:processed.mimeType,originalSizeBytes:data.buffer.length,storedSizeBytes:processed.buffer.length,createdAt:now()};
      await transaction(db,async()=>{
        await createDocumentRecord(accountId,{category:data.category,originalFilename:data.filename,storagePath,mimeType:processed.mimeType,originalSizeBytes:data.buffer.length,storedSizeBytes:processed.buffer.length},actor,id);
        await run(db,'INSERT INTO request_keys VALUES (?,?,?,?)',idempotencyKey,actor,JSON.stringify(payload),now());
      });
      invalidateCache();
      return respond(res,201,payload);
    }catch(e){
      await deleteDocument(storagePath).catch(()=>{});
      throw e;
    }
  }
  if(req.method==='GET'&&documentUpload)return respond(res,200,await cachedQuery(`documents:${documentUpload[1]}`,()=>listDocuments(documentUpload[1])));
  const documentUrl=path.match(/^\/api\/accounts\/([a-f0-9-]+)\/documents\/([a-f0-9-]+)\/url$/);
  if(req.method==='GET'&&documentUrl){
    const doc=await getDocumentOrFail(documentUrl[1],documentUrl[2]);
    const mode=url.searchParams.get('mode')==='download'?'download':'preview';
    const storedExt=doc.mime_type==='application/pdf'?'pdf':doc.mime_type.split('/')[1];
    const requestedStem=(url.searchParams.get('name')||'').replace(/\.[^./]+$/,'').replace(/[\\/:*?"<>|\u0000-\u001f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,120);
    const downloadFilename=(requestedStem||doc.original_filename.replace(/\.[^./]+$/,''))+'.'+storedExt;
    const signedUrl=await signDocumentUrl(doc.storage_path,60,mode==='download'?downloadFilename:undefined);
    return respond(res,200,{url:signedUrl,mimeType:doc.mime_type,originalFilename:doc.original_filename});
  }
  const documentDelete=path.match(/^\/api\/accounts\/([a-f0-9-]+)\/documents\/([a-f0-9-]+)$/);
  if(req.method==='DELETE'&&documentDelete){
    const deleteResult=await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{
      const doc=await getDocumentOrFail(documentDelete[1],documentDelete[2]);
      await deleteDocumentRecord(documentDelete[1],documentDelete[2],actor);
      invalidateCache();
      return {ok:true,storagePath:doc.storage_path};
    });
    await deleteDocument(deleteResult.storagePath).catch(()=>{});
    return respond(res,200,{ok:true});
  }
  if(req.method==='GET'&&path==='/api/dashboard/business')return respond(res,200,await cachedQuery('dashboard:business',()=>businessDashboard()));
  if(req.method==='GET'&&path==='/api/dashboard/collections-forecast')return respond(res,200,await cachedQuery('dashboard:collections-forecast',()=>collectionsForecast()));
  if(req.method==='GET'&&path.startsWith('/api/dashboard/collections-forecast/')){const d=path.split('/').pop()!;return respond(res,200,await collectionsDetail(d));}
  if(req.method==='GET'&&path==='/api/dashboard/business/analytics'){
    const mode=url.searchParams.get('period')||'current',start=url.searchParams.get('start')||undefined,end=url.searchParams.get('end')||undefined;
    return respond(res,200,await cachedQuery(`dashboard:analytics:${mode}:${start||''}:${end||''}`,()=>businessAnalytics(mode,today(),start,end)));
  }
  if(req.method==='GET'&&path==='/api/dashboard/personal')return respond(res,200,await cachedQuery(`dashboard:personal:${actor}`,()=>personalDashboard(actor)));
  if(req.method==='GET'&&path==='/api/dashboard/personal/outstanding'){
    const only=url.searchParams.get('only'),from=url.searchParams.get('from'),to=url.searchParams.get('to');
    return respond(res,200,await cachedQuery(`personal-outstanding:${only||''}:${from||''}:${to||''}`,()=>outstandingReport(only,from,to)));
  }
  if(req.method==='GET'&&path==='/api/dashboard/personal/outstanding.pdf'){
    const report=await outstandingReport(url.searchParams.get('only'),url.searchParams.get('from'),url.searchParams.get('to'));
    const scope=report.range?`${report.range.from}-to-${report.range.to}`:'all-loans';
    res.writeHead(200,{'content-type':'application/pdf','content-disposition':`attachment; filename="outstanding-amount-${scope}-${today()}.pdf"`,'cache-control':'no-store'});
    res.end(outstandingPdf(report,today(),parseOutstandingView(url.searchParams.get('view'))));return;
  }
  if(req.method==='GET'&&path==='/api/dashboard/personal/analytics'){
    const mode=url.searchParams.get('period')||'current',pStart=url.searchParams.get('start')||undefined,pEnd=url.searchParams.get('end')||undefined;
    return respond(res,200,await cachedQuery(`dashboard:personal:analytics:${actor}:${mode}:${pStart||''}:${pEnd||''}`,()=>personalAnalytics(actor,mode,pStart,pEnd)));
  }
  if(req.method==='GET'&&path==='/api/personal/statement.pdf'){
    const pStart=url.searchParams.get('start')||undefined,pEnd=url.searchParams.get('end')||undefined;
    const stmt=await cashStatement(actor,pStart,pEnd);
    if(!stmt.started)fail('Cash tracking not started.');
    const inr=(paise:number)=>'INR '+(paise<0?'-':'')+new Intl.NumberFormat('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2}).format(Math.abs(paise)/100);
    const col=(s:string,w:number)=>s.slice(0,w).padEnd(w);
    return pdf(res,[
      'Ayyappan Finance — Personal Cash Statement',
      pStart&&pEnd?`Period: ${pStart} to ${pEnd}`:pStart?`From: ${pStart}`:pEnd?`To: ${pEnd}`:'All transactions',
      '',`Opening balance: ${inr(stmt.openingBalance)}`,`Total in:        ${inr(stmt.moneyIn)}`,`Total out:       ${inr(stmt.moneyOut)}`,`Closing balance: ${inr(stmt.closingBalance)}`,'',
      `${'Date'.padEnd(12)}${'Description'.padEnd(32)}${'Type'.padEnd(20)}${'In'.padStart(16)}${'Out'.padStart(16)}${'Balance'.padStart(16)}`,
      '-'.repeat(112),
      ...(stmt.rows as any[]).map(r=>`${col(r.effective_date,12)}${col(r.description,32)}${col(r.kind.replace(/_/g,' ').toLowerCase(),20)}${r.personal_delta>0?inr(r.personal_delta).padStart(16):''.padStart(16)}${r.personal_delta<0?inr(-r.personal_delta).padStart(16):''.padStart(16)}${inr(r.personal_balance).padStart(16)}`),
    ],'personal-statement.pdf');
  }
  if(req.method==='GET'&&path==='/api/cash')return respond(res,200,await cachedQuery(`cash:${actor}`,()=>cashSummary(actor)));
  if(req.method==='POST'&&path==='/api/cash/opening'){
    const data=await readBody(req);
    return respond(res,201,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const result=await openCash(data,actor);invalidateCache();return result;}));
  }
  if(req.method==='POST'&&path==='/api/cash/funds'){
    const data=await readBody(req);
    return respond(res,201,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const result=await addCashFund(data,actor);invalidateCache();return result;}));
  }
  if(req.method==='GET'&&path==='/api/audit'){const month=url.searchParams.get('month')||today().slice(0,7);return respond(res,200,await cachedQuery(`audit:${month}`,()=>activityFeed(month)));}
  const schedulePdf=path.match(/^\/api\/accounts\/([a-f0-9-]+)\/schedule.pdf$/);
  if(req.method==='GET'&&schedulePdf){const v=await accountView(schedulePdf[1]);if(!v.installments.length)fail('This loan has no repayment schedule yet.',409);let body:Buffer;try{body=await repaymentSchedulePdf({borrowerName:v.account.borrower_name||v.account.contact_name||'Borrower',agreementDate:v.account.agreement_date,facePaise:Number(v.account.face_paise),installments:v.installments.map(i=>({dueDate:i.due_date,amountPaise:Number(i.amount_paise)}))});}catch(e:any){return fail(e.message,409);}res.writeHead(200,{'content-type':'application/pdf','content-disposition':`attachment; filename="${v.account.reference}-schedule.pdf"`,'cache-control':'no-store'});return res.end(body);}
  if(req.method==='GET'&&path==='/api/bounce-reminders')return respond(res,200,await cachedQuery('bounce-reminders',()=>getBounceReminders()));
  const seenReminder=path.match(/^\/api\/bounce-reminders\/([a-f0-9-]+)\/seen$/);
  if(req.method==='PATCH'&&seenReminder){return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const result=await markBounceReminderSeen(seenReminder[1],actor);invalidateCache();return result;}));}
  if(req.method==='GET'&&path==='/api/notifications')return respond(res,200,await cachedQuery(`notifications:${actor}`,()=>getNotifications()));
  const readNotif=path.match(/^\/api\/notifications\/([a-f0-9-]+)\/read$/);
  if(req.method==='PATCH'&&readNotif){return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{const result=await markNotificationRead(readNotif[1]);invalidateCache();return result;}));}
  fail('Not found.',404);
}
export function startServer(port=Number(process.env.PORT||3000),host=process.env.HOST||'127.0.0.1'){
  if(!['127.0.0.1','::1'].includes(host)&&process.env.FINFAM_ALLOW_PUBLIC_HOST!=='1')throw Error('Set FINFAM_ALLOW_PUBLIC_HOST=1 to bind beyond loopback for a hosted deployment.');
  const server=createServer((req,res)=>{
    res.setHeader('x-content-type-options','nosniff');
    res.setHeader('referrer-policy','no-referrer');
    res.setHeader('x-frame-options','DENY');
    res.setHeader('content-security-policy',"default-src 'self'; script-src 'self' https://accounts.google.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com/gsi/style; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' https://accounts.google.com; frame-src https://accounts.google.com; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    handle(req,res).catch((error:any)=>{if(res.headersSent){res.end();return;}respond(res,error.status||400,{error:error.message||'Request failed.'});});
  });
  return server.listen(port,host,()=>console.log(`Finance app: http://${host}:${(server.address() as any).port}`));
}
if(process.env.NODE_ENV!=='test')startServer();
