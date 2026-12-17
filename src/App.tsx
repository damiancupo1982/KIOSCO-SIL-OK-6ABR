import { useState, useRef, useEffect } from 'react';
import Dashboard from './components/Dashboard';

import { callSil, Operator } from './lib/access';
import { LogIn, Store } from 'lucide-react';

import { setOwnerSession, hasOwnerSession } from './lib/supabase';
export default function App() {
 const [user,setUser]=useState<Operator|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const [opening,setOpening]=useState(''),[loading,setLoading]=useState(true);
 const [modal,show]=useState(false),[ownerMessage,message]=useState('');
 const [elevated,elevate]=useState(false);
 const switching=useRef(false);
 const seq=useRef(0);
 const refresh=async()=>{
   if(switching.current)return;
   const n=++seq.current;
   try{
    let current=hasOwnerSession()||sessionStorage.getItem('sil.session')?await callSil('sil_context'):null;
    if(n!==seq.current)return;
    if(!current&&hasOwnerSession()){
      setOwnerSession(null);elevate(false);setUser(null);setOpening('');
      current=sessionStorage.getItem('sil.session')?await callSil('sil_context'):null;
      if(n!==seq.current)return;
    }
    if(!current)sessionStorage.removeItem('sil.session');
    setUser(old=>JSON.stringify(old)===JSON.stringify(current)?old:current);
    setError('');
   }catch(e){if(n===seq.current)setError('No se pudo verificar la sesión. Revisá tu conexión.')}
   finally{if(n===seq.current)setLoading(false)}
 };
 useEffect(()=>{
   refresh();
   const timer=setInterval(()=>{if(hasOwnerSession()||sessionStorage.getItem('sil.session'))refresh()},10000);
   window.addEventListener('focus',refresh);
   return ()=>{clearInterval(timer);window.removeEventListener('focus',refresh)};
 },[]);
 const leaveOwner=async()=>{
   if(switching.current)return;
   switching.current=true;++seq.current;setLoading(true);setUser(null);setOpening('');
   try{await callSil('sil_logout')}catch{ /* local access is always cleared */ }
   finally{setOwnerSession(null);elevate(false);switching.current=false;await refresh()}
 };
 const logout=async()=>{
   ++seq.current;
   const pending=callSil('sil_logout').catch(()=>null);
   sessionStorage.removeItem('sil.session');setUser(null);setOpening('');setError('');await pending;
 };
 const run=async(fn:()=>Promise<void>)=>{
   if(busy)return;setBusy(true);setError('');
   try{await fn()}catch(e){const msg=e instanceof Error?e.message:'No se pudo completar la operación';if(user)alert(msg);else setError(msg)}
   finally{setBusy(false)}
 };
 const shiftAction=(action:string,amount:number)=>run(async()=>{
   if(!Number.isFinite(amount)||amount<0)throw Error('Importe inválido');
   await callSil('sil_shift',{action,amount,expected:user?.shift?.id??null});setOpening('');await refresh();
 });
 if(loading)return <div className="p-12 text-center">Verificando sesión…</div>;
 const enter=()=>{message('');show(true)};
 const prompt=modal&&<div className="fixed inset-0 z-[100] bg-slate-950/60 flex items-center justify-center p-4">
 <form role="dialog" aria-modal="true" aria-label="Superadministrador" className="rounded-2xl p-6 bg-white w-full max-w-sm space-y-4 shadow-xl" onSubmit={async e=>{
   e.preventDefault();if(switching.current||busy)return;
   const pin=String(new FormData(e.currentTarget).get('pin')||'');e.currentTarget.reset();
   setBusy(true);switching.current=true;++seq.current;message('');
   try{
    const token=await callSil('sil_login',{login:null,pass:pin});
    if(!token){message('Clave incorrecta o acceso bloqueado. Tras cinco intentos esperá 15 minutos.');return}
    setOwnerSession(token);
    const account=await callSil('sil_context');
    if(!account?.admin)throw Error();
    setUser(account);elevate(true);setError('');setOpening('');show(false);
   }catch{setOwnerSession(null);message('No se pudo verificar el acceso. Intentá nuevamente.')}
   finally{switching.current=false;setBusy(false)}
 }}>
 <h2 className="text-xl font-bold text-slate-900">Superadministrador</h2>
 <p className="text-sm text-slate-600">Acceso completo en esta pestaña. El turno de la oficina sigue igual.</p>
 <label className="block font-medium">Clave<input autoFocus required type="password" autoComplete="off" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} name="pin" className="block mt-2 p-3 w-full rounded-xl border"/></label>
 {ownerMessage&&<p role="alert" className="text-sm text-red-700">{ownerMessage}</p>}
 <div className="flex justify-end gap-4"><button type="button" disabled={busy} onClick={()=>show(false)}>Cancelar</button>
 <button disabled={busy} className="rounded-xl px-4 py-2 bg-teal-700 text-white">{busy?'Verificando…':'Acceder'}</button></div>
 </form></div>;
 if(!user)return <main className="min-h-screen bg-slate-900 flex items-center justify-center p-4">
 <form className="bg-white rounded-2xl p-8 space-y-5 max-w-md w-full shadow-xl" onSubmit={e=>{
   e.preventDefault();const data=new FormData(e.currentTarget);
   run(async()=>{const token=await callSil('sil_login',{login:data.get('login'),pass:data.get('pass')});
   if(!token)throw Error('Revisá usuario y contraseña. Si hubo muchos intentos, esperá cinco minutos.');
   sessionStorage.setItem('sil.session',token);await refresh()});
 }}>
 <Store className="text-teal-600" size={36}/><h1 className="font-bold text-2xl">Villanueva Pádel · SIL</h1>
 <p className="text-slate-600">Ingresá con tu usuario. El turno se comparte con la oficina.</p>
 <label className="block">Usuario<input required name="login" autoComplete="username" className="block w-full border rounded-xl p-3 mt-1"/></label>
 <label className="block">Contraseña<input required name="pass" type="password" autoComplete="current-password" className="block w-full border rounded-xl p-3 mt-1"/></label>
 {error&&<p role="alert" className="text-red-700">{error}</p>}
 <button disabled={busy} className="w-full bg-teal-700 rounded-xl p-3 text-white font-bold flex justify-center gap-2"><LogIn/>{busy?'Verificando…':'Ingresar'}</button>
 <button type="button" disabled={busy} onClick={enter} className="block w-full text-center text-sm text-slate-500 hover:text-teal-800 hover:underline">ingreso como super admin</button>
 </form>{prompt}</main>;
 return <>
 {error&&<p className="p-3 bg-amber-100">{error}</p>}
 {!user.shift&&user.modules.includes('caja')&&<form className="bg-slate-800 text-white p-3 flex flex-wrap gap-3 items-center justify-center" onSubmit={e=>{e.preventDefault();shiftAction('open',Number(opening))}}>
 <span>Sin turno abierto</span><input required type="number" min="0" step="0.01" placeholder="Efectivo inicial" value={opening} onChange={e=>setOpening(e.target.value)} className="p-2 rounded text-slate-900"/>
 <button disabled={busy} className="bg-teal-700 px-4 py-2 rounded-lg">Abrir turno</button></form>}
 {prompt}
 <Dashboard key={user.id+String(elevated)} elevated={elevated} enter={enter} leaveOwner={leaveOwner} operator={user} logout={logout} refresh={refresh} shift={user.shift} onCloseShift={value=>shiftAction('close',value)}/>
 </>;
}