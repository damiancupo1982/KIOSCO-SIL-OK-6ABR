import { useRef, useState } from 'react';
import { X, CreditCard } from 'lucide-react';
import { supabase, CourtSession, CourtSessionItem, Professor, Shift } from '../../lib/supabase';
import { PAYMENT_LABELS, PaymentMethod } from '../../lib/processSale';
import { courtLabel, money } from './reservasUtils';

type Props = {
  session: CourtSession;
  items: CourtSessionItem[];
  lessons: CourtSessionItem[];
  professors: Professor[];
  initialProfessor: string;
  shift: Shift;
  onPaid: (number: string) => void;
  onClose: () => void;
};

export default function ClassCheckout({ session, items, lessons, professors, initialProfessor, shift, onPaid, onClose }: Props) {
  const players = session.players;
  const lesson = lessons[0];
  const [professor, setProfessor] = useState(initialProfessor);
  const [methods, setMethods] = useState<PaymentMethod[]>(() => players.map(() => 'efectivo'));
  const [owners, setOwners] = useState<Record<string, number>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const extras = items.filter(item => !lessons.includes(item)).flatMap(item =>
    Array.from({ length: item.quantity }, (_, i) => {
      const key = item.id + ':' + i;
      return { key, item, owner: owners[key] ?? -1, label: item.product_name + (item.quantity > 1 ? ' · ' + (i + 1) + '/' + item.quantity : '') };
    }));
  const fee = Number(lesson?.price || 0);
  const total = fee * players.length + extras.reduce((s, e) => s + Number(e.item.price), 0);
  const bills = players.map((p, i) => {
    const mine = extras.filter(e => e.owner === i);
    return { ...p, method: methods[i], mine, amount: fee + mine.reduce((s, e) => s + Number(e.item.price), 0) };
  });
  const size = lesson?.product_name.trim().match(/^clase\s*x([1-4])$/i);
  const issue = !lesson ? 'Agregá la tarifa de clase antes de cobrar.'
    : lessons.length !== 1 ? 'Dejá una sola tarifa de clase para el grupo.'
    : !players.length || players.length > (session.event_type === 'clase' ? 50 : 4) ? 'Revisá los jugadores de la cancha.'
    : size && Number(size[1]) !== players.length ? 'La tarifa elegida no corresponde a los ' + players.length + ' jugadores. Revisá la clase.'
    : ![1,players.length].includes(lesson.quantity) ? 'Retirá la clase y agregala una sola vez para el grupo.'
    : fee <= 0 ? 'Ingresá el precio individual de la clase.'
    : !professors.some(p => p.id === professor) ? 'Seleccioná un profesor activo.'
    : extras.some(e => e.owner < 0) ? 'Asigná cada consumo a un jugador.'
    : bills.some(p => !p.name?.trim() || (p.method !== 'efectivo' && (!p.lot?.trim() || /^0+$/.test(p.lot.trim())))) ? 'Revisá los nombres y lotes. Para pagos que no sean en efectivo se necesita un lote válido.'
    : '';
  async function confirm() {
    if (issue || sending.current) return;
    const detail = bills.map(p => p.name + (p.lot ? ' · Lote ' + p.lot : '') + ' · ' + PAYMENT_LABELS[p.method] + ' · ' + money(p.amount));
    if (!window.confirm(['¿Confirmar estos cobros y cerrar la cancha?', ...detail, 'Total ' + money(total)].join('\n'))) return;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      const { data, error: err } = await supabase.rpc('sil_charge_class', {
        p_session: session.id, p_shift: shift.id, p_players: players,
        p_professor: professor, p_methods: methods,
        p_items: items.map(({ id, product_id, price, quantity }) => ({
          id, product_id, price, quantity, is_class: id === lesson.id, owners: extras.filter(x => x.item.id === id).map(x => x.owner),
        })),
      });
      if (err) throw new Error(err.message);
      onPaid(data.numbers.join(', '));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Revisá el historial antes de reintentar.');
    } finally { sending.current = false; setBusy(false); }
  }
  const select = 'w-full rounded-lg border border-slate-300 bg-white p-2 text-sm text-slate-900';
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3">
    <section role="dialog" aria-label="Cobrar clase por jugador" className="flex max-h-[94vh] w-full max-w-2xl flex-col rounded-2xl bg-white shadow-xl">
      <header className="flex items-center justify-between border-b p-4">
        <div><h3 className="text-lg font-bold text-slate-900">Cobrar clase por jugador</h3>
        <p className="text-sm text-slate-600">{courtLabel(session.court)} · Turno #{session.session_number}</p></div>
        <button disabled={busy} onClick={onClose} aria-label="Volver a la cancha"><X /></button>
      </header>
      <div className="overflow-y-auto p-4"><fieldset disabled={busy} className="space-y-4">
        {lesson && <div className="rounded-xl bg-teal-50 p-3 text-teal-900">
          <strong>{lesson.product_name} · {money(fee)} por jugador</strong>
          <p className="text-sm">{players.length} jugadores · {money(fee * players.length)} en clases</p>
          <label className="mt-2 block text-sm">Profesor<select className={select} value={professor} onChange={e => setProfessor(e.target.value)}>
            <option value="">Seleccionar profesor</option>{professors.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select></label>
        </div>}
        {extras.length > 0 && <div className="space-y-2"><h4 className="font-bold">¿Quién paga cada consumo?</h4>
          {extras.map(e => <label key={e.key} className="grid gap-2 text-sm sm:grid-cols-2 sm:items-center">
            <span>{e.label} · {money(Number(e.item.price))}</span>
            <select className={select} value={e.owner} onChange={ev => setOwners({...owners, [e.key]:Number(ev.target.value)})}>
              <option value={-1}>Elegir jugador</option>{players.map((p,i) => <option key={i} value={i}>{p.name} {p.lot && '· Lote ' + p.lot}</option>)}
            </select>
          </label>)}
        </div>}
        <h4 className="font-bold">Comprobantes individuales</h4>
        {bills.map((p,i) => <div key={i} className="grid gap-2 rounded-xl border p-3 sm:grid-cols-[1fr_10rem_7rem] sm:items-center">
          <div><strong>{p.name}</strong><p className="text-sm text-slate-600">{p.lot ? 'Lote ' + p.lot : 'Sin lote'}</p>
          <p className="text-xs text-slate-600">{[lesson?.product_name,...p.mine.map(x => x.label)].join(' + ')}</p></div>
          <select className={select} aria-label={'Pago de ' + p.name} value={p.method} onChange={e => setMethods(methods.map((m,j) => i === j ? e.target.value as PaymentMethod : m))}>
            {Object.entries(PAYMENT_LABELS).map(([id,label]) => <option key={id} value={id}>{label}</option>)}
          </select><strong className="text-right text-teal-800">{money(p.amount)}</strong>
        </div>)}
      </fieldset></div>
      <footer className="space-y-2 border-t p-4">
        {issue && <p className="text-sm text-amber-800">{issue}</p>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <strong className="text-lg">Total {money(total)}</strong>
          <button disabled={busy || !!issue} onClick={confirm} className="flex items-center gap-2 rounded-xl bg-teal-700 px-4 py-3 font-bold text-white disabled:opacity-50">
            <CreditCard size={18}/>{busy ? 'Registrando…' : 'Confirmar y cerrar cancha'}
          </button>
        </div>
      </footer>
    </section>
  </div>;
}
