import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowUpRight,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Copy,
  Check,
  Phone,
  RefreshCw,
  Search,
  Users,
  UserRound,
  X,
  CalendarOff,
  ChevronDown,
  Globe2,
  Plus,
  CalendarClock,
} from 'lucide-react'
import { BookingEditor, actionTitles, type Action, type Saved, type EditBooking } from './AdminActions'
import { dayMonth, interval, when, weekdays, zoneLabel, type Settings, type AdminBooking } from './api'
import {
  caption,
  capitalize,
  changeMonth,
  countLabel,
  dateRange,
  indexDiary,
  isWorkDay,
  labels,
  localDate,
  matches,
  noFilters,
  phase,
  phases,
  phoneLabel,
  shift,
  type Filters,
  type SlotGroup,
  type View,
} from './diary'
import './admin.css'

const views: Record<View, string> = { day: 'День', week: 'Неделя', month: 'Месяц', list: 'Список' }
const pad = (n: number) => String(n).padStart(2, '0')
const clock = (h: number) => pad(h) + ':00'
const fullDate = (iso: string, zone: string) =>
  when(
    iso,
    { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' },
    zone,
  )

export function Popup({
  title,
  children,
  close,
}: {
  title: string
  children: ReactNode
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      className="diary-dialog"
      aria-labelledby="dialog-title"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div className="dialog-inner">
        <div className="row">
          <h2 id="dialog-title">{title}</h2>
          <button className="icon" aria-label="Закрыть" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}

function Contact({
  edit,
  item,
  now,
  zone,
  active,
}: {
  item: AdminBooking
  now: number
  zone: string
  active: boolean
  edit: EditBooking
}) {
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)
  const state = phase(item, now)
  return (
    <article className={'attendee' + (active ? ' highlighted' : '')}>
      <div className="row">
        <strong>{item.client}</strong>
        <span className={'state ' + state}>{labels[state]}</span>
      </div>
      <div className="contact-line">
        <a href={'tel:' + item.phone}>
          <Phone size={15} />
          {phoneLabel(item.phone)}
        </a>
        <button
          className="icon"
          aria-label={'Скопировать номер ' + item.client}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(item.phone)
              setCopied(true)
              setTimeout(() => setCopied(false), 2000)
            } catch {
              setFailed(true)
            }
          }}
        >
          {copied ? <Check /> : <Copy />}
        </button>
        {failed && <small>Выделите номер вручную</small>}
      </div>
      <small>Создана {fullDate(item.createdAt, zone)}</small>
      {item.previousStartsAt && <small>Перенесена с {fullDate(item.previousStartsAt, zone)}</small>}
      {item.cancelledAt && <small>Отменена {fullDate(item.cancelledAt, zone)}</small>}
      {item.timezone !== zone && (
        <small>
          При записи — {fullDate(item.startsAt, item.timezone)} · {zoneLabel(item.timezone)}
        </small>
      )}
      {state === 'next' && (
        <div className="attendee-actions">
          <button className="clear" onClick={() => edit({ kind: 'move', item })}>
            <CalendarClock size={15} />
            Перенести
          </button>
          <button className="clear cancel-visit" onClick={() => edit({ kind: 'cancel', item })}>
            Отменить запись
          </button>
        </div>
      )}
    </article>
  )
}

type OpenSlot = (slot: SlotGroup, clientId?: string) => void
function SlotInfo({
  edit,
  slot,
  zone,
  now,
  selected,
  close,
}: {
  slot: SlotGroup
  edit: EditBooking
  zone: string
  now: number
  selected?: string
  close: () => void
}) {
  const [filter, setFilter] = useState('')
  const info = slot.all[0]
  const matched = new Set(slot.visible.map((b) => b.id))
  const priority = (a: AdminBooking) => (a.id === selected ? 0 : matched.has(a.id) ? 1 : 2)
  const participants = slot.all
    .filter((b) => matches(b, { ...noFilters, query: filter }, now))
    .sort(
      (a, b) =>
        priority(a) - priority(b) ||
        a.status.localeCompare(b.status) * -1 ||
        a.client.localeCompare(b.client, 'ru'),
    )
  const formats = Array.from(
    new Set(slot.all.map((b) => (b.bookingFormat === 'group' ? 'Групповая' : 'Индивидуальная'))),
  )
  return (
    <Popup title={caption(slot.day, 'day')} close={close}>
      <div className="visit-meta">
        <span>
          <Clock3 />
          {interval(slot.start, zone)}
        </span>
        <span>
          <Globe2 />
          {zoneLabel(zone)}
        </span>
      </div>
      <div className="visit-stat">
        <span>{formats.join(' / ')}</span>
        <b>
          Занято {info.bookedCount} из {info.capacity}
        </b>
      </div>
      {slot.all.length > info.bookedCount && (
        <small>Отменено записей — {slot.all.length - info.bookedCount}</small>
      )}
      {info.bookedCount > info.capacity && (
        <small>Лимит уменьшен. Ранее созданные записи сохранены.</small>
      )}
      {Date.parse(slot.start) > now && info.bookedCount < info.capacity && (
        <button
          className="secondary add-attendee"
          onClick={() => edit({ kind: 'add', day: slot.day, clock: slot.clock })}
        >
          <Plus size={16} />
          Добавить клиента
        </button>
      )}
      {slot.all.length > 6 && (
        <input
          type="search"
          aria-label="Найти участника"
          placeholder="Найти участника"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      )}
      <div className="attendees">
        {participants.map((item) => (
          <Contact
            edit={edit}
            item={item}
            zone={zone}
            now={now}
            key={item.id}
            active={item.id === selected || (matched.size < slot.all.length && matched.has(item.id))}
          />
        ))}
        {!participants.length && <p>Нет совпадений</p>}
      </div>
    </Popup>
  )
}

function tone(slot: SlotGroup, now: number) {
  const b = slot.visible.find((b) => b.status === 'confirmed') ?? slot.visible[0]
  const state = phase(b, now)
  if (state === 'next' && b.bookedCount >= b.capacity) return 'full'
  return state
}
const slotStates = {
  next: 'Предстоит',
  live: 'Идёт сейчас',
  past: 'Завершено',
  full: 'Нет мест',
  cancelled: 'Отмена',
}
function summary(slot: SlotGroup) {
  const clients = slot.visible.filter((b) => b.status === 'confirmed')
  const cancelled = slot.visible.length - clients.length
  return { clients, cancelled, names: clients.length ? clients : slot.visible }
}
function SlotButton({ slot, now, open }: { slot: SlotGroup; now: number; open: OpenSlot }) {
  const { clients, cancelled, names } = summary(slot)
  const b = names[0]
  const group = b.bookingFormat === 'group' || b.bookedCount > 1
  const state = tone(slot, now)
  const label = names.length > 1 ? 'Группа' : b.client
  const description = [
    dayMonth(slot.day),
    slot.clock,
    slotStates[state],
    label,
    'Занято ' + b.bookedCount + ' из ' + b.capacity,
  ].join(', ')
  return (
    <button
      className={'visit ' + state}
      onClick={() => open(slot)}
      aria-label={description}
      title={
        description +
        ' · ' +
        names
          .slice(0, 6)
          .map((b) => b.client)
          .join(', ')
      }
    >
      <span>
        <b>{slot.clock}</b>
        {group && state !== 'cancelled' && (
          <small>
            <Users size={12} />
            {b.bookedCount}/{b.capacity}
          </small>
        )}
        {!group && <UserRound size={14} />}
      </span>
      <strong>{label}</strong>
      {cancelled > 0 && (
        <em>{clients.length || cancelled > 1 ? 'Отменено · ' + cancelled : 'Отмена'}</em>
      )}
    </button>
  )
}

type Board = {
  add?: EditBooking
  settings: Settings
  now: number
  byDay: Map<string, SlotGroup[]>
  open: OpenSlot
  days: string[]
  today: string
  goDay: (date: string) => void
}
function Week({ settings, now, byDay, open, days, today, goDay, add }: Board) {
  const cells = days.map((day) => {
    const groups = byDay.get(day) ?? []
    const hours = new Map<number, SlotGroup[]>()
    for (const g of groups) hours.set(g.hour, [...(hours.get(g.hour) ?? []), g])
    return { day, hours, rule: isWorkDay(day, settings.rules) }
  })
  const bounds = cells.flatMap(({ hours, rule }) => [
    ...hours.keys(),
    ...(rule ? [rule.startHour, rule.endHour - 1] : []),
  ])
  const low = bounds.length ? Math.min(...bounds) : 9
  const high = bounds.length ? Math.max(...bounds) : 17
  const current = when(
    new Date(now).toISOString(),
    { hour: '2-digit', minute: '2-digit' },
    settings.timezone,
  )
  const [h, m] = current.split(':').map(Number)
  return (
    <div className="week-grid">
      <div className="week-line week-head">
        <span className="axis">
          <Clock3 size={16} />
        </span>
        {days.map((day, i) => (
          <button
            onClick={() => goDay(day)}
            key={day}
            aria-label={'Показать ' + dayMonth(day)}
            aria-current={day === today ? 'date' : undefined}
          >
            <span>{weekdays[i]}</span>
            <b>{Number(day.slice(8))}</b>
          </button>
        ))}
      </div>
      {Array.from({ length: high - low + 1 }, (_, i) => i + low).map((hour) => (
        <div key={hour} className="week-line">
          <time className="axis">{clock(hour)}</time>
          {cells.map(({ day, hours, rule }) => {
            const active = rule && hour >= rule.startHour && hour < rule.endHour
            return (
              <div
                key={day}
                className={'hour-cell' + (active ? '' : ' off-hours') + (day === today ? ' today' : '')}
              >
                {hours.get(hour)?.map((g) => (
                  <SlotButton key={g.start} slot={g} now={now} open={open} />
                ))}
                {add &&
                  active &&
                  !hours.has(hour) &&
                  day <= shift(today, 13) &&
                  (day > today || (day === today && hour > h)) && (
                    <button
                      className="quick-add"
                      aria-label={'Добавить запись на ' + dayMonth(day) + ', ' + clock(hour)}
                      onClick={() => add({ kind: 'add', day, clock: clock(hour) })}
                    >
                      <Plus size={17} />
                      {clock(hour)}
                    </button>
                  )}
                {day === today && hour === h && (
                  <div
                    className="now-line"
                    title={'Сейчас ' + current}
                    style={{ top: (m / 60) * 100 + '%' }}
                  />
                )}
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )
}
function Month({ byDay, days, today, goDay, now, date }: Board & { date: string }) {
  return (
    <div className="month-grid">
      {weekdays.map((d) => (
        <span key={d}>{d}</span>
      ))}
      {days.map((day) => {
        const groups = byDay.get(day) ?? []
        const count = groups.reduce((sum, g) => sum + g.visible.length, 0)
        return (
          <button
            key={day}
            onClick={() => goDay(day)}
            aria-label={dayMonth(day) + ', ' + countLabel(count)}
            className={date.slice(0, 7) === day.slice(0, 7) ? '' : 'adjacent'}
            aria-current={day === today ? 'date' : undefined}
          >
            <span className="month-number">
              <b>{Number(day.slice(8))}</b>
              {!!count && <small>{count}</small>}
            </span>
            {groups.slice(0, 2).map((g) => {
              const { names } = summary(g)
              return (
                <span className={'mini-visit ' + tone(g, now)} key={g.start}>
                  {g.clock} · {names.length === 1 ? names[0].client : countLabel(names.length)}
                </span>
              )
            })}
            {groups.length > 2 && <em>Ещё {groups.length - 2}</em>}
          </button>
        )
      })}
    </div>
  )
}
function Day({ byDay, settings, open, date, now }: Board & { date: string }) {
  const groups = byDay.get(date) ?? []
  const rule = isWorkDay(date, settings.rules)
  return (
    <div className="day-agenda">
      <div className="agenda-caption">
        <b>{capitalize(when(date, { weekday: 'long', day: 'numeric', month: 'long' }))}</b>
        <span>{rule ? 'Приём ' + clock(rule.startHour) + '–' + clock(rule.endHour) : 'Выходной'}</span>
      </div>
      {!groups.length && (
        <div className="no-visits">
          <CalendarOff />
          На этот день записей нет
        </div>
      )}
      {groups.map((g) => {
        const first = g.all[0]
        const state = tone(g, now)
        const { names, clients, cancelled } = summary(g)
        return (
          <button key={g.start} className={'day-visit ' + state} onClick={() => open(g)}>
            <span className="slot-time">
              {interval(g.start, settings.timezone)}
              <small>{slotStates[state]}</small>
            </span>
            <span className="day-names">
              {names.slice(0, 4).map((b) => (
                <span className={b.status === 'cancelled' ? 'struck' : ''} key={b.id}>
                  {b.client}
                </span>
              ))}
              {names.length > 4 && <small>Ещё {names.length - 4}</small>}
              {clients.length > 0 && cancelled > 0 && <small>Отменено · {cancelled}</small>}
            </span>
            <span className="day-seats">
              <Users size={16} />
              {first.bookedCount} из {first.capacity}
            </span>
            <ChevronRight size={17} />
          </button>
        )
      })}
    </div>
  )
}

function Register({
  records,
  zone,
  open,
  slots,
  now,
}: {
  records: AdminBooking[]
  zone: string
  open: OpenSlot
  slots: Map<string, SlotGroup>
  now: number
}) {
  const [size, limit] = useState(40)
  const [order, setOrder] = useState<'upcoming' | 'asc' | 'desc'>('upcoming')
  const sorted = [...records].sort((a, b) => {
    const x = Date.parse(a.startsAt),
      y = Date.parse(b.startsAt)
    if (order === 'asc') return x - y
    if (order === 'desc') return y - x
    const aNext = ['next', 'live'].includes(phase(a, now)),
      bNext = ['next', 'live'].includes(phase(b, now))
    if (aNext !== bNext) return aNext ? -1 : 1
    return aNext ? x - y : y - x
  })
  return (
    <div className="ledger">
      <div className="ledger-header">
        <select
          aria-label="Порядок записей"
          value={order}
          onChange={(e) => setOrder(e.target.value as typeof order)}
        >
          <option value="upcoming">Сначала ближайшие</option>
          <option value="asc">Сначала ранние</option>
          <option value="desc">Сначала поздние</option>
        </select>
        <span>Клиент</span>
        <span>Формат</span>
        <span>Статус</span>
      </div>
      {!records.length && (
        <div className="no-visits">
          <CalendarOff />
          Записей не найдено
        </div>
      )}
      {sorted.slice(0, size).map((item) => {
        const slot = slots.get(item.startsAt)!
        const state = phase(item, now)
        return (
          <button className="ledger-row" key={item.id} onClick={() => open(slot, item.id)}>
            <span>
              <strong>{caption(slot.day, 'day')}</strong>
              <small>{interval(item.startsAt, zone)}</small>
            </span>
            <span>
              <strong>{item.client}</strong>
              <small>{phoneLabel(item.phone)}</small>
            </span>
            <span>{item.bookingFormat === 'group' ? 'Групповая' : 'Индивидуальная'}</span>
            <span className={'state ' + state}>{labels[state]}</span>
            <ChevronRight size={17} />
          </button>
        )
      })}
      {sorted.length > size && (
        <button className="secondary more" onClick={() => limit(size + 40)}>
          Показать ещё · {sorted.length - size}
        </button>
      )}
    </div>
  )
}

export function AdminCalendar({
  settings,
  reload,
  refreshing,
}: {
  settings: Settings
  reload: () => void
  refreshing: boolean
}) {
  const { timezone, bookings } = settings
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000)
    return () => clearInterval(timer)
  }, [])
  const today = localDate(new Date(now).toISOString(), timezone)
  const [date, selectDate] = useState(today)
  const [view, setView] = useState<View>('week')
  const [filter, apply] = useState<Filters>(noFilters)
  const [from, setFrom] = useState(''),
    [to, setTo] = useState('')
  const [selection, choose] = useState<{ start: string; id?: string }>()
  const [action, edit] = useState<Action>()
  const [busy, setBusy] = useState(false)
  const [notice, announce] = useState<Saved>()
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => announce(undefined), 6000)
    return () => clearTimeout(timer)
  }, [notice])
  const { records, slots, byDay } = useMemo(
    () => indexDiary(bookings, timezone, filter, now),
    [bookings, timezone, filter, now],
  )
  const days = dateRange(date, view)
  const visible = records.filter((b) => {
    const day = slots.get(b.startsAt)!.day
    if (view === 'list') return (!from || day >= from) && (!to || day <= to)
    return view === 'month'
      ? day.slice(0, 7) === date.slice(0, 7)
      : day >= days[0] && day <= days.at(-1)!
  })
  const open: OpenSlot = (slot, id) => {
    announce(undefined)
    choose({ start: slot.start, id })
  }
  const cancelled = visible.filter((b) => b.status === 'cancelled').length
  const selected = selection && slots.get(selection.start)
  const goDay = (day: string) => {
    selectDate(day)
    setView('day')
  }
  const move = (step: number) =>
    selectDate(
      view === 'month' ? changeMonth(date, step) : shift(date, (view === 'week' ? 7 : 1) * step),
    )
  const filtered = filter.query || filter.phase || filter.format || (view === 'list' && (from || to))
  const startEdit: EditBooking = (action) => {
    announce(undefined)
    edit(action)
  }
  const board = { settings, now, days, today, byDay, open, goDay, add: filtered ? undefined : startEdit }
  const listAll = () => {
    setView('list')
    setFrom('')
    setTo('')
  }
  const clear = () => {
    apply(noFilters)
    setFrom('')
    setTo('')
  }
  const finish = (result: Saved) => {
    edit(undefined)
    choose(undefined)
    if (action?.kind !== 'cancel') {
      const target = localDate(result.startsAt, timezone)
      selectDate(target)
      if (view === 'list' && ((from && from > target) || (to && to < target))) {
        setFrom('')
        setTo('')
      }
      if (filter.phase || filter.format || action?.kind === 'add') apply(noFilters)
    }
    announce(result)
    reload()
  }
  const next = records.find((b) => phase(b, now) === 'next' || phase(b, now) === 'live')
  const counts = days.map(
    (day) => byDay.get(day)?.reduce((total, g) => total + g.visible.length, 0) ?? 0,
  )
  return (
    <section className="card diary">
      <div className="diary-tools">
        <div className="period">
          {view !== 'list' && (
            <>
              <div className="arrows">
                <button className="icon" aria-label="Предыдущий период" onClick={() => move(-1)}>
                  <ChevronLeft />
                </button>
                <button className="icon" aria-label="Следующий период" onClick={() => move(1)}>
                  <ChevronRight />
                </button>
              </div>
              <label className="date-jump" title="Перейти к дате">
                {caption(date, view)}
                <ChevronDown size={16} />
                <input
                  aria-label="Перейти к дате"
                  type="date"
                  min="1000-01-01"
                  max="9998-12-31"
                  value={date}
                  onChange={(e) => {
                    if (e.target.value && e.target.validity.valid) selectDate(e.target.value)
                  }}
                />
              </label>
              <button className="today-btn" onClick={() => selectDate(today)}>
                Сегодня
              </button>
            </>
          )}
          {view === 'list' && <h2>Все записи</h2>}
        </div>
        <div className="tabs view-tabs">
          {(Object.keys(views) as View[]).map((v) => (
            <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>
              {views[v]}
            </button>
          ))}
        </div>
        <button
          className="primary create-visit"
          onClick={() => startEdit({ kind: 'add', day: view === 'list' ? from || today : date })}
        >
          <Plus size={17} />
          Добавить запись
        </button>
      </div>
      <div className="diary-filters">
        <div className="find">
          <Search size={17} />
          <input
            aria-label="Поиск по имени или телефону"
            placeholder="Имя или телефон"
            value={filter.query}
            onChange={(e) => apply({ ...filter, query: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') listAll()
            }}
          />
          {filter.query && (
            <button aria-label="Очистить поиск" onClick={() => apply({ ...filter, query: '' })}>
              <X size={15} />
            </button>
          )}
        </div>
        <select
          aria-label="Статус записи"
          value={filter.phase}
          onChange={(e) => apply({ ...filter, phase: e.target.value as Filters['phase'] })}
        >
          <option value="">Все статусы</option>
          {Object.entries(phases).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        <select
          aria-label="Формат записи"
          value={filter.format}
          onChange={(e) => apply({ ...filter, format: e.target.value as Filters['format'] })}
        >
          <option value="">Все форматы</option>
          <option value="group">Групповые</option>
          <option value="individual">Индивидуальные</option>
        </select>
        {filtered && (
          <button className="clear" onClick={clear}>
            Сбросить
          </button>
        )}
        <div className="diary-count">
          <span aria-live="polite">
            {countLabel(visible.length)}
            {cancelled > 0 && !filter.phase ? ' · отменено ' + cancelled : ''}
          </span>
          <button
            className="icon"
            title="Обновить записи"
            aria-label="Обновить записи"
            onClick={reload}
            disabled={refreshing}
          >
            <RefreshCw className={refreshing ? 'spin' : ''} />
          </button>
        </div>
      </div>
      {view === 'list' && (
        <div className="list-dates">
          <label>
            С
            <input
              type="date"
              aria-label="Начало периода"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label>
            По
            <input
              type="date"
              aria-label="Конец периода"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
          <button
            className="clear"
            onClick={() => {
              setFrom('')
              setTo('')
            }}
          >
            За всё время
          </button>
          {from && to && to < from && <small role="alert">Конец периода раньше начала</small>}
        </div>
      )}
      {view !== 'list' && (filtered || !visible.length) && (
        <div className="diary-hint">
          <span>
            {!visible.length ? 'В этом периоде записей нет' : 'Найдено за период — ' + visible.length}
          </span>
          <button onClick={listAll}>
            За всё время · {records.length}
            <ArrowUpRight size={14} />
          </button>
        </div>
      )}
      {view === 'week' && (
        <>
          <Week {...board} />
          <div className="short-week">
            <div className="mobile-days">
              {days.map((d, i) => (
                <button
                  key={d}
                  aria-label={dayMonth(d)}
                  aria-pressed={date === d}
                  onClick={() => selectDate(d)}
                >
                  {weekdays[i]}
                  <strong>{Number(d.slice(8))}</strong>
                  <small>{counts[i] || '–'}</small>
                </button>
              ))}
            </div>
            <Day {...board} date={date} />
          </div>
        </>
      )}
      {view === 'day' && <Day {...board} date={date} />}
      {view === 'month' && <Month {...board} date={date} />}
      {view === 'list' && (
        <Register records={visible} slots={slots} now={now} zone={timezone} open={open} />
      )}
      <div className="diary-bottom">
        {view === 'week' || view === 'month' ? (
          <div className="key">
            <span>Предстоит</span>
            <span>Нет мест</span>
            <span>Завершено</span>
            <span>Отмена</span>
            <span>Идёт сейчас</span>
          </div>
        ) : (
          <span>{zoneLabel(timezone)}</span>
        )}
        {next && (
          <button className="clear" onClick={() => goDay(slots.get(next.startsAt)!.day)}>
            <CalendarDays size={15} />
            Ближайшая · {dayMonth(next.startsAt, timezone)}, {slots.get(next.startsAt)!.clock}
          </button>
        )}
      </div>
      {notice && (
        <div role="status" className="booking-notice">
          <Check size={19} />
          <span>
            {notice.message}
            <small>
              {dayMonth(notice.startsAt, timezone)}, {interval(notice.startsAt, timezone)}
            </small>
          </span>
          {slots.get(notice.startsAt)?.all.some((b) => b.id === notice.id) && (
            <button
              className="clear"
              onClick={() => {
                choose({ start: notice.startsAt, id: notice.id })
                announce(undefined)
              }}
            >
              Открыть
            </button>
          )}
          <button aria-label="Скрыть уведомление" onClick={() => announce(undefined)}>
            <X size={16} />
          </button>
        </div>
      )}
      {action && (
        <Popup
          title={actionTitles[action.kind]}
          close={() => {
            if (!busy) edit(undefined)
          }}
        >
          <BookingEditor
            action={action}
            settings={settings}
            busy={busy}
            setBusy={setBusy}
            close={() => edit(undefined)}
            done={finish}
          />
        </Popup>
      )}
      {selected && !action && (
        <SlotInfo
          edit={startEdit}
          key={selected.start}
          slot={selected}
          zone={timezone}
          now={now}
          selected={selection?.id}
          close={() => choose(undefined)}
        />
      )}
    </section>
  )
}
