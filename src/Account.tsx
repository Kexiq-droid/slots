import { useState, useEffect } from 'react'
import { Notifications, type Inbox } from './Notifications'
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarCheck2,
  Check,
  ChevronRight,
  Clock3,
  Plus,
  Globe2,
  Settings2,
  Link2,
  CalendarDays,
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
import { AdminCalendar, Popup } from './AdminCalendar'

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
      location.assign(admin ? (signup ? '/admin?settings' : '/admin') : '/my-bookings')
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

function Details({ item }: { item: RecordItem }) {
  return (
    <div className="details">
      <h3>{item.business}</h3>
      <div>
        <Clock3 />
        {dayMonth(item.startsAt, item.timezone)}, {interval(item.startsAt, item.timezone)} ·{' '}
        {zoneLabel(item.timezone)}
      </div>
      {item.previousStartsAt && (
        <small>
          Перенесено с {dayMonth(item.previousStartsAt, item.timezone)},{' '}
          {interval(item.previousStartsAt, item.timezone)}
        </small>
      )}
      <div>
        <Users />
        {item.bookingFormat === 'group' ? 'Групповая' : 'Индивидуальная'}
      </div>
    </div>
  )
}
export function MyBookings({ inbox }: { inbox: Inbox }) {
  const { error, reload } = inbox
  const data = inbox.data?.bookings
  const [history, historyMode] = useState(false)
  const [focus, highlight] = useState<{ id: string }>()
  useEffect(() => {
    if (!focus) return
    const node = document.getElementById('booking-' + focus.id)
    node?.focus({ preventScroll: true })
    node?.scrollIntoView({ block: 'nearest' })
    const timer = setTimeout(() => highlight(undefined), 4500)
    return () => clearTimeout(timer)
  }, [focus])
  const [pending, setPending] = useState<RecordItem>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  if (!data)
    return error ? (
      <section className="card loading">
        <Note error={error} />
        <a href="/my-bookings">Открыть кабинет заново</a>
      </section>
    ) : (
      <Loading />
    )
  const future = (b: RecordItem) => b.status === 'confirmed' && Date.parse(b.startsAt) > Date.now()
  const upcoming = data.filter(future),
    past = data.filter((b) => !future(b)).reverse()
  const items = history ? past : upcoming
  const cancel = async () => {
    setBusy(true)
    setProblem('')
    try {
      if (!pending) return
      await api('/client/bookings/' + pending.id + '/cancel', { expectedStartsAt: pending.startsAt })
      reload()
      setPending(undefined)
    } catch (e) {
      reload()
      setPending(undefined)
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
      <Notifications
        inbox={inbox}
        show={(b) => {
          historyMode(!future(b))
          highlight({ id: b.id })
          setPending(undefined)
        }}
      />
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
          <div
            key={item.id}
            id={'booking-' + item.id}
            tabIndex={-1}
            className={'card item' + (focus?.id === item.id ? ' selected-booking' : '')}
          >
            <span className="symbol">
              <CalendarCheck2 />
            </span>
            <Details item={item} />
            <span className={'badge ' + (item.status === 'cancelled' ? 'gray' : '')}>
              {item.status === 'cancelled' ? 'Отменена' : 'Подтверждена'}
            </span>
            {!history &&
              (pending?.id === item.id && pending.startsAt === item.startsAt ? (
                <div className="confirm">
                  <button className="danger" disabled={busy} onClick={cancel}>
                    Да, отменить
                  </button>
                  <button className="secondary" disabled={busy} onClick={() => setPending(undefined)}>
                    Назад
                  </button>
                </div>
              ) : (
                <button className="secondary" onClick={() => setPending(item)}>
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
  const { data, error, reload, refreshing } = useLoad<Settings>('/admin/schedule?scope=all', 12000)
  const [settings, configure] = useState(new URLSearchParams(location.search).has('settings'))
  const [sharing, share] = useState(false)
  if (!data)
    return error ? (
      <section className="card loading">
        <Note error={error} />
        <a href="/admin">Открыть кабинет заново</a>
      </section>
    ) : (
      <Loading />
    )
  const link = location.origin + data.publicUrl
  const preview = (
    <a className="secondary" href={data.publicUrl}>
      Предпросмотр <ArrowUpRight size={17} />
    </a>
  )
  function toggle() {
    window.history.replaceState(null, '', settings ? '/admin' : '/admin?settings')
    configure(!settings)
  }
  return (
    <div className="admin-home">
      <div className="title admin-title">
        <div>
          <h1>{settings ? 'Настройки календаря' : 'Календарь записей'}</h1>
          <div className="admin-sub">
            <b>{data.business}</b>
            <span>
              <Globe2 size={15} />
              {zoneLabel(data.timezone)}
            </span>
          </div>
        </div>
        <div className="admin-actions">
          <button className="secondary" onClick={toggle}>
            {settings ? (
              <>
                <CalendarDays size={17} />К записям
              </>
            ) : (
              <>
                <Settings2 size={17} />
                Настройки
              </>
            )}
          </button>
          {settings ? (
            preview
          ) : (
            <button className="secondary" onClick={() => share(true)}>
              <Link2 size={18} />
              Ссылка для записи
            </button>
          )}
        </div>
      </div>
      <Note error={error} />
      <div hidden={settings}>
        <AdminCalendar
          key={data.slug + data.timezone}
          settings={data}
          reload={reload}
          refreshing={refreshing}
        />
      </div>
      <div hidden={!settings}>
        <div className="admin-layout">
          <Editor key={data.slug} initial={data} reload={reload} />
          <div className="card form">
            <h2>Ссылка для записи</h2>
            <CopyLink url={link} />
            <p>Ссылка останется прежней при изменении расписания. Уже созданные записи сохранятся.</p>
            {location.hostname === 'slots.2alexs.ru' && (
              <small>Откройте ссылку в этом же браузере, чтобы увидеть изменения на демостенде.</small>
            )}
          </div>
        </div>
      </div>
      {sharing && (
        <Popup title="Ссылка для записи" close={() => share(false)}>
          <CopyLink url={link} />
          {preview}
          {location.hostname === 'slots.2alexs.ru' && (
            <small>На демостенде изменения видны только в этом браузере.</small>
          )}
        </Popup>
      )}
    </div>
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
