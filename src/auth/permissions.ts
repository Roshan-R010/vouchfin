export type PageKey='business_dashboard'|'personal_dashboard'|'loans'|'receipts'|'cheques'|'distributions'|'parties'|'documents'|'cash'|'notifications'|'audit'|'admin';
export type ActionKey='delete_account'|'delete_party'|'reverse_receipt'|'confirm_cheque_result'|'record_distribution'|'delete_document';
export type Requirement={kind:'public'}|{kind:'authenticated'}|{kind:'gated';page:PageKey;action?:ActionKey}|{kind:'unknown'};

const PUBLIC=[{method:'GET',path:'/api/me'},{method:'POST',path:'/api/setup'},{method:'POST',path:'/api/login'},{method:'POST',path:'/api/auth/google'}];
const AUTHENTICATED=[{method:'POST',path:'/api/logout'}];

const ROUTES:{methods:string[];pattern:RegExp;page:PageKey;action?:ActionKey}[]=[
  {methods:['GET'],pattern:/^\/api\/external-managers$/,page:'loans'},
  {methods:['POST'],pattern:/^\/api\/schedule\/preview$/,page:'loans'},
  {methods:['GET'],pattern:/^\/api\/parties\/[a-f0-9-]+\/profile$/,page:'parties'},
  {methods:['GET','PATCH'],pattern:/^\/api\/parties\/[a-f0-9-]+$/,page:'parties'},
  {methods:['DELETE'],pattern:/^\/api\/parties\/[a-f0-9-]+$/,page:'parties',action:'delete_party'},
  {methods:['GET','POST'],pattern:/^\/api\/parties$/,page:'parties'},
  {methods:['GET','POST'],pattern:/^\/api\/accounts$/,page:'loans'},
  {methods:['GET','PATCH','PUT'],pattern:/^\/api\/accounts\/[a-f0-9-]+$/,page:'loans'},
  {methods:['DELETE'],pattern:/^\/api\/accounts\/[a-f0-9-]+$/,page:'loans',action:'delete_account'},
  {methods:['POST'],pattern:/^\/api\/accounts\/[a-f0-9-]+\/fund$/,page:'loans'},
  {methods:['POST','PATCH'],pattern:/^\/api\/accounts\/[a-f0-9-]+\/status$/,page:'loans'},
  {methods:['GET'],pattern:/^\/api\/accounts\/[a-f0-9-]+\/schedule\.pdf$/,page:'loans'},
  {methods:['GET'],pattern:/^\/api\/cheques$/,page:'cheques'},
  {methods:['GET'],pattern:/^\/api\/cheques\/today\.pdf$/,page:'cheques'},
  {methods:['POST'],pattern:/^\/api\/cheques\/[a-f0-9-]+\/result$/,page:'cheques',action:'confirm_cheque_result'},
  {methods:['POST'],pattern:/^\/api\/accounts\/[a-f0-9-]+\/receipts$/,page:'receipts'},
  {methods:['POST'],pattern:/^\/api\/receipts\/[a-f0-9-]+\/reverse$/,page:'receipts',action:'reverse_receipt'},
  {methods:['POST'],pattern:/^\/api\/accounts\/[a-f0-9-]+\/distributions$/,page:'distributions',action:'record_distribution'},
  {methods:['GET','POST'],pattern:/^\/api\/accounts\/[a-f0-9-]+\/documents$/,page:'documents'},
  {methods:['GET'],pattern:/^\/api\/accounts\/[a-f0-9-]+\/documents\/[a-f0-9-]+\/url$/,page:'documents'},
  {methods:['DELETE'],pattern:/^\/api\/accounts\/[a-f0-9-]+\/documents\/[a-f0-9-]+$/,page:'documents',action:'delete_document'},
  {methods:['GET'],pattern:/^\/api\/dashboard\/business$/,page:'business_dashboard'},
  {methods:['GET'],pattern:/^\/api\/dashboard\/collections-forecast$/,page:'business_dashboard'},
  {methods:['GET'],pattern:/^\/api\/dashboard\/collections-forecast\/.+$/,page:'business_dashboard'},
  {methods:['GET'],pattern:/^\/api\/dashboard\/business\/analytics$/,page:'business_dashboard'},
  {methods:['GET'],pattern:/^\/api\/dashboard\/personal$/,page:'personal_dashboard'},
  {methods:['GET'],pattern:/^\/api\/dashboard\/personal\/analytics$/,page:'personal_dashboard'},
  {methods:['GET'],pattern:/^\/api\/personal\/statement\.pdf$/,page:'personal_dashboard'},
  {methods:['GET'],pattern:/^\/api\/cash$/,page:'cash'},
  {methods:['POST'],pattern:/^\/api\/cash\/opening$/,page:'cash'},
  {methods:['POST'],pattern:/^\/api\/cash\/funds$/,page:'cash'},
  {methods:['GET'],pattern:/^\/api\/audit$/,page:'audit'},
  {methods:['GET'],pattern:/^\/api\/bounce-reminders$/,page:'notifications'},
  {methods:['PATCH'],pattern:/^\/api\/bounce-reminders\/[a-f0-9-]+\/collect$/,page:'notifications'},
  {methods:['GET'],pattern:/^\/api\/notifications$/,page:'notifications'},
  {methods:['PATCH'],pattern:/^\/api\/notifications\/[a-f0-9-]+\/read$/,page:'notifications'},
  {methods:['GET','POST'],pattern:/^\/api\/admin\/employees$/,page:'admin'},
  {methods:['PATCH'],pattern:/^\/api\/admin\/employees\/[a-f0-9-]+$/,page:'admin'},
];

export function requiredPermission(method:string,path:string):Requirement{
  if(PUBLIC.some(r=>r.method===method&&r.path===path))return {kind:'public'};
  if(AUTHENTICATED.some(r=>r.method===method&&r.path===path))return {kind:'authenticated'};
  for(const route of ROUTES)if(route.methods.includes(method)&&route.pattern.test(path))return route.action?{kind:'gated',page:route.page,action:route.action}:{kind:'gated',page:route.page};
  return {kind:'unknown'};
}

export function isAuthorized(req:{page:PageKey;action?:ActionKey},user:{role:string;allowed_pages:string[];allowed_actions:string[]}):boolean{
  if(user.role==='ADMIN')return true;
  if(req.page==='admin')return false;
  return user.allowed_pages.includes(req.page)&&(!req.action||user.allowed_actions.includes(req.action));
}
