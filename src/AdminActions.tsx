import { useRef, useState } from 'react'
import { CalendarDays, ArrowRight, LoaderCircle } from 'lucide-react'
import {
  api,
  interval,
  dayMonth,
  when,
  time,
  message,
  useLoad,
  zoneLabel,
  type Calendar,
  type Settings,
  type AdminBooking,
} from './api'
import { ContactFields, Note } from './common'
import { localDate, phoneLabel } from './diary'

export type Action =
  { kind: 'add'; day: string; clock?: string } | { kind: 'move' | 'cancel'; item: AdminBooking }
export type EditBooking = (action: Action) => void
export type Saved = { message: string; startsAt: string; id: string }
export const actionTitles = { add: 'Новая запись', move: 'Перенос записи', cancel: 'Отмена записи' }
type Props = {
  action: Action
  settings: Settings
  busy: boolean
  setBusy: (busy: boolean) => void
  close: () => void
  done: (result: Saved) => void
}

function appointment(iso: string, zone: string) {
  return dayMonth(iso, zone) + ', ' + interval(iso, zone)
}

function Client({ item, zone }: { item: AdminBooking; zone: string }) {
  return (
    <div className="action-client">
      <strong>{item.client}</strong>
      <a href={'tel:' + item.phone}>{phoneLabel(item.phone)}</a>
      <span>
        <CalendarDays size={16} />
        {appointment(item.startsAt, zone)} · {zoneLabel(zone)}
      </span>
    </div>
  )
}

export function BookingEditor(props: Props) {
  const { action, settings, busy, setBusy, close, done } = props
  const [problem, fail] = useState('')
  if (action.kind !== 'cancel') return <PickTime {...props} action={action} />
  const item = action.item
  return (
    <>
      <Client item={item} zone={settings.timezone} />
      <p>
        Отменить запись этого клиента?{' '}
        {item.bookedCount > 1
          ? 'Остальные участники сохранят свои места.'
          : 'Запись останется в истории.'}
      </p>
      <Note error={problem} />
      <div className="action-footer">
        <button className="secondary" disabled={busy} onClick={close}>
          Назад
        </button>
        <button
          className="danger"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            try {
              await api('/admin/bookings/' + item.id + '/cancel', { expectedStartsAt: item.startsAt })
              done({ message: 'Запись отменена', id: item.id, startsAt: item.startsAt })
            } catch (e) {
              fail(message(e))
            } finally {
              setBusy(false)
            }
          }}
        >
          {busy ? 'Отменяем…' : 'Да, отменить'}
        </button>
      </div>
    </>
  )
}

function PickTime({ action, settings, busy, setBusy, close, done }: Props) {
  const { data, error, reload } = useLoad<Calendar>('/public/calendars/' + settings.slug, 15000)
  const [problem, fail] = useState('')
  const [contact, change] = useState({ firstName: '', lastName: '', phone: '' })
  const [day, pickDay] = useState('')
  const [start, pickStart] = useState<string>()
  const receipt = useRef<{ key: string; body: string } | null>(null)
  const zone = settings.timezone
  const item = action.kind === 'add' ? undefined : action.item
  const preferred = action.kind === 'add' ? action.day : localDate(action.item.startsAt, zone)
  const preferredClock = action.kind === 'add' ? action.clock : undefined
  const days = Object.entries(data?.days ?? {})
    .map(([date, list]) => ({
      date,
      list: list.filter((s) => s.free > 0 && s.startsAt !== item?.startsAt),
    }))
    .filter((d) => d.list.length > 0)
  const selected = day || days.find((d) => d.date === preferred)?.date || days[0]?.date || ''
  const times = days.find((d) => d.date === selected)?.list ?? []
  const value =
    start ??
    (selected === preferred && preferredClock
      ? times.find((t) => time(t.startsAt, zone) === preferredClock)?.startsAt
      : '')
  const chosen = times.find((t) => t.startsAt === value)
  const moving = !!item
  const submit = async () => {
    if (!chosen || busy || error) return
    fail('')
    setBusy(true)
    try {
      const startsAt = chosen.startsAt
      if (item) {
        await api('/admin/bookings/' + item.id + '/reschedule', {
          startsAt,
          expectedStartsAt: item.startsAt,
        })
        done({ message: 'Запись перенесена', id: item.id, startsAt })
      } else {
        const body = { ...contact, startsAt, scheduleSlug: settings.slug }
        const encoded = JSON.stringify(body)
        if (receipt.current?.body !== encoded)
          receipt.current = { key: crypto.randomUUID(), body: encoded }
        const { id } = await api<{ id: string }>('/admin/bookings', body, 'POST', {
          'Idempotency-Key': receipt.current.key,
        })
        done({ message: 'Запись добавлена', id, startsAt })
      }
    } catch (e) {
      fail(message(e))
      reload()
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="booking-edit"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      {item ? <Client item={item} zone={zone} /> : <ContactFields person={contact} change={change} />}
      <Note error={error || problem} />
      {error ? (
        <button type="button" className="clear" onClick={reload}>
          Обновить расписание
        </button>
      ) : !data ? (
        <span>Проверяем свободное время…</span>
      ) : !days.length ? (
        <p>В ближайшие 14 дней нет свободного времени.</p>
      ) : (
        <>
          <label>
            {moving ? 'Новая дата' : 'Дата занятия'}
            <select
              value={selected}
              onChange={(e) => {
                pickDay(e.target.value)
                pickStart('')
                fail('')
              }}
              disabled={busy}
            >
              {day && !times.length && (
                <option value={day} disabled>
                  {dayMonth(day)} · нет мест
                </option>
              )}
              {days.map((d) => (
                <option value={d.date} key={d.date}>
                  {when(d.date, { weekday: 'short', day: 'numeric', month: 'long' })}
                </option>
              ))}
            </select>
          </label>
          <div className="slot-choice">
            <b>{moving ? 'Новое время' : 'Время'}</b>
            <small>
              {zoneLabel(zone)} ·{' '}
              {data.bookingFormat === 'group' ? 'Группа до ' + data.maxParticipants : 'Индивидуально'}
            </small>
          </div>
          {preferredClock && !start && !chosen && (
            <small>Выбранное время недоступно. Укажите другой час.</small>
          )}
          {start && !chosen && (
            <small role="alert">Свободных мест больше нет. Выберите другое время.</small>
          )}
          <div className="editor-times">
            {times.map((t) => (
              <button
                type="button"
                key={t.startsAt}
                aria-pressed={t.startsAt === value}
                disabled={busy}
                onClick={() => {
                  pickDay(selected)
                  pickStart(t.startsAt)
                  fail('')
                }}
              >
                {time(t.startsAt, zone)}
                {data.bookingFormat === 'group' && <small>Свободно {t.free}</small>}
              </button>
            ))}
          </div>
          {chosen && (
            <div className="chosen-time">
              <ArrowRight size={16} />
              {appointment(chosen.startsAt, zone)}
            </div>
          )}
        </>
      )}
      <div className="action-footer">
        <button type="button" className="secondary" onClick={close} disabled={busy}>
          Назад
        </button>
        <button className="primary" type="submit" disabled={!chosen || busy || !!error}>
          {busy ? (
            <LoaderCircle className="spin" size={18} />
          ) : moving ? (
            'Подтвердить перенос'
          ) : (
            'Записать клиента'
          )}
        </button>
      </div>
    </form>
  )
}
