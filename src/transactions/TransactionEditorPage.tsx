import { useCallback, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { loadAccountOverview, loadAccounts } from '../accounts/data'
import { loadCategories } from '../categories/data'
import { loadSubcategories } from '../categories/subcategoryData'
import type { OperationStatus } from '../lib/operations'
import { canReachSupabase } from '../lib/supabase'
import { useLoadData } from '../lib/useLoadData'
import { isTransactionConfirmation, type OfflinePageProps } from '../offline/snapshot'
import { confirmTransaction, loadLastUsdRate, loadTransaction, saveTransaction, type Transaction, type TransactionFields } from './data'
import TransactionForm from './TransactionForm'

type QueueTransaction = (id: string, fields: TransactionFields) => Promise<void>
export type QueueTransactionChange = (original: Transaction, fields: TransactionFields | null) => Promise<void>

function TransactionEditor({ client, snapshot, transactionOverlay, pendingTransfers, lastServerDate, queueTransaction, queueTransactionChange, transactionId, initialStatus, confirming, afterSavePath }: OfflinePageProps & {
  queueTransaction?: QueueTransaction
  queueTransactionChange?: QueueTransactionChange
  transactionId?: string
  initialStatus: OperationStatus
  confirming: boolean
  afterSavePath?: string
}) {
  const navigate = useNavigate()
  const [draftId] = useState(() => transactionId ?? crypto.randomUUID())
  const [isSaving, setIsSaving] = useState(false)
  const [saveError, setSaveError] = useState(false)
  const [original, setOriginal] = useState<Transaction | null | undefined>(undefined)
  const [openedOffline, setOpenedOffline] = useState(!!snapshot)
  const saving = useRef(false)
  const load = useCallback(async (signal: AbortSignal) => {
    const [accountData, categories, subcategories, transaction, lastUsdRate] = await Promise.all([
      transactionId
        ? loadAccounts(client, signal, snapshot).then((accounts) => ({ accounts, changesByAccount: null }))
        : loadAccountOverview(client, signal, snapshot, transactionOverlay, pendingTransfers),
      loadCategories(client, signal, snapshot),
      loadSubcategories(client, signal, snapshot),
      transactionId ? loadTransaction(client, transactionId, signal, confirming ? 'planned' : 'all', snapshot, transactionOverlay) : null,
      loadLastUsdRate(client, signal, snapshot, transactionOverlay),
    ])
    return { ...accountData, categories, subcategories: subcategories ?? [], transaction, lastUsdRate }
  }, [client, transactionId, confirming, snapshot, transactionOverlay, pendingTransfers])
  const { data, hasError, retry } = useLoadData(load)
  if (data && original === undefined) setOriginal(data.transaction)
  if (snapshot && !openedOffline) setOpenedOffline(true)
  const currentChange = transactionOverlay?.changes.find(({ id }) => id === transactionId)
  const syncing = !!currentChange?.attempted

  async function handleSave(fields: TransactionFields) {
    if (saving.current || syncing || currentChange?.conflict) return

    saving.current = true
    setIsSaving(true)
    setSaveError(false)
    try {
      let date = fields.date
      if (confirming) {
        if (!original || !queueTransactionChange) throw new Error('Planned transaction is unavailable')
        if (openedOffline || original.syncState || !navigator.onLine || !canReachSupabase()) await queueTransactionChange(original, fields)
        else {
          try {
            date = await confirmTransaction(client, draftId, fields)
          } catch (error) {
            if (navigator.onLine && canReachSupabase()) throw error
            await queueTransactionChange(original, fields)
          }
        }
      } else if (!transactionId && queueTransaction) {
        if (snapshot || !navigator.onLine || !canReachSupabase()) await queueTransaction(draftId, fields)
        else {
          try {
            await saveTransaction(client, draftId, fields, true)
          } catch (error) {
            if (navigator.onLine && canReachSupabase()) throw error
            await queueTransaction(draftId, fields)
          }
        }
      } else if (original && queueTransactionChange) {
        if (openedOffline || original.syncState || !navigator.onLine || !canReachSupabase()) await queueTransactionChange(original, fields)
        else {
          try {
            await saveTransaction(client, draftId, fields, false)
          } catch (error) {
            if (navigator.onLine && canReachSupabase()) throw error
            await queueTransactionChange(original, fields)
          }
        }
      } else await saveTransaction(client, draftId, fields, !transactionId)
      const destination = fields.status === 'planned' ? '/transactions/planned' : `/transactions?month=${date.slice(0, 7)}`
      navigate(afterSavePath ?? destination, { replace: true })
    } catch {
      setSaveError(true)
    } finally {
      saving.current = false
      setIsSaving(false)
    }
  }

  if (!data) {
    return hasError ? (
      <div className="mt-6 space-y-3">
        <p role="alert" className="text-sm text-rose-300">Не вдалося завантажити форму транзакції.</p>
        <button type="button" className="min-h-11 rounded-xl border border-zinc-700 px-3 text-sm hover:bg-zinc-800" onClick={retry}>
          Спробувати ще раз
        </button>
      </div>
    ) : <p role="status" className="mt-6 text-sm text-zinc-400">Завантажуємо форму…</p>
  }

  if (currentChange && (currentChange.conflict || (confirming && (syncing || isTransactionConfirmation(currentChange))))) {
    return <p role="status" className="mt-6 text-sm text-zinc-400">{currentChange.conflict ? 'Вибери версію транзакції в історії.' : 'Зачекай на завершення синхронізації попередньої зміни.'}</p>
  }

  if (transactionId && !data.transaction) {
    return (
      <div className="mt-6 space-y-3">
        <p role="alert">Транзакцію не знайдено.</p>
        <Link to={confirming ? '/transactions/planned' : '/transactions'} className="text-emerald-200 underline underline-offset-2">{confirming ? 'До запланованих' : 'До списку транзакцій'}</Link>
      </div>
    )
  }

  const status = confirming ? 'confirmed' : (original ?? data.transaction)?.status ?? initialStatus
  return (
    <>
      {syncing && <p role="status" className="mt-6 text-sm text-zinc-400">Зачекай на завершення синхронізації попередньої зміни.</p>}
      <TransactionForm {...data} transaction={original ?? data.transaction} initialStatus={status} confirming={confirming} offline={!!snapshot}
        categoryClient={client} lastServerDate={lastServerDate} isSaving={isSaving || syncing} saveError={saveError} onSave={handleSave} />
    </>
  )
}

export default function TransactionEditorPage({ confirming = false, ...props }: OfflinePageProps & { confirming?: boolean; queueTransaction?: QueueTransaction; queueTransactionChange?: QueueTransactionChange }) {
  const { transactionId } = useParams()
  const [params] = useSearchParams()
  const initialStatus = !transactionId && params.get('plan') === '1' ? 'planned' : 'confirmed'
  const afterSavePath = confirming && params.get('from') === 'reminders' ? '/' : undefined
  return <TransactionEditor key={confirming ? `confirm-${transactionId}` : transactionId ?? initialStatus} {...props}
    transactionId={transactionId} initialStatus={initialStatus} confirming={confirming} afterSavePath={afterSavePath} />
}
