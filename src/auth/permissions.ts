import { isAdminOrOwner } from './roles.ts';

/** Single source of truth for the Employees page switches and for server-side key validation. */
export type PermissionGroup={id:string;label:string;description:string;sensitive?:boolean;pages:{key:PageKey;label:string}[];actions:{key:ActionKey;label:string}[]};
export type PageKey='business_dashboard'|'personal_dashboard'|'loans'|'receipts'|'cheques'|'distributions'|'parties'|'documents'|'cash'|'notifications'|'audit'|'employees';
export type ActionKey='delete_account'|'delete_party'|'reverse_receipt'|'confirm_cheque_result'|'record_distribution'|'delete_document'|'edit_finalized_records';
export type Requirement={kind:'public'}|{kind:'authenticated'}|{kind:'gated';page:PageKey;action?:ActionKey}|{kind:'owner_admin'}|{kind:'unknown'};

export const PERMISSION_GROUPS:PermissionGroup[]=[
  {id:'loans',label:'Loans',description:'View, add and edit loans and their documents',pages:[{key:'loans',label:'Loans'},{key:'documents',label:'Loan documents'}],actions:[{key:'delete_account',label:'Delete loans'},{key:'delete_document',label:'Delete documents'}]},
  {id:'borrowers',label:'Borrowers',description:'Borrower, partner and manager directory',pages:[{key:'parties',label:'Directory'}],actions:[{key:'delete_party',label:'Delete directory records'}]},
  {id:'cheques',label:'Cheques',description:'Cheque worklists and bank results',pages:[{key:'cheques',label:'Cheque schedule'}],actions:[{key:'confirm_cheque_result',label:'Confirm Passed / Bounced'}]},
  {id:'dashboards',label:'Dashboards',description:'Business and personal dashboards, reminders',pages:[{key:'business_dashboard',label:'Business dashboard'},{key:'personal_dashboard',label:'Personal dashboard'},{key:'notifications',label:'Reminders'}],actions:[]},
  {id:'finance',label:'Finance',description:'Payments, cash and investor payouts',pages:[{key:'receipts',label:'Record payments'},{key:'cash',label:'Cash'},{key:'distributions',label:'Investor payouts'}],actions:[{key:'record_distribution',label:'Record investor payouts'}]},
  {id:'reports',label:'Reports',description:'Activity log',pages:[{key:'audit',label:'Activity log'}],actions:[]},
  {id:'employees',label:'Employee Management',description:'Add and manage Employees (never Admins or the Owner)',pages:[{key:'employees',label:'Employees page'}],actions:[]},
  {id:'sensitive',label:'Sensitive actions',description:'Correct or undo finalized financial records',sensitive:true,pages:[],actions:[{key:'reverse_receipt',label:'Reverse payments'},{key:'edit_finalized_records',label:'Edit loans with confirmed payments or cheque results'}]},
];
export const ALL_PAGE_KEYS:string[]=PERMISSION_GROUPS.flatMap(g=>g.pages.map(p=>p.key));
export const ALL_ACTION_KEYS:string[]=PERMISSION_GROUPS.flatMap(g=>g.actions.map(a=>a.key));

const PUBLIC=[{method:'GET',path:'/api/me'},{method:'POST',path:'/api/setup'},{method:'POST',path:'/api/login'},{method:'POST',path:'/api/auth/google'}];
const AUTHENTICATED=[{method:'POST',path:'/api/logout'},{method:'GET',path:'/api/settings'}];
// Owner and Admins only, whatever pages an Employee has.
const OWNER_ADMIN=[{method:'PUT',path:'/api/settings'}];

const ROUTES:{methods:string[];pattern:RegExp;page:PageKey;action?:ActionKey}[]=[
  {methods:['GET'],pattern:/^\/api\/external-managers$/,page:'loans'},
  {methods:['POST'],pattern:/^\/api\/schedule\/preview$/,page:'loans'},
  {methods:['GET'],pattern:/^\/api\/parties\/[a-f0-9-]+\/profile$/,page:'parties'},
  {methods:['GET'],pattern:/^\/api\/parties\/[a-f0-9-]+\/loans$/,page:'parties'},
  {methods:['GET','PATCH'],pattern:/^\/api\/parties\/[a-f0-9-]+$/,page:'parties'},
  {methods:['DELETE'],pattern:/^\/api\/parties\/[a-f0-9-]+$/,page:'parties',action:'delete_party'},
  {methods:['GET','POST'],pattern:/^\/api\/parties$/,page:'parties'},
  {methods:['GET','POST'],pattern:/^\/api\/accounts$/,page:'loans'},
  {methods:['GET','PATCH','PUT'],pattern:/^\/api\/accounts\/[a-f0-9-]+$/,page:'loans'},
  {methods:['DELETE'],pattern:/^\/api\/accounts\/[a-f0-9-]+$/,page:'loans',action:'delete_account'},
  {methods:['POST'],pattern:/^\/api\/accounts\/[a-f0-9-]+\/fund$/,page:'loans'},
  {methods:['POST','PATCH'],pattern:/^\/api\/accounts\/[a-f0-9-]+\/status$/,page:'loans'},
  {methods:['GET'],pattern:/^\/api\/accounts\/list\.pdf$/,page:'loans'},
  {methods:['GET'],pattern:/^\/api\/accounts\/list\.pdf$/,page:'loans'},
  {methods:['GET'],pattern:/^\/api\/accounts\/[a-f0-9-]+\/schedule\.pdf$/,page:'loans'},
  {methods:['GET'],pattern:/^\/api\/cheques$/,page:'cheques'},
  {methods:['GET'],pattern:/^\/api\/cheques\/today\.pdf$/,page:'cheques'},
  {methods:['GET'],pattern:/^\/api\/cheques\/expected(\.pdf)?$/,page:'cheques'},
  {methods:['GET'],pattern:/^\/api\/cheques\/pending-through(\.pdf)?$/,page:'cheques'},
  {methods:['POST'],pattern:/^\/api\/cheques\/[a-f0-9-]+\/result$/,page:'cheques',action:'confirm_cheque_result'},
  {methods:['POST'],pattern:/^\/api\/cheques\/results$/,page:'cheques',action:'confirm_cheque_result'},
  {methods:['POST'],pattern:/^\/api\/cheques\/[a-f0-9-]+\/(redeposit|remove)$/,page:'cheques',action:'confirm_cheque_result'},
  {methods:['POST'],pattern:/^\/api\/accounts\/[a-f0-9-]+\/close$/,page:'receipts',action:'confirm_cheque_result'},
  {methods:['POST'],pattern:/^\/api\/cheques\/[a-f0-9-]+\/reset$/,page:'cheques',action:'edit_finalized_records'},
  {methods:['POST'],pattern:/^\/api\/installments\/[a-f0-9-]+\/date$/,page:'loans'},
  {methods:['POST'],pattern:/^\/api\/installments\/[a-f0-9-]+\/decision$/,page:'receipts'},
  {methods:['POST'],pattern:/^\/api\/installments\/[a-f0-9-]+\/undo-passed$/,page:'receipts',action:'edit_finalized_records'},
  {methods:['POST'],pattern:/^\/api\/installments\/[a-f0-9-]+\/received-date$/,page:'receipts',action:'edit_finalized_records'},
  {methods:['POST'],pattern:/^\/api\/installments\/[a-f0-9-]+\/part-payments$/,page:'receipts'},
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
  {methods:['GET'],pattern:/^\/api\/dashboard\/personal\/outstanding(\.pdf)?$/,page:'personal_dashboard'},
  {methods:['GET'],pattern:/^\/api\/personal\/statement\.pdf$/,page:'personal_dashboard'},
  {methods:['GET'],pattern:/^\/api\/cash$/,page:'cash'},
  {methods:['POST'],pattern:/^\/api\/cash\/opening$/,page:'cash'},
  {methods:['POST'],pattern:/^\/api\/cash\/funds$/,page:'cash'},
  {methods:['GET'],pattern:/^\/api\/audit$/,page:'audit'},
  {methods:['GET'],pattern:/^\/api\/bounce-reminders$/,page:'notifications'},
  {methods:['PATCH'],pattern:/^\/api\/bounce-reminders\/[a-f0-9-]+\/seen$/,page:'notifications'},
  {methods:['GET'],pattern:/^\/api\/notifications$/,page:'notifications'},
  {methods:['PATCH'],pattern:/^\/api\/notifications\/[a-f0-9-]+\/read$/,page:'notifications'},
  {methods:['GET','POST'],pattern:/^\/api\/admin\/employees$/,page:'employees'},
  {methods:['PATCH'],pattern:/^\/api\/admin\/employees\/[a-f0-9-]+$/,page:'employees'},
];

export function requiredPermission(method:string,path:string):Requirement{
  if(PUBLIC.some(r=>r.method===method&&r.path===path))return {kind:'public'};
  if(AUTHENTICATED.some(r=>r.method===method&&r.path===path))return {kind:'authenticated'};
  if(OWNER_ADMIN.some(r=>r.method===method&&r.path===path))return {kind:'owner_admin'};
  for(const route of ROUTES)if(route.methods.includes(method)&&route.pattern.test(path))return route.action?{kind:'gated',page:route.page,action:route.action}:{kind:'gated',page:route.page};
  return {kind:'unknown'};
}

export function isAuthorized(req:{page:PageKey;action?:ActionKey},user:{role:string;allowed_pages:string[];allowed_actions:string[]}):boolean{
  if(isAdminOrOwner(user.role))return true;
  return user.allowed_pages.includes(req.page)&&(!req.action||user.allowed_actions.includes(req.action));
}
