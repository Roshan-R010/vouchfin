export const ROLES=['OWNER','ADMIN','EMPLOYEE'] as const;
export type Role=typeof ROLES[number];
const RANK:Record<string,number>={OWNER:3,ADMIN:2,EMPLOYEE:1};
export const roleRank=(role:string)=>RANK[role]||0;
export const isOwner=(role:string)=>role==='OWNER';
export const isAdminOrOwner=(role:string)=>role==='OWNER'||role==='ADMIN';
