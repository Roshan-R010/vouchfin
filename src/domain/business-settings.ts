// Business settings (one row per database): the business name and which loan types Add Loan offers.
// Pure: validation and the shape the API returns. Switching a type off never touches existing loans.
export type LoanTypes={solo:boolean;joint:boolean;through:boolean};
export type BusinessSettings={configured:boolean;businessName:string;loanTypes:LoanTypes};

export const DEFAULT_LOAN_TYPES:LoanTypes=Object.freeze({solo:true,joint:true,through:true}) as LoanTypes;
export const BUSINESS_NAME_MAX=80;

const bad=(message:string):never=>{throw Object.assign(new Error(message),{status:400});};

export function parseBusinessSettings(data:any):{businessName:string;loanTypes:LoanTypes}{
  const raw=data?.businessName;
  const businessName=typeof raw==='string'?raw.trim():'';
  if(!businessName)bad('Enter the business name.');
  if(businessName.length>BUSINESS_NAME_MAX)bad(`Keep the business name within ${BUSINESS_NAME_MAX} characters.`);
  const given=data?.loanTypes;
  const loanTypes:LoanTypes=given&&typeof given==='object'?{solo:given.solo===true,joint:given.joint===true,through:given.through===true}:{...DEFAULT_LOAN_TYPES};
  if(!loanTypes.solo&&!loanTypes.joint&&!loanTypes.through)bad('Keep at least one loan type switched on.');
  return {businessName,loanTypes};
}

export function settingsView(row:{business_name:string;solo_enabled:boolean;joint_enabled:boolean;through_enabled:boolean}|undefined|null):BusinessSettings{
  if(!row)return {configured:false,businessName:'',loanTypes:{...DEFAULT_LOAN_TYPES}};
  return {configured:true,businessName:row.business_name,loanTypes:{solo:!!row.solo_enabled,joint:!!row.joint_enabled,through:!!row.through_enabled}};
}
