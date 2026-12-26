import { Copy, Check, ArrowRight, LoaderCircle, AlertCircle } from 'lucide-react'
import { useState } from 'react'
import type { Contact } from './api'

export function Note({ error }: { error: string }) {
  return error ? (
    <div role="alert" className="alert">
      <AlertCircle size={18} />
      {error}
    </div>
  ) : null
}
export function Loading({ error = '' }: { error?: string }) {
  return (
    <section className="card loading">
      {error ? (
        <>
          <Note error={error} />
          <a href="/">К календарю</a>
        </>
      ) : (
        <>
          <LoaderCircle className="spin" />
          Загрузка…
        </>
      )}
    </section>
  )
}
export function Submit({ busy, text }: { busy: boolean; text: string }) {
  return (
    <button className="primary" disabled={busy}>
      {busy ? (
        <LoaderCircle className="spin" size={18} />
      ) : (
        <>
          {text}
          <ArrowRight size={18} />
        </>
      )}
    </button>
  )
}
export function ContactFields({
  person,
  change,
  names = true,
}: {
  person: Contact
  change: (p: Contact) => void
  names?: boolean
}) {
  return (
    <>
      {names && (
        <div className="pair">
          <label>
            Имя
            <input
              required
              maxLength={100}
              autoComplete="given-name"
              placeholder="Анна"
              value={person.firstName}
              onChange={(e) => change({ ...person, firstName: e.target.value })}
            />
          </label>
          <label>
            Фамилия
            <input
              required
              maxLength={100}
              autoComplete="family-name"
              placeholder="Смирнова"
              value={person.lastName}
              onChange={(e) => change({ ...person, lastName: e.target.value })}
            />
          </label>
        </div>
      )}
      <label>
        Телефон
        <input
          type="tel"
          required
          autoComplete="tel"
          placeholder="+7 999 000-00-00"
          value={person.phone}
          onChange={(e) => change({ ...person, phone: e.target.value })}
        />
      </label>
    </>
  )
}
export function Code({ value, set }: { value: string; set: (s: string) => void }) {
  return (
    <label>
      Код подтверждения
      <input
        required
        autoFocus
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{4}"
        className="otp"
        placeholder="••••"
        maxLength={4}
        value={value}
        onChange={(e) => set(e.target.value.replace(/\D/g, ''))}
      />
      <small>
        Введите тестовый код <b>0000</b>. SMS не отправляется.
      </small>
    </label>
  )
}
export function CopyLink({ url }: { url: string }) {
  const [copied, set] = useState(false)
  const [error, setError] = useState('')
  return (
    <>
      <div className="copy">
        <input
          readOnly
          aria-label="Ссылка на календарь"
          onFocus={(e) => e.target.select()}
          value={url}
        />
        <button
          className="secondary"
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url)
              set(true)
              setTimeout(() => set(false), 2000)
            } catch {
              setError('Выделите ссылку и скопируйте вручную')
            }
          }}
        >
          {copied ? <Check size={18} /> : <Copy size={18} />}
          {copied ? 'Готово' : 'Копировать'}
        </button>
      </div>
      <Note error={error} />
    </>
  )
}
