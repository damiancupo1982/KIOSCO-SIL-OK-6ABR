import { useRef, useState } from 'react';
import { Loader2, PlayCircle, Plus, Save, Trash2, Users, X } from 'lucide-react';
import { supabase, CourtPlayer, CourtReservation, CourtSession } from '../../lib/supabase';
import LotPersonInput from './LotPersonInput';
import { courtLabel, formatTime, money, rpcErrorMessage } from './reservasUtils';

interface OpenCourtModalProps {
  court: number;
  reservation?: CourtReservation;
  session?: CourtSession;
  userName: string;
  onClose: () => void;
  onDone: (sessionId: string) => void;
}

const emptyPlayer = (): CourtPlayer => ({ lot: '', name: '', socio_id: null, is_socio: false });

export default function OpenCourtModal({ court, reservation, session, userName, onClose, onDone }: OpenCourtModalProps) {
  const [manual, setManual] = useState(false);
  const activeReservation = manual ? undefined : reservation;
  const isClass = (session?.event_type ?? activeReservation?.event_type) === 'clase';
  const linked = !!(activeReservation || session?.reservation_id || isClass);
  const maxPlayers = isClass ? 50 : 4;
  const [players, setPlayers] = useState<CourtPlayer[]>(() => {
    if (session) return isClass ? (session.players.length ? session.players.map(p=>({...p})) : [emptyPlayer()]) : [0,1,2,3].map(i=>session.players[i] ?? emptyPlayer());
    if (reservation?.event_type === 'clase') {
      return reservation.scheduled_players?.length
        ? reservation.scheduled_players.map(p=>({...p}))
        : [{...emptyPlayer(), name:reservation.student || ''}];
    }
    return [reservation ? {...emptyPlayer(), lot:reservation.titular_lot || '', name:reservation.titular_name || ''} : emptyPlayer(), emptyPlayer(), emptyPlayer(), emptyPlayer()];
  });
  const [rowIds, setRowIds] = useState(() => players.map((_,i)=>i));
  const rowId = useRef(100);
  const addPlayer = () => {
    if (players.length>=maxPlayers) return;
    setPlayers(prev=>[...prev,emptyPlayer()]);
    setRowIds(prev=>[...prev,rowId.current++]);
  };
  const clearReservation = () => {
    setManual(true);
    setPlayers(Array.from({length:4}, emptyPlayer));
    setRowIds(Array.from({length:4}, () => rowId.current++));
    setError('');
  };
  const removePlayer = (i:number) => {
    const remaining = players.filter((_,j)=>i!==j);
    if (!session && activeReservation && !remaining.some(p => p.name.trim() || p.lot.trim())) {
      clearReservation();
      return;
    }
    if (players.length===1) { setPlayers([emptyPlayer()]); return; }
    setPlayers(remaining);
    setRowIds(prev=>prev.filter((_,j)=>i!==j));
  };
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const updatePlayer = (index: number, player: CourtPlayer) =>
    setPlayers((prev) => prev.map((p, i) => (i === index ? player : p)));

  const handleOpen = async () => {
    setError('');
    if (!players.some(p=>p.name.trim())) return setError('Cargá al menos un jugador.');
    const incomplete = players.findIndex((p) => p.lot.trim() && !p.name.trim());
    if (incomplete >= 0) return setError(`Complete el nombre del Jugador ${incomplete + 1} o borre su lote.`);

    const filled = players
      .filter((p) => p.name.trim())
      .map((p) => ({ ...p, lot: p.lot.trim(), name: p.name.trim() }));
    const titular = filled[0];
    const missingLot = filled.find(p=>!p.lot);
    if (linked && missingLot) return setError(`Falta el número de lote / EXT de ${missingLot.name}. Completalo para abrir la cancha.`);

    setSaving(true);
    const titularFields = {
      p_players: filled,
      p_titular_name: titular.name.trim(),
      p_titular_lot: titular.lot.trim(),
      p_titular_socio_id: titular.is_socio ? titular.socio_id : null,
    };

    if (session) {
      const { error: rpcError } = await supabase.rpc('update_court_session_players', {
        p_session_id: session.id,
        ...titularFields,
      });
      setSaving(false);
      if (rpcError) return setError(rpcErrorMessage(rpcError.message));
      onDone(session.id);
      return;
    }

    const { data, error: rpcError } = await supabase.rpc('open_court_session', {
      p_court: court,
      p_reservation_id: activeReservation?.id ?? null,
      ...titularFields,
      ...(manual && reservation ? {p_skip_reservation_id: reservation.id} : {p_professor_id: activeReservation?.professor_id ?? null}),
      p_user: userName,
    });
    setSaving(false);
    if (rpcError || !data) return setError(rpcErrorMessage(rpcError?.message));
    onDone(data as string);
  };

  return (
    <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-emerald-100 text-emerald-700">
              {session ? <Users size={20} /> : <PlayCircle size={20} />}
            </div>
            <div>
              <h3 className="text-lg font-bold text-slate-800">
                {session ? `Jugadores - ${courtLabel(court)}` : `Abrir ${courtLabel(court)}`}
              </h3>
              <p className="text-xs text-slate-500">{isClass ? 'Clase grupal · Agregá o quitá jugadores.' : 'Hasta 4 jugadores.'} El primer jugador es el titular.</p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-slate-100 text-slate-500">
            <X size={20} />
          </button>
        </div>

        <div className="p-6 space-y-3 overflow-y-auto">
          {activeReservation && <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
            <strong>{isClass ? 'Clase agendada' : 'Reserva agendada'} · {formatTime(activeReservation.start_time)} a {formatTime(activeReservation.end_time)}</strong>
            {isClass && activeReservation.professor && <p>Profesor: {activeReservation.professor}</p>}
            {isClass && activeReservation.class_amount != null && <p>Importe acordado en Agenda: {money(activeReservation.class_amount)}</p>}
            <p className="text-xs mt-1">Los jugadores están precargados. Revisá los datos y completá los lotes faltantes.</p>
            {!session && <button type="button" disabled={saving} onClick={clearReservation} className="mt-2 px-3 py-1.5 rounded-lg bg-white border border-emerald-300 font-semibold text-sm text-emerald-900 hover:bg-emerald-100">Abrir sin esta reserva</button>}
          </div>}
          {manual && reservation && <p className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">Apertura manual. La reserva original sigue en Agenda y no se vinculará a este turno.</p>}
          <fieldset disabled={saving} className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {players.map((p, i) => (
              <div className="relative" key={rowIds[i]}>
                <LotPersonInput label={i === 0 ? 'Jugador 1 - Titular' : `Jugador ${i + 1}`}
                  value={p} onChange={(player) => updatePlayer(i, player)} highlight={i === 0} allowManualName={linked}/>
                {(linked || isClass) && <button type="button" aria-label={`Quitar jugador ${i+1}`} title="Quitar jugador"
                  onClick={()=>removePlayer(i)} className="absolute top-1.5 right-1.5 p-1.5 bg-white rounded-lg text-red-600 hover:bg-red-50"><Trash2 size={15}/></button>}
              </div>
            ))}
            {players.length < maxPlayers && <button type="button" onClick={addPlayer}
              className="col-span-full flex items-center justify-center gap-2 border-2 border-emerald-200 text-emerald-700 rounded-xl py-2.5 font-semibold"><Plus size={17}/> Agregar jugador</button>}
          </fieldset>
        </div>

        <div className="px-6 py-4 border-t border-slate-100 space-y-3">
          {error && (
            <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl px-4 py-3 text-sm font-medium">{error}</div>
          )}
          <button
            onClick={handleOpen}
            disabled={saving}
            className="w-full flex items-center justify-center gap-2 py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white font-bold shadow-lg transition-colors"
          >
            {saving ? <Loader2 size={20} className="animate-spin" /> : session ? <Save size={20} /> : <PlayCircle size={20} />}
            {session ? 'GUARDAR JUGADORES' : 'ABRIR CANCHA'}
          </button>
        </div>
      </div>
    </div>
  );
}
