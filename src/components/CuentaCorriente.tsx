import { useState, useEffect, useMemo } from 'react';
import { AccountGroup, LotMember, groupAccounts, matchesAccountGroup, transactionPerson, transactionNote } from '../lib/accountGroups';
import { supabase, CustomerAccount, CurrentAccountTransaction, Sale, Shift, Configuration } from '../lib/supabase';
import MergeSuggestions from './MergeSuggestions';
import {
  Search,
  BookOpen,
  DollarSign,
  ChevronDown,
  ChevronUp,
  Printer,
  Download,
  X,
  CheckCircle,
  AlertCircle,
  Clock,
  Receipt,
  AlertTriangle,
  Trash2,
  Lock,
  Pencil,
  Merge,
} from 'lucide-react';

interface CuentaCorrienteProps {
  shift: Shift | null;
}

export default function CuentaCorriente({ shift }: CuentaCorrienteProps) {
  const [accounts, setAccounts] = useState<CustomerAccount[]>([]);
  const [transactions, setTransactions] = useState<CurrentAccountTransaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [members, setMembers] = useState<LotMember[]>([]);
  const [loadError, setLoadError] = useState('');
  const [memberWarning, setMemberWarning] = useState('');
  const groups = useMemo(()=>groupAccounts(accounts,transactions,members),[accounts,transactions,members]);
  const [search, setSearch] = useState('');
  const [balanceFilter, setBalanceFilter] = useState<'all' | 'debt' | 'zero'>('all');
  const [editAccount, setEditAccount] = useState<CustomerAccount | null>(null);
  const [editName, setEditName] = useState('');
  const [editLot, setEditLot] = useState('');
  const [editError, setEditError] = useState('');
  const [editLoading, setEditLoading] = useState(false);
  const [expandedAccount, setExpandedAccount] = useState<string | null>(null);
  const [config, setConfig] = useState<Configuration | null>(null);

  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [paymentAccount, setPaymentAccount] = useState<AccountGroup | null>(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('efectivo');
  const [paymentId, setPaymentId] = useState('');
  const [paymentLoading, setPaymentLoading] = useState(false);

  const [selectedTx, setSelectedTx] = useState<CurrentAccountTransaction | null>(null);
  const [invoiceSale, setInvoiceSale] = useState<Sale | null>(null);
  const [invoiceLoading, setInvoiceLoading] = useState(false);
  const [showDeleteKey, setShowDeleteKey] = useState(false);
  const [deleteKey, setDeleteKey] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [showOldDebtWarning, setShowOldDebtWarning] = useState(false);
  const [oldDebtClients, setOldDebtClients] = useState<{ name: string; lot: string; debt: number; days: number }[]>([]);
  const [oldDebtSort, setOldDebtSort] = useState<'oldest' | 'highest'>('highest');

  useEffect(() => {
    loadData();
    loadConfig();
  }, []);

  const loadConfig = async () => {
    const { data } = await supabase.from('configuration').select('*').maybeSingle();
    if (data) setConfig(data);
  };

  const getOldestOutstandingCargo = (accountTransactions: CurrentAccountTransaction[]) => {
    const openCharges: { createdAt: string; remaining: number }[] = [];
    const sortedTransactions = [...accountTransactions].sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    );

    sortedTransactions.forEach((transaction) => {
      const amount = Number(transaction.amount);
      if (transaction.type === 'cargo' && amount > 0) {
        openCharges.push({ createdAt: transaction.created_at, remaining: amount });
        return;
      }
      if (transaction.type === 'pago' && amount > 0) {
        let paymentRemaining = amount;
        for (const charge of openCharges) {
          if (paymentRemaining <= 0) break;
          const applied = Math.min(charge.remaining, paymentRemaining);
          charge.remaining -= applied;
          paymentRemaining -= applied;
        }
      }
    });

    return openCharges.find((charge) => charge.remaining > 0.005)?.createdAt || null;
  };

  const loadRows = async <T,>(table:string, fields='*', internal=false):Promise<T[]> => {
    const result:T[]=[];
    for(let from=0;;from+=500){
      let query=supabase.from(table).select(fields).order('id').range(from,from+499);
      if(internal)query=query.eq('tipo_socio','INTERNO');
      const {data,error}=await query;
      if(error)throw new Error(error.message);
      const rows=(data??[]) as unknown as T[];
      result.push(...rows);
      if(rows.length<500)return result;
    }
  };

  const loadData = async () => {
    setLoading(true);
    setLoadError('');
    setMemberWarning('');
    try {
      const [accountsData, txData, memberData] = await Promise.all([
        loadRows<CustomerAccount>('customer_accounts'),
        loadRows<CurrentAccountTransaction>('current_account_transactions'),
        loadRows<LotMember>('socios','id,lot_number,first_name,last_name,category,carnet_status',true).catch(()=>null),
      ]);
      setAccounts(accountsData);
      setTransactions(txData);
      if(memberData===null)setMemberWarning('No se pudo cargar el padrón de socios. La búsqueda incluye los nombres registrados en cuenta corriente.');
      setMembers(memberData??[]);
      const grouped=groupAccounts(accountsData,txData,memberData??[]);
      const oldDebts: { name:string; lot:string; debt:number; days:number }[]=[];
      for(const group of grouped.filter(g=>g.total_debt>0)){
        const oldest=group.accounts.filter(a=>Number(a.total_debt)>0).map(a=>getOldestOutstandingCargo(group.transactions.filter(t=>t.customer_account_id===a.id))).filter((d):d is string=>!!d).sort()[0];
        if(oldest){
          const days=Math.floor((Date.now()-new Date(oldest).getTime())/86400000);
          if(days>30)oldDebts.push({name:group.customer_name,lot:group.customer_lot,debt:group.total_debt,days});
        }
      }
      setOldDebtClients(oldDebts.sort((a,b)=>b.days-a.days));
      setShowOldDebtWarning(oldDebts.length>0);
    } catch {
      setLoadError('No se pudieron cargar todas las cuentas y movimientos. Reintentá antes de registrar pagos.');
    } finally { setLoading(false); }
  };

  const filteredAccounts = groups.filter(a=>{
    if(!matchesAccountGroup(a,search))return false;
    if(balanceFilter==='debt')return a.total_debt>0;
    if(balanceFilter==='zero')return a.total_debt===0;
    if(!search.trim())return a.total_debt>0;
    return true;
  }).sort((a,b)=>b.total_debt-a.total_debt||a.customer_name.localeCompare(b.customer_name,'es'));

  const hiddenZeroCount=balanceFilter==='all'&&!search.trim()?groups.filter(a=>a.total_debt===0).length:0;
  const totalDebt=groups.reduce((sum,a)=>sum+a.total_debt,0);
  const debtors=groups.filter(a=>a.total_debt>0).length;

  const openEditAccount = (account: CustomerAccount) => {
    setEditAccount(account);
    setEditName(account.customer_name);
    setEditLot(account.customer_lot);
    setEditError('');
  };

  const mergeTarget = editAccount
    ? accounts.find(
        (a) =>
          a.id !== editAccount.id &&
          a.customer_name.trim().toLowerCase() === editName.trim().toLowerCase() &&
          a.customer_lot.trim() === editLot.trim()
      ) || null
    : null;

  const handleSaveAccount = async () => {
    if (!editAccount) return;
    if (!editName.trim()) {
      setEditError('El nombre es obligatorio.');
      return;
    }
    setEditLoading(true);
    setEditError('');
    const { error } = await supabase.rpc('update_customer_account', {
      p_account_id: editAccount.id,
      p_name: editName.trim(),
      p_lot: editLot.trim(),
    });
    setEditLoading(false);
    if (error) {
      setEditError('No se pudo guardar el cambio. Intentá de nuevo.');
      return;
    }
    setEditAccount(null);
    setExpandedAccount(null);
    await loadData();
  };

  const handleOpenPayment = (account: AccountGroup) => {
    setPaymentId(crypto.randomUUID());
    setPaymentAccount(account);
    setPaymentAmount(String(Number(account.total_debt).toFixed(2)));
    setPaymentMethod('efectivo');
    setShowPaymentModal(true);
  };

  const handleRegisterPayment = async () => {
    if (!paymentAccount || !shift) return;
    const amount = parseFloat(paymentAmount);
    if (!amount || amount <= 0) return alert('Ingresá un monto válido.');
    if (amount > Number(paymentAccount.total_debt)) {
      return alert('El monto no puede superar la deuda actual.');
    }

    setPaymentLoading(true);

    const { error } = await supabase.rpc('sil_receive_payment', {
      p_id: paymentId, ...(paymentAccount.lotKey ? {p_lot:paymentAccount.lotKey} : {p_account:paymentAccount.accounts[0].id}), p_shift: shift.id, p_amount: amount, p_method: paymentMethod,
    });
    if (error) {
      setPaymentLoading(false);
      alert(error.message);
      return;
    }

    setShowPaymentModal(false);
    setPaymentAccount(null);
    setPaymentAmount('');
    await loadData();
    setPaymentLoading(false);
  };

  const handleViewInvoice = async (tx: CurrentAccountTransaction) => {
    setSelectedTx(tx);
    setInvoiceSale(null);
    if (!tx.sale_id) return;
    setInvoiceLoading(true);
    const { data } = await supabase.from('sales').select('*').eq('id', tx.sale_id).maybeSingle();
    setInvoiceSale(data as Sale | null);
    setInvoiceLoading(false);
  };

  const closeTxModal = () => {
    setSelectedTx(null);
    setInvoiceSale(null);
    setInvoiceLoading(false);
    setShowDeleteKey(false);
    setDeleteKey('');
    setDeleteError('');
  };

  const handleDeleteCharge = async () => {
    if (!selectedTx) return;
    if (!deleteKey.trim()) {
      setDeleteError('Ingresá la clave.');
      return;
    }
    setDeleteLoading(true);
    setDeleteError('');
    const { error } = await supabase.rpc('delete_current_account_charge', {
      p_transaction_id: selectedTx.id,
      p_admin_key: deleteKey.trim(),
    });
    setDeleteLoading(false);
    if (error) {
      setDeleteError(
        error.message.includes('invalid_key')
          ? 'Clave incorrecta.'
          : 'No se pudo eliminar el movimiento. Intentá de nuevo.'
      );
      return;
    }
    closeTxModal();
    await loadData();
  };

  const escapeHtml=(value:unknown)=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]??c));
  const formatDate = (iso: string) => {
    const d = new Date(iso);
    const arg = new Date(d.toLocaleString('en-US', { timeZone: 'America/Argentina/Buenos_Aires' }));
    return arg.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  };

  const formatTime = (iso: string) => {
    const d = new Date(iso);
    const arg = new Date(d.toLocaleString('en-US', { timeZone: 'America/Argentina/Buenos_Aires' }));
    return arg.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
  };

  const exportToCSV = () => {
    const headers = ['Titular o referencia', 'Lote', 'Persona del movimiento', 'Fecha', 'Hora', 'Tipo', 'Monto', 'Saldo del lote', 'Método', 'Notas', 'Deuda actual (una vez por lote)'];
    const rows = filteredAccounts.flatMap((account) => {
      const txs = account.transactions;
      if (txs.length === 0) {
        return [[account.customer_name, account.customer_lot, '', '', '', 'Sin movimientos', '', '', '', '', Number(account.total_debt).toFixed(2)]];
      }
      return txs.map((tx,i) => [
        account.customer_name,
        account.customer_lot,
        transactionPerson(tx),
        formatDate(tx.created_at),
        formatTime(tx.created_at),
        tx.type === 'cargo' ? 'Cargo' : 'Pago',
        Number(tx.amount).toFixed(2),
        tx.group_balance==null?'':tx.group_balance.toFixed(2),
        tx.payment_method || '',
        transactionNote(tx),
        i===0?account.total_debt.toFixed(2):'',
      ]);
    });

    const csv = [headers, ...rows].map((r) =>
      r.map((v) => {
        const s = String(v ?? '');
        return s.includes(',') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
      }).join(',')
    ).join('\n');

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `cuentas_corrientes_${new Date().toISOString().split('T')[0]}.csv`;
    link.click();
  };

  const printAccount = (account: AccountGroup) => {
    const win = window.open('', '', 'height=600,width=600');
    if (!win) return;
    const txs = account.transactions;
    win.document.write(`
      <html><head><title>Cuenta Corriente - ${escapeHtml(account.customer_name)}</title>
      <style>
        body { font-family: Arial, sans-serif; padding: 20px; }
        h1 { color: #333; }
        table { width: 100%; border-collapse: collapse; margin-top: 16px; }
        th, td { border: 1px solid #ddd; padding: 8px; text-align: left; font-size: 13px; }
        th { background: #f3f4f6; font-weight: bold; }
        .cargo { color: #dc2626; }
        .pago { color: #16a34a; }
        .summary { margin-top: 16px; font-size: 16px; font-weight: bold; }
      </style></head>
      <body>
      <h1>${escapeHtml(config?.business_name || 'Kiosco')} - Cuenta Corriente</h1>
      <p><strong>Titular o referencia:</strong> ${escapeHtml(account.customer_name)}</p>
      <p><strong>Lote:</strong> ${escapeHtml(account.customer_lot || '-')}</p>
      <p><strong>Fecha de emisión:</strong> ${new Date().toLocaleString('es-AR')}</p>
      <table>
        <thead><tr><th>Fecha</th><th>Hora</th><th>Tipo</th><th>Monto</th><th>Saldo del lote</th><th>Notas</th></tr></thead>
        <tbody>
          ${txs.map((tx) => `
            <tr>
              <td>${formatDate(tx.created_at)}</td>
              <td>${formatTime(tx.created_at)}</td>
              <td class="${tx.type}">${tx.type === 'cargo' ? 'Cargo' : 'Pago'}</td>
              <td class="${tx.type}">$${Number(tx.amount).toFixed(2)}</td>
              <td>${tx.group_balance==null?'—':'$'+tx.group_balance.toFixed(2)}</td>
              <td>${escapeHtml(transactionNote(tx))}</td>
            </tr>`).join('')}
        </tbody>
      </table>
       ${account.historyMatches?'':'<p>El historial no coincide con el saldo registrado; se conserva el saldo actual sin recalcularlo.</p>'}
      <p class="summary">Saldo actual: $${Number(account.total_debt).toFixed(2)}</p>
      </body></html>
    `);
    win.document.close();
    win.print();
  };

  const printAllDebts = () => {
    const win = window.open('', '', 'height=600,width=800');
    if (!win) return;
    const debtAccounts = filteredAccounts.filter((a) => Number(a.total_debt) > 0);
    win.document.write(`
      <html><head><title>Reporte Cuentas Corrientes</title>
      <style>
        body { font-family: Arial, sans-serif; padding: 20px; }
        h1 { color: #333; }
        table { width: 100%; border-collapse: collapse; margin-top: 16px; }
        th, td { border: 1px solid #ddd; padding: 8px; text-align: left; }
        th { background: #f3f4f6; font-weight: bold; }
        .total { margin-top: 16px; font-size: 18px; font-weight: bold; }
      </style></head>
      <body>
      <h1>${escapeHtml(config?.business_name || 'Kiosco')} - Resumen Cuentas Corrientes</h1>
      <p><strong>Fecha:</strong> ${new Date().toLocaleString('es-AR')}</p>
      <table>
        <thead><tr><th>Cliente</th><th>Lote</th><th>Deuda</th></tr></thead>
        <tbody>
          ${debtAccounts.map((a) => `<tr><td>${escapeHtml(a.customer_name)}</td><td>${escapeHtml(a.customer_lot || '-')}</td><td>$${Number(a.total_debt).toFixed(2)}</td></tr>`).join('')}
        </tbody>
      </table>
      <p class="total">Total deuda: $${debtAccounts.reduce((s, a) => s + Number(a.total_debt), 0).toFixed(2)}</p>
      </body></html>
    `);
    win.document.close();
    win.print();
  };

  if (loading) {
    return <div className="text-center py-8 text-slate-500">Cargando...</div>;
  }

  if(loadError) return <div className="p-6 text-red-700 bg-red-50 rounded-xl">{loadError}<button onClick={loadData} className="ml-3 font-bold underline">Reintentar</button></div>;

  return (
    <div className="space-y-6">
      {/* Old Debt Warning Modal */}
      {showOldDebtWarning && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full max-h-[85vh] flex flex-col animate-in">
            <div className="bg-red-50 border-b border-red-100 rounded-t-2xl p-5 flex items-start gap-4">
              <div className="bg-red-100 p-3 rounded-full flex-shrink-0">
                <AlertTriangle className="w-7 h-7 text-red-600" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-red-800">Deudas Antiguas Detectadas</h3>
                <p className="text-sm text-red-600 mt-1">
                  Los siguientes clientes tienen deuda de mas de 30 dias. Llamar para cobrar.
                </p>
              </div>
            </div>
            <div className="border-b border-slate-200 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 mb-2">Ordenar deudas por</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  onClick={() => setOldDebtSort('oldest')}
                  className={`px-3 py-2.5 rounded-lg border text-sm font-semibold transition-colors ${oldDebtSort === 'oldest' ? 'bg-red-600 border-red-600 text-white' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                >
                  Más antigua a más nueva
                </button>
                <button
                  onClick={() => setOldDebtSort('highest')}
                  className={`px-3 py-2.5 rounded-lg border text-sm font-semibold transition-colors ${oldDebtSort === 'highest' ? 'bg-red-600 border-red-600 text-white' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                >
                  Mayor deuda a menor deuda
                </button>
              </div>
            </div>
            <div className="overflow-y-auto flex-1 p-4">
              <div className="space-y-2">
                {[...oldDebtClients]
                  .sort((a, b) => oldDebtSort === 'highest' ? b.debt - a.debt : b.days - a.days)
                  .map((client, i) => (
                  <div key={i} className="flex items-center justify-between p-3 bg-red-50 rounded-lg border border-red-100">
                    <div>
                      <p className="font-semibold text-slate-800">{client.name}</p>
                      <p className="text-xs text-slate-500">Lote: {client.lot}</p>
                    </div>
                    <div className="text-right">
                      <p className="font-bold text-red-600">${client.debt.toLocaleString('es-AR')}</p>
                      <p className="text-xs text-red-500">{client.days} dias</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="border-t border-slate-200 p-4">
              <button
                onClick={() => setShowOldDebtWarning(false)}
                className="w-full py-3 bg-red-600 hover:bg-red-700 text-white font-semibold rounded-xl transition-colors"
              >
                Aceptar
              </button>
            </div>
          </div>
        </div>
      )}
      <div className="flex items-center justify-between flex-wrap gap-4">
        <h3 className="text-xl font-bold text-slate-800">Cuentas Corrientes</h3>
        <div className="flex gap-2 flex-wrap">
          <button
            onClick={exportToCSV}
            className="px-4 py-2 bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 text-white rounded-xl flex items-center gap-2 font-medium shadow transition-all"
          >
            <Download size={18} />
            Exportar CSV
          </button>
          <button
            onClick={printAllDebts}
            className="px-4 py-2 bg-gradient-to-r from-blue-500 to-cyan-600 hover:from-blue-600 hover:to-cyan-700 text-white rounded-xl flex items-center gap-2 font-medium shadow transition-all"
          >
            <Printer size={18} />
            Imprimir Resumen
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-gradient-to-br from-amber-500 to-orange-600 rounded-xl p-6 text-white shadow-lg">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-amber-100 text-sm">Total Deuda</p>
              <p className="text-3xl font-bold mt-1">${totalDebt.toFixed(2)}</p>
            </div>
            <DollarSign className="opacity-80" size={40} />
          </div>
        </div>
        <div className="bg-gradient-to-br from-red-500 to-rose-600 rounded-xl p-6 text-white shadow-lg">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-red-100 text-sm">Cuentas con deuda</p>
              <p className="text-3xl font-bold mt-1">{debtors}</p>
            </div>
            <AlertCircle className="opacity-80" size={40} />
          </div>
        </div>
        <div className="bg-gradient-to-br from-emerald-500 to-green-600 rounded-xl p-6 text-white shadow-lg">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-emerald-100 text-sm">Total Cuentas</p>
              <p className="text-3xl font-bold mt-1">{groups.length}</p>
            </div>
            <BookOpen className="opacity-80" size={40} />
          </div>
        </div>
      </div>

      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={20} />
        <input
          type="text"
          placeholder="Buscar por lote o por cualquier integrante..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full pl-10 pr-4 py-3 bg-white border-2 border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:border-amber-400 transition-all"
        />
      </div>

      <div className="flex gap-2 mb-4">
        <button
          onClick={() => setBalanceFilter('all')}
          className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${balanceFilter === 'all' ? 'bg-amber-500 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'}`}
        >
          Todos ({groups.length})
        </button>
        <button
          onClick={() => setBalanceFilter('debt')}
          className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${balanceFilter === 'debt' ? 'bg-red-500 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'}`}
        >
          Con deuda ({groups.filter(a => a.total_debt > 0).length})
        </button>
        <button
          onClick={() => setBalanceFilter('zero')}
          className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${balanceFilter === 'zero' ? 'bg-green-500 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'}`}
        >
          Saldo 0 ({groups.filter(a => a.total_debt === 0).length})
        </button>
      </div>

      {memberWarning && <p className="text-sm text-amber-700">{memberWarning}</p>}
      <MergeSuggestions accounts={accounts} onMerged={loadData} />

      <div className="space-y-3">
        {filteredAccounts.length === 0 && (
          <div className="text-center py-10 text-slate-500">
            {search.trim() ? 'No se encontraron clientes' : 'No hay clientes con deuda'}
          </div>
        )}

        {hiddenZeroCount > 0 && (
          <p className="text-sm text-slate-500 flex items-center gap-2">
            <CheckCircle size={16} className="text-emerald-500" />
            {hiddenZeroCount} {hiddenZeroCount === 1 ? 'cuenta con saldo 0 oculta' : 'cuentas con saldo 0 ocultas'}. Buscalas por nombre o lote para verlas.
          </p>
        )}

        {filteredAccounts.map((account) => {
          const debt = Number(account.total_debt);
          const isExpanded = expandedAccount === account.id;
          const accountTxs = account.transactions;

          return (
            <div
              key={account.id}
              className={`bg-white rounded-xl shadow border-2 transition-all ${
                debt > 0 ? 'border-amber-200' : 'border-slate-200'
              }`}
            >
              <div className="flex items-center justify-between p-4 gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className={`w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0 ${
                      debt > 0
                        ? 'bg-amber-100 text-amber-700'
                        : 'bg-emerald-100 text-emerald-700'
                    }`}
                  >
                    {debt > 0 ? <Clock size={20} /> : <CheckCircle size={20} />}
                  </div>
                  <div className="min-w-0">
                    <p className="font-bold text-slate-800 truncate">{account.lotKey ? `Lote ${account.lotKey}` : account.customer_name}</p>
                    <p className="text-sm text-slate-500">{account.lotKey ? account.customer_name : `Sin lote identificado · ${account.customer_lot || '-'}`}</p>
                    {account.lotKey && <p className="text-xs text-slate-400">{account.accounts.length} {account.accounts.length===1?'cuenta individual':'cuentas individuales'}</p>}
                  </div>
                </div>

                <div className="flex items-center gap-3 flex-shrink-0">
                  <div className="text-right">
                    <p className="text-xs text-slate-500">Saldo</p>
                    <p
                      className={`text-xl font-bold ${
                        debt > 0 ? 'text-amber-600' : 'text-emerald-600'
                      }`}
                    >
                      ${debt.toFixed(2)}
                    </p>
                  </div>

                  {debt > 0 && (
                    <button
                      onClick={() => handleOpenPayment(account)}
                      className="px-3 py-2 bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 text-white rounded-lg text-sm font-medium shadow transition-all"
                    >
                      Registrar Pago
                    </button>
                  )}

                  <button
                    onClick={() => account.accounts.length===1 ? openEditAccount(account.accounts[0]) : setExpandedAccount(account.id)}
                    className="p-2 text-slate-500 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-all"
                    title={account.accounts.length===1?'Editar nombre y lote':'Ver cuentas individuales para editar'}
                  >
                    <Pencil size={18} />
                  </button>

                  <button
                    onClick={() => printAccount(account)}
                    className="p-2 text-slate-500 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-all"
                    title="Imprimir tarjeta"
                  >
                    <Printer size={18} />
                  </button>

                  <button
                    onClick={() =>
                      setExpandedAccount(isExpanded ? null : account.id)
                    }
                    className="p-2 text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-all"
                  >
                    {isExpanded ? <ChevronUp size={20} /> : <ChevronDown size={20} />}
                  </button>
                </div>
              </div>

              {isExpanded && (
                <div className="border-t border-slate-200 p-4">
                  {account.lotKey && <div className="mb-4 rounded-xl border border-slate-200 p-3 space-y-2">
                    <p className="font-semibold text-sm text-slate-700">Integrantes con cuenta · Lote {account.lotKey}</p>
                    {account.accounts.map(a=><div key={a.id} className="flex items-center justify-between gap-2 text-sm">
                      <span className="text-slate-700">{a.customer_name}</span>
                      <div className="flex items-center gap-2"><span className="font-semibold">${Number(a.total_debt).toFixed(2)}</span>
                        <button title="Editar cuenta individual" onClick={()=>openEditAccount(a)} className="text-slate-500 hover:text-amber-600 p-1"><Pencil size={15}/></button></div>
                    </div>)}
                  </div>}
                  {!account.historyMatches && <p className="text-xs text-amber-700 mb-3">El historial no coincide con el saldo registrado. Se conserva la deuda actual; el saldo histórico del lote no se recalcula.</p>}
                  <h4 className="font-semibold text-slate-700 mb-3 flex items-center gap-2">
                    <Clock size={16} />
                    Historial de movimientos
                  </h4>
                  {accountTxs.length === 0 ? (
                    <p className="text-slate-400 text-sm">Sin movimientos registrados</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="bg-slate-50">
                            <th className="px-3 py-2 text-left text-xs font-medium text-slate-500 uppercase">Fecha</th>
                            <th className="px-3 py-2 text-left text-xs font-medium text-slate-500 uppercase">Hora</th>
                            <th className="px-3 py-2 text-left text-xs font-medium text-slate-500 uppercase">Tipo</th>
                            <th className="px-3 py-2 text-left text-xs font-medium text-slate-500 uppercase">Monto</th>
                            <th className="px-3 py-2 text-left text-xs font-medium text-slate-500 uppercase">Saldo del lote</th>
                            <th className="px-3 py-2 text-left text-xs font-medium text-slate-500 uppercase">Método</th>
                            <th className="px-3 py-2 text-left text-xs font-medium text-slate-500 uppercase">Notas / quién compró</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {accountTxs.map((tx) => (
                            <tr
                              key={tx.id}
                              onClick={() => (tx.sale_id || tx.type === 'cargo') && handleViewInvoice(tx)}
                              className={`transition-colors ${
                                tx.sale_id || tx.type === 'cargo'
                                  ? 'hover:bg-blue-50 cursor-pointer'
                                  : 'hover:bg-slate-50'
                              }`}
                              title={tx.sale_id || tx.type === 'cargo' ? 'Ver detalle / eliminar' : undefined}
                            >
                              <td className="px-3 py-2 text-slate-600">{formatDate(tx.created_at)}</td>
                              <td className="px-3 py-2 text-slate-500">{formatTime(tx.created_at)}</td>
                              <td className="px-3 py-2">
                                <span
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${
                                    tx.type === 'cargo'
                                      ? 'bg-red-100 text-red-700'
                                      : 'bg-emerald-100 text-emerald-700'
                                  }`}
                                >
                                  {tx.type === 'cargo' ? 'Cargo' : 'Pago'}
                                </span>
                              </td>
                              <td
                                className={`px-3 py-2 font-semibold ${
                                  tx.type === 'cargo' ? 'text-red-600' : 'text-emerald-600'
                                }`}
                              >
                                {tx.type === 'cargo' ? '+' : '-'}${Number(tx.amount).toFixed(2)}
                              </td>
                              <td className="px-3 py-2 text-slate-700 font-medium">
                                {tx.group_balance==null?'—':`$${tx.group_balance.toFixed(2)}`}
                              </td>
                              <td className="px-3 py-2 text-slate-500 capitalize">
                                {tx.payment_method || '-'}
                              </td>
                              <td className="px-3 py-2 text-slate-600">
                                <span className="flex items-center gap-1.5">
                                  <span><strong className="block">{tx.type==='cargo'?'Compró: ':'Imputado a: '}{transactionPerson(tx)}</strong><span className="text-xs">{tx.description}</span></span>
                                  {tx.sale_id && (
                                    <Receipt size={14} className="text-blue-400 flex-shrink-0" />
                                  )}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {selectedTx && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between px-6 py-4 border-b flex-shrink-0">
              <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                <Receipt size={20} className="text-blue-500" />
                Detalle del Movimiento
              </h3>
              <button
                onClick={closeTxModal}
                className="text-slate-400 hover:text-slate-600"
              >
                <X size={22} />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4">
              <div className={`rounded-xl p-4 flex items-center justify-between border ${
                selectedTx.type === 'cargo' ? 'bg-red-50 border-red-100' : 'bg-emerald-50 border-emerald-100'
              }`}>
                <div>
                  <p className="text-xs text-slate-500">{selectedTx.type === 'cargo' ? 'Cargo' : 'Pago'} - {formatDate(selectedTx.created_at)} {formatTime(selectedTx.created_at)}</p>
                  <p className="font-semibold text-slate-800">{transactionPerson(selectedTx)}</p>
                  <p className="text-xs text-slate-500">Lote: {selectedTx.customer_lot || '-'}</p>
                </div>
                <p className={`text-xl font-bold ${selectedTx.type === 'cargo' ? 'text-red-600' : 'text-emerald-600'}`}>
                  ${Number(selectedTx.amount).toFixed(2)}
                </p>
              </div>

              {!selectedTx.sale_id ? null : invoiceLoading ? (
                <div className="text-center py-8 text-slate-500">Cargando factura...</div>
              ) : !invoiceSale ? (
                <div className="text-center py-8 text-slate-400">No se encontró la venta.</div>
              ) : (
                <div className="space-y-4">
                  <div className="bg-slate-50 rounded-xl p-4 space-y-1">
                    <div className="flex justify-between text-sm">
                      <span className="text-slate-500">Numero de venta</span>
                      <span className="font-semibold text-slate-700">{invoiceSale.sale_number}</span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-slate-500">Fecha</span>
                      <span className="font-semibold text-slate-700">{formatDate(invoiceSale.created_at)} {formatTime(invoiceSale.created_at)}</span>
                    </div>
                    {invoiceSale.customer_name && (
                      <div className="flex justify-between text-sm">
                        <span className="text-slate-500">Cliente</span>
                        <span className="font-semibold text-slate-700">{invoiceSale.customer_name}</span>
                      </div>
                    )}
                    {invoiceSale.customer_lot && (
                      <div className="flex justify-between text-sm">
                        <span className="text-slate-500">Lote</span>
                        <span className="font-semibold text-slate-700">{invoiceSale.customer_lot}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-sm">
                      <span className="text-slate-500">Vendedor</span>
                      <span className="font-semibold text-slate-700">{invoiceSale.user_name}</span>
                    </div>
                  </div>

                  <div>
                    <p className="text-sm font-semibold text-slate-600 mb-2">Productos</p>
                    <div className="border border-slate-200 rounded-xl overflow-hidden">
                      <table className="w-full text-sm">
                        <thead className="bg-slate-50">
                          <tr>
                            <th className="px-3 py-2 text-left text-xs font-medium text-slate-500 uppercase">Producto</th>
                            <th className="px-3 py-2 text-center text-xs font-medium text-slate-500 uppercase">Cant.</th>
                            <th className="px-3 py-2 text-right text-xs font-medium text-slate-500 uppercase">Precio</th>
                            <th className="px-3 py-2 text-right text-xs font-medium text-slate-500 uppercase">Subtotal</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {(invoiceSale.items || []).map((item, i) => (
                            <tr key={i} className="hover:bg-slate-50">
                              <td className="px-3 py-2 text-slate-700">{item.product_name}</td>
                              <td className="px-3 py-2 text-center text-slate-600">{item.quantity}</td>
                              <td className="px-3 py-2 text-right text-slate-600">${Number(item.price).toFixed(2)}</td>
                              <td className="px-3 py-2 text-right font-semibold text-slate-800">${Number(item.subtotal).toFixed(2)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className="bg-slate-50 rounded-xl p-4 space-y-1">
                    <div className="flex justify-between text-sm">
                      <span className="text-slate-500">Subtotal</span>
                      <span className="text-slate-700">${Number(invoiceSale.subtotal).toFixed(2)}</span>
                    </div>
                    {Number(invoiceSale.discount) > 0 && (
                      <div className="flex justify-between text-sm">
                        <span className="text-slate-500">Descuento</span>
                        <span className="text-red-600">-${Number(invoiceSale.discount).toFixed(2)}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-base font-bold border-t border-slate-200 pt-2 mt-1">
                      <span className="text-slate-700">Total</span>
                      <span className="text-slate-900">${Number(invoiceSale.total).toFixed(2)}</span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {selectedTx.type === 'cargo' && (
              <div className="border-t border-slate-200 p-4 flex-shrink-0">
                {!showDeleteKey ? (
                  <button
                    onClick={() => setShowDeleteKey(true)}
                    className="w-full py-3 border-2 border-red-200 text-red-600 hover:bg-red-50 rounded-xl font-semibold flex items-center justify-center gap-2 transition-colors"
                  >
                    <Trash2 size={18} />
                    Eliminar
                  </button>
                ) : (
                  <div className="space-y-3">
                    <p className="text-sm text-slate-600">
                      Se eliminará este cargo y se descontarán ${Number(selectedTx.amount).toFixed(2)} de la deuda del cliente. Ingresá la clave de Súper Administrador.
                    </p>
                    <div className="relative">
                      <Lock size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                      <input
                        type="password"
                        autoFocus
                        value={deleteKey}
                        onChange={(e) => { setDeleteKey(e.target.value); setDeleteError(''); }}
                        onKeyDown={(e) => e.key === 'Enter' && handleDeleteCharge()}
                        placeholder="Clave de Súper Administrador"
                        className={`w-full pl-9 pr-4 py-2.5 border-2 rounded-xl focus:ring-2 ${
                          deleteError ? 'border-red-400 focus:ring-red-400' : 'border-slate-200 focus:ring-red-400'
                        }`}
                      />
                    </div>
                    {deleteError && <p className="text-sm text-red-600">{deleteError}</p>}
                    <div className="flex gap-2">
                      <button
                        onClick={() => { setShowDeleteKey(false); setDeleteKey(''); setDeleteError(''); }}
                        className="flex-1 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-medium transition-colors"
                      >
                        Cancelar
                      </button>
                      <button
                        onClick={handleDeleteCharge}
                        disabled={deleteLoading}
                        className="flex-1 py-2.5 bg-red-600 hover:bg-red-700 disabled:bg-red-300 text-white rounded-xl font-semibold flex items-center justify-center gap-2 transition-colors"
                      >
                        <Trash2 size={16} />
                        {deleteLoading ? 'Eliminando...' : 'Confirmar'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {editAccount && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl">
            <div className="flex items-center justify-between px-6 py-4 border-b">
              <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                <Pencil size={18} className="text-amber-500" />
                Editar Cliente
              </h3>
              <button onClick={() => setEditAccount(null)} className="text-slate-400 hover:text-slate-600">
                <X size={22} />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-2">Nombre</label>
                <input
                  type="text"
                  autoFocus
                  value={editName}
                  onChange={(e) => { setEditName(e.target.value); setEditError(''); }}
                  className="w-full px-4 py-3 border-2 border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:border-amber-400"
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-2">Lote</label>
                <input
                  type="text"
                  value={editLot}
                  onChange={(e) => { setEditLot(e.target.value); setEditError(''); }}
                  className="w-full px-4 py-3 border-2 border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:border-amber-400"
                />
              </div>

              {mergeTarget && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex gap-3">
                  <Merge size={20} className="text-amber-600 flex-shrink-0 mt-0.5" />
                  <p className="text-sm text-amber-800">
                    Ya existe la cuenta <strong>{mergeTarget.customer_name}</strong> (Lote {mergeTarget.customer_lot || '-'}) con saldo ${Number(mergeTarget.total_debt).toFixed(2)}.
                    Al guardar se unirán en una sola cuenta con saldo total de{' '}
                    <strong>${(Number(mergeTarget.total_debt) + Number(editAccount.total_debt)).toFixed(2)}</strong> y todos los movimientos juntos.
                  </p>
                </div>
              )}

              {editError && <p className="text-sm text-red-600">{editError}</p>}

              <div className="flex gap-2 pt-2">
                <button
                  onClick={() => setEditAccount(null)}
                  className="flex-1 py-3 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-medium transition-colors"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleSaveAccount}
                  disabled={editLoading || !editName.trim()}
                  className="flex-1 py-3 bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-600 hover:to-orange-700 disabled:from-slate-300 disabled:to-slate-400 text-white rounded-xl font-semibold flex items-center justify-center gap-2 shadow transition-all"
                >
                  {mergeTarget ? <Merge size={18} /> : <CheckCircle size={18} />}
                  {editLoading ? 'Guardando...' : mergeTarget ? 'Unir cuentas' : 'Guardar'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showPaymentModal && paymentAccount && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl">
            <div className="flex items-center justify-between px-6 py-4 border-b">
              <h3 className="text-lg font-bold text-slate-800">Registrar Pago</h3>
              <button
                onClick={() => setShowPaymentModal(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X size={22} />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
                <p className="text-sm text-slate-600">{paymentAccount.lotKey?'Titular o referencia':'Cliente'}</p>
                <p className="font-bold text-slate-800 text-lg">{paymentAccount.customer_name}</p>
                <p className="text-sm text-slate-500">Lote: {paymentAccount.customer_lot || '-'}</p>
                <div className="mt-2 pt-2 border-t border-amber-200">
                  <p className="text-sm text-slate-600">{paymentAccount.lotKey?'Deuda total del lote':'Deuda actual'}</p>
                  <p className="text-2xl font-bold text-amber-600">
                    ${Number(paymentAccount.total_debt).toFixed(2)}
                  </p>
                </div>
              </div>

              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-2">
                  Monto a pagar
                </label>
                <div className="relative">
                  <span className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500 font-semibold">$</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    max={Number(paymentAccount.total_debt)}
                    value={paymentAmount}
                    onChange={(e) => setPaymentAmount(e.target.value)}
                    className="w-full pl-8 pr-4 py-3 border-2 border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:border-amber-400 text-lg font-bold"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-2">
                  Método de pago
                </label>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  className="w-full px-4 py-3 border-2 border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:border-amber-400"
                >
                  <option value="efectivo">Efectivo</option>
                  <option value="transferencia">Transferencia</option>
                  <option value="qr">QR</option>
                  <option value="expensas">Expensas</option>
                </select>
              </div>

              {paymentAmount && parseFloat(paymentAmount) > 0 && (
                <div className="bg-slate-50 rounded-xl p-3 flex justify-between items-center">
                  <span className="text-sm text-slate-600">Saldo después del pago</span>
                  <span className="font-bold text-lg text-emerald-600">
                    ${Math.max(0, Number(paymentAccount.total_debt) - parseFloat(paymentAmount)).toFixed(2)}
                  </span>
                </div>
              )}

              {paymentAccount.lotKey && <p className="text-xs text-slate-500">El pago se distribuye entre las cuentas del lote, empezando por los consumos pendientes más antiguos.</p>}
              <button
                onClick={handleRegisterPayment}
                disabled={paymentLoading || !paymentAmount || parseFloat(paymentAmount) <= 0}
                className="w-full bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 disabled:from-slate-300 disabled:to-slate-400 text-white py-3 rounded-xl font-bold text-lg shadow-lg transition-all flex items-center justify-center gap-2"
              >
                <CheckCircle size={22} />
                {paymentLoading ? 'Registrando...' : 'Confirmar Pago'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
