import type { CustomerAccount, CurrentAccountTransaction } from './supabase';

export type LotMember = { id:string; lot_number:string; first_name:string; last_name:string; category:string; carnet_status?:string };
export type GroupTransaction = CurrentAccountTransaction & { group_balance: number | null };
export type AccountGroup = {
  id:string; lotKey:string|null; customer_name:string; customer_lot:string; total_debt:number;
  accounts:CustomerAccount[]; names:string[]; transactions:GroupTransaction[]; historyMatches:boolean;
};

export const lotKey = (value: string | null | undefined) => {
  const v=(value??'').trim();
  return /^\d+$/.test(v) && !/^0+$/.test(v) ? v.replace(/^0+/, '') : null;
};
const normalize = (s:string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase();
export const transactionPerson = (tx:CurrentAccountTransaction) => tx.original_customer_name?.trim() || tx.customer_name?.trim() || 'Sin identificar';
export const transactionNote = (tx:CurrentAccountTransaction) => (tx.type==='cargo'?'Compró: ':'Imputado a: ')+transactionPerson(tx)+(tx.description?' · '+tx.description:'');

export function groupAccounts(accounts:CustomerAccount[], transactions:CurrentAccountTransaction[], members:LotMember[]):AccountGroup[] {
  const groups=new Map<string,AccountGroup>();
  const accountGroups=new Map<string,AccountGroup>();
  const memberMap=new Map<string,LotMember[]>();
  for (const m of members) {
    const key=lotKey(m.lot_number); if(!key)continue;
    if(!memberMap.has(key))memberMap.set(key,[]);
    memberMap.get(key)!.push(m);
  }
  for (const a of accounts) {
    const key=lotKey(a.customer_lot);
    const id=key?'lot:'+key:'account:'+a.id;
    let group=groups.get(id);
    if(!group){
      group={id,lotKey:key,customer_name:a.customer_name,customer_lot:key??a.customer_lot,total_debt:0,accounts:[],names:[],transactions:[],historyMatches:true};
      groups.set(id,group);
    }
    group.accounts.push(a);group.total_debt+=Number(a.total_debt);group.names.push(a.customer_name);accountGroups.set(a.id,group);
  }
  for(const tx of transactions){
    const group=accountGroups.get(tx.customer_account_id);if(!group)continue;
    group.transactions.push({...tx,group_balance:null});
    group.names.push(transactionPerson(tx),tx.customer_name);
  }
  for(const group of groups.values()){
    group.total_debt=Math.round(group.total_debt*100)/100;
    group.accounts.sort((a,b)=>a.customer_name.localeCompare(b.customer_name,'es'));
    const residents=group.lotKey?memberMap.get(group.lotKey)??[]:[];
    const fullName=(m:LotMember)=>[m.first_name,m.last_name].filter(Boolean).join(' ').trim();
    const titular=residents.filter(m=>m.category==='titular').sort((a,b)=>Number(b.carnet_status==='activo')-Number(a.carnet_status==='activo')||fullName(a).localeCompare(fullName(b),'es'))[0];
    group.customer_name=titular?fullName(titular):group.accounts[0].customer_name;
    group.names=[...new Set([group.customer_name,...group.names,...residents.map(fullName)].filter(Boolean))];
    group.transactions.sort((a,b)=>a.created_at.localeCompare(b.created_at)||a.id.localeCompare(b.id));
    let balance=0;
    for(const tx of group.transactions){
      balance+=Math.round(Number(tx.amount)*100)*(tx.type==='cargo'?1:-1);
      tx.group_balance=balance/100;
    }
    group.historyMatches=Math.abs(balance/100-group.total_debt)<0.005;
    if(!group.historyMatches)group.transactions.forEach(tx=>tx.group_balance=null);
    group.transactions.reverse();
  }
  return [...groups.values()];
}

export function matchesAccountGroup(group:AccountGroup, search:string) {
  const q=normalize(search); if(!q)return true;
  if(/^\d+$/.test(q)){
    const key=lotKey(q);
    return key ? group.lotKey===key : group.customer_lot.trim()===q;
  }
  const terms=q.split(/\s+/);
  return [group.customer_lot,...group.names].some(name=>terms.every(t=>normalize(name??'').includes(t)));
}
