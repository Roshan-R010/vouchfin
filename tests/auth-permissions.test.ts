import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { requiredPermission, isAuthorized } from '../src/auth/permissions.ts';
import { db, run, one, all, transaction } from '../src/prisma-db.ts';
import { uuid, now, audit } from '../src/service.prisma.ts';
import { getOwnerPartyId } from '../src/owner-party.ts';

test('requiredPermission returns gated with the right page/action for a representative sample of the table', () => {
  assert.deepEqual(requiredPermission('GET','/api/accounts'),{kind:'gated',page:'loans'});
  assert.deepEqual(requiredPermission('DELETE','/api/accounts/aaaa1111-2222-3333-4444-555566667777'),{kind:'gated',page:'loans',action:'delete_account'});
  assert.deepEqual(requiredPermission('DELETE','/api/parties/aaaa1111-2222-3333-4444-555566667777'),{kind:'gated',page:'parties',action:'delete_party'});
  assert.deepEqual(requiredPermission('POST','/api/receipts/aaaa1111-2222-3333-4444-555566667777/reverse'),{kind:'gated',page:'receipts',action:'reverse_receipt'});
  assert.deepEqual(requiredPermission('POST','/api/cheques/aaaa1111-2222-3333-4444-555566667777/result'),{kind:'gated',page:'cheques',action:'confirm_cheque_result'});
  assert.deepEqual(requiredPermission('POST','/api/accounts/aaaa1111-2222-3333-4444-555566667777/distributions'),{kind:'gated',page:'distributions',action:'record_distribution'});
  assert.deepEqual(requiredPermission('DELETE','/api/accounts/aaaa1111-2222-3333-4444-555566667777/documents/bbbb1111-2222-3333-4444-555566667777'),{kind:'gated',page:'documents',action:'delete_document'});
  assert.deepEqual(requiredPermission('GET','/api/accounts/aaaa1111-2222-3333-4444-555566667777/documents'),{kind:'gated',page:'documents'});
  assert.deepEqual(requiredPermission('PUT','/api/accounts/aaaa1111-2222-3333-4444-555566667777'),{kind:'gated',page:'loans'});
  assert.deepEqual(requiredPermission('POST','/api/accounts/aaaa1111-2222-3333-4444-555566667777/status'),{kind:'gated',page:'loans'});
  assert.deepEqual(requiredPermission('GET','/api/dashboard/collections-forecast/2026-01-01'),{kind:'gated',page:'business_dashboard'});
  assert.deepEqual(requiredPermission('GET','/api/cash'),{kind:'gated',page:'cash'});
  assert.deepEqual(requiredPermission('GET','/api/dashboard/personal'),{kind:'gated',page:'personal_dashboard'});
  assert.deepEqual(requiredPermission('GET','/api/audit'),{kind:'gated',page:'audit'});
  assert.deepEqual(requiredPermission('GET','/api/parties/0a1b2c3d-0000-4000-8000-000000000000/loans'),{kind:'gated',page:'parties'});
  assert.deepEqual(requiredPermission('GET','/api/notifications'),{kind:'unknown'},'bell removed');
  assert.deepEqual(requiredPermission('GET','/api/bounce-reminders'),{kind:'unknown'},'bounce reminders removed');
  assert.deepEqual(requiredPermission('POST','/api/cheques/0b6f/late'),{kind:'gated',page:'cheques',action:'confirm_cheque_result'});
  assert.deepEqual(requiredPermission('GET','/api/me'),{kind:'public'});
  assert.deepEqual(requiredPermission('POST','/api/login'),{kind:'public'});
  assert.deepEqual(requiredPermission('POST','/api/auth/google'),{kind:'public'});
  assert.deepEqual(requiredPermission('POST','/api/setup'),{kind:'public'});
  assert.deepEqual(requiredPermission('POST','/api/logout'),{kind:'authenticated'});
});

test('requiredPermission returns unknown for an unregistered path', () => {
  assert.deepEqual(requiredPermission('GET','/api/not-a-real-route'),{kind:'unknown'});
});

test('requiredPermission returns unknown for a real path with a method nothing handles', () => {
  assert.deepEqual(requiredPermission('DELETE','/api/dashboard/business'),{kind:'unknown'});
});

test('isAuthorized: ADMIN role is always authorized regardless of allowed_pages/allowed_actions', () => {
  const admin={role:'ADMIN',allowed_pages:[],allowed_actions:[]};
  assert.equal(isAuthorized({page:'loans'},admin),true);
  assert.equal(isAuthorized({page:'employees',action:'delete_account'},admin),true);
});

test('isAuthorized: EMPLOYEE needs the page in allowed_pages, and the action in allowed_actions when one is required', () => {
  const employee={role:'EMPLOYEE',allowed_pages:['loans'],allowed_actions:['delete_account']};
  assert.equal(isAuthorized({page:'loans'},employee),true,'has page, no action needed');
  assert.equal(isAuthorized({page:'loans',action:'delete_account'},employee),true,'has page, has required action');
  assert.equal(isAuthorized({page:'loans',action:'reverse_receipt'},employee),false,'has page, missing required action');
  assert.equal(isAuthorized({page:'parties'},employee),false,'missing page entirely');
});

test('isAuthorized: OWNER and ADMIN always pass; an EMPLOYEE needs the employees page granted explicitly',()=>{
  assert.equal(isAuthorized({page:'employees'},{role:'OWNER',allowed_pages:[],allowed_actions:[]}),true);
  assert.equal(isAuthorized({page:'employees'},{role:'ADMIN',allowed_pages:[],allowed_actions:[]}),true);
  assert.equal(isAuthorized({page:'employees'},{role:'EMPLOYEE',allowed_pages:[],allowed_actions:[]}),false);
  assert.equal(isAuthorized({page:'employees'},{role:'EMPLOYEE',allowed_pages:['employees'],allowed_actions:[]}),true);
  assert.equal(isAuthorized({page:'loans',action:'edit_finalized_records'},{role:'EMPLOYEE',allowed_pages:['loans'],allowed_actions:[]}),false);
});

const digest=(value:string)=>createHash('sha256').update(value).digest('hex');

async function seedSession(opts:{role:string;allowedPages?:string[];allowedActions?:string[];revoked?:boolean}){
  const id=uuid(),token=uuid(),csrf=uuid();
  await run(db,'INSERT INTO users (id,username,password_hash,created_at,role,allowed_pages,allowed_actions,revoked_at) VALUES (?,?,?,?,?,?,?,?)',id,'perm-test-'+id,'test-only',now(),opts.role,opts.allowedPages||[],opts.allowedActions||[],opts.revoked?now():null);
  const expiresAt=new Date(Date.now()+86400000).toISOString();
  await run(db,'INSERT INTO sessions VALUES (?,?,?,?)',digest(token),id,csrf,expiresAt);
  return {id,cookie:'session='+token,csrf};
}

async function cleanup(id:string){
  await run(db,'DELETE FROM sessions WHERE user_id=?',id);
  await run(db,'DELETE FROM users WHERE id=?',id);
}

async function withServer(fn:(base:string)=>Promise<void>){
  process.env.NODE_ENV='test';
  const { startServer }=await import('../server.prisma.ts');
  const server=startServer(0,'127.0.0.1');
  try{
    await new Promise<void>(resolve=>server.once('listening',resolve));
    await fn(`http://127.0.0.1:${(server.address() as any).port}`);
  }finally{
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
}

test('a revoked user is denied on the very next request using their still-unexpired session cookie', async () => {
  const seed=await seedSession({role:'EMPLOYEE',allowedPages:['loans']});
  try{
    await withServer(async base=>{
      const ok=await fetch(base+'/api/accounts',{headers:{cookie:seed.cookie}});
      assert.equal(ok.status,200);
      await run(db,'UPDATE users SET revoked_at=? WHERE id=?',now(),seed.id);
      const denied=await fetch(base+'/api/accounts',{headers:{cookie:seed.cookie}});
      assert.equal(denied.status,403);
    });
  }finally{await cleanup(seed.id);}
  await db.$disconnect();
});

test('changing allowed_pages takes effect on the next request without re-login', async () => {
  const seed=await seedSession({role:'EMPLOYEE',allowedPages:['loans']});
  try{
    await withServer(async base=>{
      const ok=await fetch(base+'/api/accounts',{headers:{cookie:seed.cookie}});
      assert.equal(ok.status,200);
      await run(db,'UPDATE users SET allowed_pages=? WHERE id=?',[],seed.id);
      const denied=await fetch(base+'/api/accounts',{headers:{cookie:seed.cookie}});
      assert.equal(denied.status,403);
    });
  }finally{await cleanup(seed.id);}
  await db.$disconnect();
});

test('an EMPLOYEE without the "loans" page gets 403 on GET /api/accounts; an ADMIN with the same session shape gets 200', async () => {
  const employee=await seedSession({role:'EMPLOYEE',allowedPages:[]});
  const admin=await seedSession({role:'ADMIN',allowedPages:[]});
  try{
    await withServer(async base=>{
      const denied=await fetch(base+'/api/accounts',{headers:{cookie:employee.cookie}});
      assert.equal(denied.status,403);
      const ok=await fetch(base+'/api/accounts',{headers:{cookie:admin.cookie}});
      assert.equal(ok.status,200);
    });
  }finally{await cleanup(employee.id);await cleanup(admin.id);}
  await db.$disconnect();
});

test('an unknown route reaching the choke point is denied, not silently allowed through', async () => {
  const seed=await seedSession({role:'ADMIN',allowedPages:[]});
  try{
    await withServer(async base=>{
      const response=await fetch(base+'/api/not-a-real-route',{headers:{cookie:seed.cookie}});
      assert.equal(response.status,403);
    });
  }finally{await cleanup(seed.id);}
  await db.$disconnect();
});

test('/api/setup\'s owner-party INSERT flags is_owner=true, so getOwnerPartyId() resolves right after setup (Finding 7)', async () => {
  const id=uuid();
  try{
    await transaction(db,async()=>{
      // Mirrors the exact INSERT in POST /api/setup (server.prisma.ts) after the Finding 7 fix.
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await run(db,'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)',id,'Ayyappan','PERSON','OWNER,INVESTOR','','',now(),true);
      await run(db,'INSERT INTO users (id,username,password_hash,created_at,role) VALUES (?,?,?,?,?)',id,'setup-test-'+id,'test-only',now(),'ADMIN');
      await audit(id,'user',id,'created');
      assert.equal(await getOwnerPartyId(),id,'immediately after setup, the owner party must already resolve - no separate manual step required');
      throw new Error('ROLLBACK_CHECK');
    },60000);
  }catch(error:any){if(error.message!=='ROLLBACK_CHECK')throw error;}
  assert.equal(await one(db,'SELECT id FROM parties WHERE id=?',id),undefined);
  await db.$disconnect();
});

test('GET /api/me still collapses a missing or revoked session to {login:true}, unchanged by Finding 7 (sanity check)', async () => {
  await withServer(async base=>{
    const noSession=await fetch(base+'/api/me');
    assert.equal(noSession.status,200);
    assert.deepEqual(await noSession.json(),{login:true});
  });
  const revoked=await seedSession({role:'EMPLOYEE',revoked:true});
  try{
    await withServer(async base=>{
      const response=await fetch(base+'/api/me',{headers:{cookie:revoked.cookie}});
      assert.equal(response.status,200);
      assert.deepEqual(await response.json(),{login:true});
    });
  }finally{await cleanup(revoked.id);}
  await db.$disconnect();
});

test('GET /api/me surfaces a genuine owner-misconfiguration error distinctly, not as the same {login:true} a signed-out visitor sees (Finding 7)', async t => {
  // Needs "no owner party": only staged on the isolated test database (the owner flag is put back in finally)
  const owners=await all(db,'SELECT id FROM parties WHERE is_owner=true');
  if(owners.length&&process.env.FINFAM_ISOLATED_DB_TEST!=='1'){t.skip('an owner exists; run through npm run test:postgres to stage this');await db.$disconnect();return;}
  const seed=await seedSession({role:'ADMIN',allowedPages:[]});
  if(owners.length)await run(db,'UPDATE parties SET is_owner=false WHERE id=?',owners[0].id);
  try{
    const ownerRows=await all(db,'SELECT id FROM parties WHERE is_owner=true');
    assert.equal(ownerRows.length,0,'this check exercises the owner-misconfiguration path, which only arises when no party is flagged is_owner=true; revisit this fixture if that is no longer the case in this environment');
    await withServer(async base=>{
      const response=await fetch(base+'/api/me',{headers:{cookie:seed.cookie}});
      const body=await response.json();
      assert.notEqual(response.status,200,'a genuine 500 (owner misconfigured) must not be silently collapsed into a 200');
      assert.equal(body.login,undefined,'the error response must not look identical to "you are simply not logged in"');
      assert.match(body.error,/Owner party is not configured correctly/);
    });
  }finally{if(owners.length)await run(db,'UPDATE parties SET is_owner=true WHERE id=?',owners[0].id);await cleanup(seed.id);}
  await db.$disconnect();
});
