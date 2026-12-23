import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { PAYMENT_LABELS, PaymentMethod } from '../lib/processSale';

interface Receipt {
  version: string; name: string; lot: string; amount: number; method: PaymentMethod;
  receipt: string | null; receiptTotal: number; otherPayments: number; repayment: boolean;
}
const money = (v: number) => Number(v).toLocaleString('es-AR', { style: 'currency', currency: 'ARS' });
const field = 'block w-full rounded border border-slate-300 p-2 bg-white';

export default function CashCorrection({ id, done }: { id: string; done: () => void }) {
  const [open, setOpen] = useState(false);
  const [original, setOriginal] = useState<Receipt | null>(null);
  const [method, setMethod] = useState<PaymentMethod>('efectivo');
  const [amount, setAmount] = useState('');
  const [name, setName] = useState('');
  const [lot, setLot] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState(false);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setError(''); setOriginal(null); setDeleting(false);
    supabase.rpc('sil_correct_cash', { p_id: id }).then(({ data, error }) => {
      if (!active) return;
      if (error || !data) { setError(error?.message || 'No se pudo cargar el cobro.'); return; }
      const r = data as Receipt;
      setOriginal(r); setMethod(r.method); setAmount(String(r.amount)); setName(r.name); setLot(r.lot);
    });
    return () => { active = false; };
  }, [id, open]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!original || busy) return;
    setBusy(true); setError('');
    try {
      const { error } = await supabase.rpc('sil_correct_cash', {
        p_id: id, p_action: deleting ? 'delete' : 'save', p_version: original.version,
        p_amount: deleting ? null : Number(amount), p_method: method, p_name: name, p_lot: lot,
      });
      if (error) setError(error.message);
      else done();
    } catch { setError('No se pudo verificar el resultado. Volvé a abrir el cobro.'); }
    finally { setBusy(false); }
  };
  if (!open) return <button className="rounded-lg bg-slate-800 text-white px-4 py-2" onClick={() => setOpen(true)}>Editar o eliminar cobro</button>;
  const undo = original?.repayment && method === 'cuenta_corriente';
  return <form onSubmit={submit} className="space-y-3 p-4 bg-slate-50 rounded-xl border">
    <h4 className="font-bold">Corregir cobro</h4>
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {!original && !error && <p>Cargando cobro…</p>}
    {original && <>
      {!deleting && <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        <label>Medio de pago<select className={field} value={method} onChange={e => setMethod(e.target.value as PaymentMethod)}>
          {Object.entries(PAYMENT_LABELS).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
        </select></label>
        <label>Monto<input className={field} type="number" min="0.01" max="999999999" step="0.01" required value={amount} onChange={e => setAmount(e.target.value)} /></label>
        <label>Cliente<input className={field} required={method !== 'efectivo' || original.repayment} maxLength={200} value={name} onChange={e => setName(e.target.value)} /></label>
        <label>Lote<input className={field} required={method !== 'efectivo'} maxLength={100} value={lot} onChange={e => setLot(e.target.value)} /></label>
      </fieldset>}
      {original.receipt && <p>Comprobante {original.receipt}. Total actual {money(original.receiptTotal)}.
        {' '}Total corregido {money(Number(original.otherPayments) + (deleting ? 0 : Number(amount)))}.
        {original.otherPayments > 0 && ' El cliente y el lote se aplican al comprobante completo.'}</p>}
      {deleting && <p className="font-semibold text-red-800">¿Eliminar este cobro de {money(original.amount)}?
        {original.repayment ? ' El importe volverá a quedar pendiente.' : original.receipt && !original.otherPayments ? ' Se anulará la venta completa.' : ' Se revertirán los movimientos de este cobro.'}</p>}
      {!deleting && undo && <p>Al pasar este pago de deuda a cuenta corriente se anula el pago y se restituye la deuda original.</p>}
      <div className="flex flex-wrap gap-3">
        <button disabled={busy} className="rounded-lg bg-teal-700 text-white px-4 py-2">{busy ? 'Guardando…' : deleting ? 'Confirmar eliminación' : undo ? 'Anular pago y restituir deuda' : 'Guardar cambios'}</button>
        {!deleting && <button type="button" disabled={busy} className="text-red-700" onClick={() => setDeleting(true)}>Eliminar cobro</button>}
      </div>
    </>}
    <button type="button" disabled={busy} className="underline" onClick={() => setOpen(false)}>Cancelar</button>
  </form>;
}
