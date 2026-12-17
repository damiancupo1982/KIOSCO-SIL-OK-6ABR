import { useEffect, useState } from 'react';
import { Download, Printer, Share2 } from 'lucide-react';
import { supabase, ProfessorSettlement, ProfessorSettlementPayment } from '../../lib/supabase';
import { createSettlementPdf, ReportDocument } from './settlementPdf';

type SettlementItem = {
  id: string;
  gross_amount: number;
  commission_rate: number;
  commission_amount: number;
  lesson: {
    class_date: string;
    class_time: string | null;
    professor_name: string;
    product_name: string;
    quantity: number;
    gross_amount: number;
    collected_amount: number;
    sale_number: string;
    court: number | null;
    collection_status: string;
    sale: { customer_name: string | null } | null;
    session: { titular_name: string | null } | null;
  } | null;
};

type HistorySettlement = ProfessorSettlement & { payments: ProfessorSettlementPayment[] };

const money = (amount: number) => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(amount);
const date = (value?: string) => value ? value.split('-').reverse().join('/') : '—';
const customer = (lesson: SettlementItem['lesson']) =>
  lesson?.sale?.customer_name?.trim() || lesson?.session?.titular_name?.trim() || 'Sin cliente registrado';
const statuses: Record<string, string> = { pagada: 'Cobrada', pendiente: 'Pendiente', anulada: 'Anulada' };

function settlementCsv(settlement: HistorySettlement, items: SettlementItem[]) {
  const number = (value?: number | null) => value == null ? '' : Number(value).toFixed(2).replace('.', ',');
  const cell = (value: unknown) => {
    const text = String(value ?? '');
    const safe = /^[\s\uFEFF]*[=+@-]/.test(text) && !/^-?\d+(,\d+)?$/.test(text) ? "'" + text : text;
    return '"' + safe.replace(/"/g, '""') + '"';
  };
  const prefix = [settlement.settlement_number, date(settlement.period_from), date(settlement.period_to)];
  const rows = [
    ['Liquidación', 'Desde', 'Hasta', 'Tipo', 'Fecha', 'Hora', 'Profesor', 'Cliente', 'Producto', 'Cantidad', 'Venta', 'Cancha', 'Facturado', 'Cobrado', 'Cobro', 'Base liquidada', 'Comisión %', 'Monto comisión', 'Método de pago', 'Pago al profesor', 'Notas', 'Total base', 'Total comisión', 'Total pagado', 'Saldo'],
    ...items.map(({ lesson, gross_amount, commission_rate, commission_amount }) => [
      ...prefix, 'Clase', lesson ? date(lesson.class_date) : '', lesson?.class_time?.slice(0, 5),
      lesson?.professor_name ?? settlement.professor_name, customer(lesson), lesson?.product_name ?? 'Ficha no disponible',
      lesson?.quantity, lesson?.sale_number, lesson?.court, number(lesson?.gross_amount), number(lesson?.collected_amount),
      lesson ? statuses[lesson.collection_status] ?? lesson.collection_status : '',
      number(gross_amount), String(commission_rate).replace('.', ','), number(commission_amount),
    ]),
    ...settlement.payments.map(payment => [
      ...prefix, 'Pago', date(payment.payment_date), '', settlement.professor_name, ...Array(11).fill(''),
      payment.payment_method, number(payment.amount), payment.notes,
    ]),
    [...prefix, 'Resumen', '', '', settlement.professor_name, ...Array(14).fill(''),
      number(settlement.total_gross), number(settlement.total_commission), number(settlement.total_paid),
      number(Number(settlement.total_commission) - Number(settlement.total_paid))],
  ];
  const csv = rows.map(row => rows[0].map((_, i) => cell(row[i])).join(';')).join('\r\n');
  return new File(['\uFEFF', csv, '\r\n'], 'liquidacion-profesor-' + settlement.settlement_number + '.csv', { type: 'text/csv;charset=utf-8' });
}

function download(file: File) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function ProfessorSettlementDetail({ settlement }: { settlement: HistorySettlement }) {
  const [items, setItems] = useState<SettlementItem[] | null>(null);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    async function load() {
      setItems(null);
      setError('');
      const rows: SettlementItem[] = [];
      const pageSize = 250;
      for (let offset = 0; active; offset += pageSize) {
        const { data, error } = await supabase.from('professor_settlement_items')
          .select('id, gross_amount, commission_rate, commission_amount, lesson:professor_classes!professor_class_id(class_date, class_time, professor_name, product_name, quantity, gross_amount, collected_amount, sale_number, court, collection_status, sale:sales!sale_id(customer_name), session:court_sessions!court_session_id(titular_name))')
          .eq('settlement_id', settlement.id)
          .order('id')
          .range(offset, offset + pageSize - 1)
          .returns<SettlementItem[]>();
        if (!active) return;
        if (error) {
          setError('No se pudo cargar el detalle de la liquidación.');
          return;
        }
        rows.push(...(data ?? []));
        if (!data || data.length < pageSize) break;
      }
      if (active) setItems(rows.sort((left, right) => {
        const dateOrder = (left.lesson?.class_date ?? '').localeCompare(right.lesson?.class_date ?? '');
        return dateOrder || (left.lesson?.class_time ?? '').localeCompare(right.lesson?.class_time ?? '');
      }));
    }
    void load();
    return () => { active = false; };
  }, [settlement.id, attempt]);

  if (error) return <p role="alert" className="text-sm text-red-700">{error} <button type="button" className="underline" onClick={() => setAttempt((value) => value + 1)}>Reintentar</button></p>;
  if (!items) return <p role="status" className="text-sm text-slate-500">Cargando clases liquidadas…</p>;
  if (!items.length) return <p className="text-sm text-slate-500">Esta liquidación no tiene clases vinculadas en el historial.</p>;

  const balance = Number(settlement.total_commission) - Number(settlement.total_paid);
  const title = `Liquidación #${settlement.settlement_number}`;
  const filename = `liquidacion-profesor-${settlement.settlement_number}.pdf`;
  const amount = `Base liquidada: ${money(settlement.total_gross)} | Comisión: ${money(settlement.total_commission)} | Pagado: ${money(settlement.total_paid)} | Saldo: ${money(balance)}`;
  const period = `${settlement.professor_name} | ${date(settlement.period_from)} al ${date(settlement.period_to)} | ${items.length} clases`;
  const report: ReportDocument = {
    title,
    header: ['Villanueva Pádel - SIL', period, amount],
    sections: [
      ...items.map(({ lesson, gross_amount, commission_rate, commission_amount }, index) => [
        `${index + 1}. ${date(lesson?.class_date)} ${lesson?.class_time?.slice(0, 5) ?? ''} | ${customer(lesson)} | ${lesson?.product_name ?? 'Ficha de clase no disponible'}`,
        ...(lesson ? [
          `Profesor: ${lesson.professor_name} | Cantidad: ${lesson.quantity} | Venta: ${lesson.sale_number || '—'} | Cancha: ${lesson.court ?? '—'}`,
          `Facturado: ${money(lesson.gross_amount)} | Cobrado: ${money(lesson.collected_amount)} | Cobro: ${statuses[lesson.collection_status] ?? lesson.collection_status}`,
        ] : []),
        `Base liquidada: ${money(gross_amount)} | Comisión: ${commission_rate}% | Monto comisión: ${money(commission_amount)}`,
      ]),
      ...settlement.payments.map((payment) => [
        `Pago ${date(payment.payment_date)} | ${payment.payment_method} | ${money(payment.amount)}`,
        ...(payment.notes ? [payment.notes] : []),
      ]),
    ],
  };

  const print = () => {
    const popup = window.open('', '_blank', 'width=1000,height=760');
    if (!popup) {
      setFeedback('El navegador bloqueó la ventana de impresión. Permití ventanas emergentes o descargá el PDF.');
      return;
    }
    popup.opener = null;
    const doc = popup.document;
    doc.title = title;
    const style = doc.createElement('style');
    style.textContent = 'body{font:12pt system-ui;margin:24px;color:#17283a}p{margin:4px 0}section{break-inside:avoid;border-top:1px solid #ddd;padding:8px 0}h1{margin-bottom:8px}header{margin-bottom:16px}';
    doc.head.append(style);
    const heading = doc.createElement('h1');
    heading.textContent = title;
    doc.body.append(heading);
    for (const lines of [report.header, ...report.sections]) {
      const group = doc.createElement('section');
      for (const line of lines) {
        const paragraph = doc.createElement('p');
        paragraph.textContent = line;
        group.append(paragraph);
      }
      doc.body.append(group);
    }
    popup.focus();
    popup.print();
  };

  const share = async () => {
    setFeedback('');
    const file = createSettlementPdf(report, filename);
    const data = { title, files: [file] };
    try {
      if (navigator.share && navigator.canShare?.(data)) {
        await navigator.share(data);
        return;
      }
      download(file);
      setFeedback('PDF descargado. Podés adjuntarlo en WhatsApp, correo u otra aplicación.');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      download(file);
      setFeedback('PDF descargado para que puedas adjuntarlo y compartirlo.');
    }
  };

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h4 className="font-bold text-slate-800">Clases liquidadas ({items.length})</h4>
        <div className="flex flex-wrap gap-2 text-sm font-semibold text-slate-700">
          <button type="button" onClick={print} className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 hover:bg-slate-50"><Printer size={16} /> Imprimir</button>
          <button type="button" onClick={() => download(createSettlementPdf(report, filename))} className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 hover:bg-slate-50"><Download size={16} /> Descargar PDF</button>
          <button type="button" onClick={() => download(settlementCsv(settlement, items))} className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 hover:bg-slate-50"><Download size={16} /> Exportar CSV</button>
          <button type="button" onClick={() => void share()} className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 hover:bg-slate-50"><Share2 size={16} /> Compartir</button>
        </div>
      </div>
      {feedback && <p role="status" className="text-sm text-slate-600">{feedback}</p>}
      <div className="overflow-x-auto rounded-xl border border-slate-200">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-600">
            <tr>{['Fecha y hora', 'Profesor', 'Cliente', 'Producto', 'Cant.', 'Venta', 'Cancha', 'Facturado', 'Cobrado', 'Cobro', 'Base liquidada', 'Comisión %', 'Monto comisión'].map((name) => (
              <th key={name} scope="col" className="whitespace-nowrap px-3 py-2">{name}</th>
            ))}</tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-slate-700">
            {items.map(({ id, lesson, gross_amount, commission_rate, commission_amount }) => (
              <tr key={id}>
                <td className="whitespace-nowrap px-3 py-2">{date(lesson?.class_date)} {lesson?.class_time?.slice(0, 5)}</td>
                <td className="min-w-32 px-3 py-2">{lesson?.professor_name ?? settlement.professor_name}</td>
                <td className="min-w-36 px-3 py-2">{customer(lesson)}</td>
                <td className="min-w-28 px-3 py-2">{lesson?.product_name ?? 'Ficha no disponible'}</td>
                <td className="px-3 py-2">{lesson?.quantity ?? '—'}</td>
                <td className="whitespace-nowrap px-3 py-2">{lesson?.sale_number || '—'}</td>
                <td className="px-3 py-2">{lesson?.court ?? '—'}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">{lesson ? money(lesson.gross_amount) : '—'}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">{lesson ? money(lesson.collected_amount) : '—'}</td>
                <td className="px-3 py-2">{lesson ? statuses[lesson.collection_status] ?? lesson.collection_status : '—'}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">{money(gross_amount)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">{commission_rate}%</td>
                <td className="whitespace-nowrap px-3 py-2 text-right font-bold">{money(commission_amount)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot className="bg-slate-50 font-bold text-slate-800">
            <tr><th scope="row" colSpan={10} className="px-3 py-2 text-left">Total guardado</th><td className="whitespace-nowrap px-3 py-2 text-right">{money(settlement.total_gross)}</td><td /><td className="whitespace-nowrap px-3 py-2 text-right">{money(settlement.total_commission)}</td></tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
