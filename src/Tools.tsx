import { useState } from 'react'
import { Activity, Check, ChevronDown, FlaskConical, Play, Webhook } from 'lucide-react'
import { api, message, useLoad } from './api'
import { Loading, Note } from './common'

interface Entry {
  id: string
  webhookId: string
  status: number
  valid: boolean
  receivedAt: string
  body: string
}
function pretty(body: string) {
  try {
    return JSON.stringify(JSON.parse(body), null, 2)
  } catch {
    return body
  }
}
export function Monitor() {
  const { data, error, reload, setData } = useLoad<{ logs: Entry[]; failing: boolean }>(
    '/mock-webhook-receiver/logs',
    2000,
  )
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  if (!data) return <Loading error={error} />
  const toggle = async () => {
    setBusy(true)
    setProblem('')
    setData({ ...data, failing: !data.failing })
    try {
      await api('/mock-webhook-receiver/config', { failing: !data.failing }, 'PATCH')
      reload()
    } catch (e) {
      setData(data)
      setProblem(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="title">
        <h1>Монитор вебхуков</h1>
        <label className="secondary">
          <input type="checkbox" checked={data.failing} onChange={toggle} disabled={busy} />
          Имитировать ошибку 500
        </label>
      </div>
      <div className="card form">
        <h2>
          <Webhook /> Локальный приёмник
        </h2>
        <p>
          {data.failing
            ? 'Приёмник отвечает ошибкой. Создайте запись и отключите сбой в течение минуты, чтобы увидеть повторную доставку.'
            : 'Каждая попытка доставки отображается отдельно. Нажмите на событие, чтобы посмотреть JSON.'}
        </p>
        <Note error={problem || error} />
        {!data.logs.length && <div className="empty">Событий пока нет</div>}
        {data.logs.map((entry) => (
          <details key={entry.id}>
            <summary>
              <span className={'badge ' + (entry.status === 200 ? '' : 'red')}>HTTP {entry.status}</span>
              <b>{new Date(entry.receivedAt).toLocaleString('ru-RU')}</b>
              <code>{entry.webhookId || 'Без ID'}</code>
              <span className={entry.valid ? 'ok' : 'fail'}>
                {entry.valid ? <Check size={16} /> : null} HMAC {entry.valid ? 'верна' : 'неверна'}
              </span>
              <ChevronDown size={18} />
            </summary>
            <pre>{pretty(entry.body)}</pre>
          </details>
        ))}
      </div>
    </>
  )
}

interface Outcome {
  results: { status: number; ms: number }[]
  booked: number
  confirmed: number
  events: number
}
export function Race() {
  const [outcome, set] = useState<Outcome>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async () => {
    setError('')
    set(undefined)
    setBusy(true)
    try {
      set(await api<Outcome>('/demo/race', {}))
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  const created = outcome?.results.filter((x) => x.status === 201).length,
    conflicts = outcome?.results.filter((x) => x.status === 409).length
  const correct =
    outcome &&
    created === 1 &&
    conflicts === 19 &&
    outcome.booked === 1 &&
    outcome.confirmed === 1 &&
    outcome.events === 1
  return (
    <>
      <div className="title">
        <h1>Тест гонки за место</h1>
        <button className="primary" onClick={run} disabled={busy}>
          <Play size={17} />
          {busy ? 'Проверяем…' : outcome ? 'Повторить тест' : 'Запустить тест'}
        </button>
      </div>
      <div className="card form">
        <h2>
          <Activity /> 20 клиентов · 1 место
        </h2>
        <p>
          Двадцать клиентов одновременно записываются на один час. Тест использует отдельный календарь в
          PostgreSQL. Ваши записи останутся без изменений.
        </p>
        <Note error={error} />
        <div className="race-grid">
          {Array.from({ length: 20 }, (_, i) => {
            const result = outcome?.results[i]
            return (
              <div key={i} className={result?.status === 201 ? 'winner' : ''}>
                <small>Клиент {i + 1}</small>
                <b>{result ? 'HTTP ' + result.status : busy ? '…' : '—'}</b>
                {result && <small>{result.ms} мс</small>}
              </div>
            )
          })}
        </div>
        {outcome && (
          <>
            <h3 className={correct ? 'ok' : 'fail'}>
              {correct ? (
                <>
                  <Check /> Лимит соблюдён
                </>
              ) : (
                'Обнаружено расхождение'
              )}
            </h3>
            <p aria-live="polite">
              Создано (201) — {created} · Конфликтов (409) — {conflicts}
            </p>
            <div className="summary">
              <FlaskConical size={18} />В базе занято {outcome.booked} из 1 · Подтверждено записей —{' '}
              {outcome.confirmed} · Событий — {outcome.events}
            </div>
          </>
        )}
      </div>
    </>
  )
}
