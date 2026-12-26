import { useState } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarCheck2,
  Check,
  ChevronRight,
  Clock3,
  Plus,
  Users,
} from 'lucide-react'
import {
  api,
  dayMonth,
  defaultZone,
  demoPhone,
  interval,
  message,
  useLoad,
  weekdays,
  zoneLabel,
  zones,
  type RecordItem,
  type Rule,
  type Settings,
} from './api'
import { Code, ContactFields, CopyLink, Loading, Note, Submit } from './common'

export function Auth({ admin }: { admin: boolean }) {
  const [signup, register] = useState(false)
  const [person, change] = useState({ firstName: '', lastName: '', phone: '' })
  const [businessName, setBusiness] = useState('')
  const [verify, confirm] = useState(false)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async () => {
    setError('')
    if (!verify) {
      confirm(true)
      return
    }
    setBusy(true)
    try {
      const payload = signup
        ? { ...person, businessName, timezone: defaultZone, code }
        : { phone: person.phone, code }
      await api(admin ? '/auth/admin/register' : '/auth/client/verify', payload)
      location.assign(admin ? '/admin' : '/my-bookings')
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  return (
    <div className="narrow">
      <form
        className="card form"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        {verify && (
          <button
            type="button"
            className="back"
            onClick={() => {
              confirm(false)
              setError('')
              setCode('')
            }}
          >
            <ArrowLeft size={17} />
            Изменить данные
          </button>
        )}
        <h1>
          {verify
            ? 'Подтвердите телефон'
            : admin
              ? signup
                ? 'Новый календарь'
                : 'Кабинет админа'
              : 'Мои записи'}
        </h1>
        {verify ? (
          <>
            <p>
              Номер телефона <b>{person.phone}</b>
            </p>
            <Code value={code} set={setCode} />
          </>
        ) : (
          <>
            {admin && (
              <div className="tabs">
                <button type="button" aria-pressed={!signup} onClick={() => register(false)}>
                  Вход
                </button>
                <button type="button" aria-pressed={signup} onClick={() => register(true)}>
                  Регистрация
                </button>
              </div>
            )}
            <ContactFields person={person} change={change} names={signup} />
            {signup ? (
              <label>
                Название бизнеса <small>Необязательно</small>
                <input
                  maxLength={150}
                  value={businessName}
                  onChange={(e) => setBusiness(e.target.value)}
                />
              </label>
            ) : (
              <div className="examples">
                <small>Быстрый ввод для демо</small>
                {(admin ? ['+7 999 000-00-01', '+7 999 000-00-02'] : [demoPhone]).map((phone, i) => (
                  <button type="button" key={phone} onClick={() => change({ ...person, phone })}>
                    <span>{admin ? (i ? 'Анна Миронова' : 'Студия Баланс') : 'Анна Смирнова'}</span>
                    <b>{phone}</b>
                    <ChevronRight size={16} />
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        <Note error={error} />
        <Submit busy={busy} text={verify ? (signup ? 'Создать календарь' : 'Войти') : 'Продолжить'} />
      </form>
    </div>
  )
}

function Details({ item, admin = false }: { item: RecordItem; admin?: boolean }) {
  return (
    <div className="details">
      <h3>{admin ? item.client : item.business}</h3>
      <div>
        <Clock3 />
        {dayMonth(item.startsAt, item.timezone)}, {interval(item.startsAt, item.timezone)} ·{' '}
        {zoneLabel(item.timezone)}
      </div>
      <div>
        <Users />
        {item.bookingFormat === 'group' ? 'Групповая' : 'Индивидуальная'}
        {admin && ' · ' + item.phone}
      </div>
    </div>
  )
}
export function MyBookings() {
  const { data, error, reload } = useLoad<RecordItem[]>('/client/bookings', 20000)
  const [history, historyMode] = useState(false)
  const [pending, setPending] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  if (!data) return <Loading error={error} />
  const future = (b: RecordItem) => b.status === 'confirmed' && Date.parse(b.startsAt) > Date.now()
  const upcoming = data.filter(future),
    past = data.filter((b) => !future(b)).reverse()
  const items = history ? past : upcoming
  const cancel = async () => {
    setBusy(true)
    setProblem('')
    try {
      await api('/client/bookings/' + pending + '/cancel', {})
      reload()
      setPending('')
    } catch (e) {
      setProblem(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="title">
        <h1>Мои записи</h1>
        <a className="primary" href="/">
          <Plus size={18} />
          Записаться
        </a>
      </div>
      <div className="tabs">
        <button aria-pressed={!history} onClick={() => historyMode(false)}>
          Предстоящие · {upcoming.length}
        </button>
        <button aria-pressed={history} onClick={() => historyMode(true)}>
          История · {past.length}
        </button>
      </div>
      <Note error={error || problem} />
      <div className="list">
        {!items.length && <div className="card empty">Здесь пока нет записей</div>}
        {items.map((item) => (
          <div key={item.id} className="card item">
            <span className="symbol">
              <CalendarCheck2 />
            </span>
            <Details item={item} />
            <span className={'badge ' + (item.status === 'cancelled' ? 'gray' : '')}>
              {item.status === 'cancelled' ? 'Отменена' : 'Подтверждена'}
            </span>
            {!history &&
              (pending === item.id ? (
                <div className="confirm">
                  <button className="danger" disabled={busy} onClick={cancel}>
                    Да, отменить
                  </button>
                  <button className="secondary" disabled={busy} onClick={() => setPending('')}>
                    Назад
                  </button>
                </div>
              ) : (
                <button className="secondary" onClick={() => setPending(item.id)}>
                  Отменить запись
                </button>
              ))}
          </div>
        ))}
      </div>
    </>
  )
}

export function Admin() {
  const { data, error, reload } = useLoad<Settings>('/admin/schedule', 12000)
  if (!data) return <Loading error={error} />
  return (
    <>
      <div className="title">
        <h1>{data.business}</h1>
        <a className="secondary" href={data.publicUrl}>
          Предпросмотр <ArrowUpRight size={17} />
        </a>
      </div>
      <Note error={error} />
      <div className="admin-layout">
        <Editor initial={data} reload={reload} />
        <div className="stack">
          <div className="card form">
            <h2>Ссылка для записи</h2>
            <CopyLink url={location.origin + data.publicUrl} />
          </div>
          <div className="card form">
            <h2>Ближайшие записи · {data.bookings.length}</h2>
            {data.bookings.map((item) => (
              <Details key={item.id} item={item} admin />
            ))}
            {!data.bookings.length && <p>Пока нет записей. Поделитесь ссылкой с клиентами.</p>}
          </div>
        </div>
      </div>
    </>
  )
}
function Editor({ initial, reload }: { initial: Settings; reload: () => void }) {
  const [edit, change] = useState(initial)
  const [problem, setProblem] = useState('')
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const update = (patch: Partial<Settings>) => {
    change({ ...edit, ...patch })
    setSaved(false)
  }
  const group = edit.bookingFormat === 'group'
  const rule = (day: number, r?: Rule) =>
    update({ rules: [...edit.rules.filter((x) => x.dayOfWeek !== day), ...(r ? [r] : [])] })
  const save = async () => {
    setProblem('')
    setBusy(true)
    try {
      const { timezone, bookingFormat, maxParticipants, rules, webhookUrl } = edit
      await api(
        '/admin/schedule',
        { timezone, bookingFormat, maxParticipants, rules, webhookUrl },
        'PUT',
      )
      setSaved(true)
      reload()
    } catch (e) {
      setProblem(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="card form"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <h2>Расписание</h2>
      <label>
        Часовой пояс
        <select value={edit.timezone} onChange={(e) => update({ timezone: e.target.value })}>
          {zones.map((x) => (
            <option key={x} value={x}>
              {zoneLabel(x)}
            </option>
          ))}
        </select>
      </label>
      <div className="rules">
        {weekdays.map((day, i) => {
          const dayOfWeek = i + 1,
            r = edit.rules.find((x) => x.dayOfWeek === dayOfWeek)
          return (
            <div key={day} className="rule">
              <label>
                <input
                  type="checkbox"
                  checked={!!r}
                  onChange={(e) =>
                    rule(
                      dayOfWeek,
                      e.target.checked ? { dayOfWeek, startHour: 9, endHour: 18 } : undefined,
                    )
                  }
                />
                {day}
              </label>
              {r ? (
                (['startHour', 'endHour'] as const).map((field, k) => (
                  <select
                    key={field}
                    aria-label={day + (k ? ' до' : ' с')}
                    value={r[field]}
                    onChange={(e) => rule(dayOfWeek, { ...r, [field]: Number(e.target.value) })}
                  >
                    {Array.from({ length: 24 }, (_, n) => n + k).map((n) => (
                      <option key={n} value={n}>
                        {String(n).padStart(2, '0')}:00
                      </option>
                    ))}
                  </select>
                ))
              ) : (
                <small>Выходной</small>
              )}
            </div>
          )
        })}
      </div>
      <div className="tabs">
        <button
          type="button"
          aria-pressed={!group}
          onClick={() => update({ bookingFormat: 'individual', maxParticipants: 1 })}
        >
          Индивидуальная
        </button>
        <button
          type="button"
          aria-pressed={group}
          onClick={() =>
            update({ bookingFormat: 'group', maxParticipants: group ? edit.maxParticipants : 5 })
          }
        >
          Группа
        </button>
      </div>
      {group && (
        <label>
          Количество мест
          <input
            type="number"
            min={2}
            max={1000}
            required
            value={edit.maxParticipants || ''}
            onChange={(e) => update({ maxParticipants: Number(e.target.value) })}
          />
        </label>
      )}
      <label>
        URL вебхука
        <input
          type="url"
          placeholder="Локальный приёмник"
          value={edit.webhookUrl}
          onChange={(e) => update({ webhookUrl: e.target.value })}
        />
        <small>Оставьте пустым для локальной проверки.</small>
      </label>
      <Note error={problem} />
      <button className="primary" disabled={busy}>
        {saved ? (
          <>
            <Check size={18} />
            Сохранено
          </>
        ) : (
          'Сохранить расписание'
        )}
      </button>
    </form>
  )
}
