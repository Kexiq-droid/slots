import { useEffect, useRef, useState } from 'react'
import {
  Bell,
  BellRing,
  CalendarCheck2,
  CalendarClock,
  CalendarX2,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  X,
} from 'lucide-react'
import { api, interval, message, useLoad, when, zoneLabel, type User, type RecordItem } from './api'
import { Note } from './common'
import './notifications.css'

type Change = {
  id: string
  bookingId: string
  kind: 'booking.created' | 'booking.rescheduled' | 'booking.cancelled'
  business: string
  startsAt: string
  previousStartsAt: string | null
  timezone: string
  previousTimezone: string | null
  createdAt: string
  readAt: string | null
}
type Feed = { userId: string; items: Change[]; bookings?: RecordItem[]; unread: number }
const events = {
  'booking.created': { title: 'Администратор добавил запись', Icon: CalendarCheck2 },
  'booking.rescheduled': { title: 'Администратор перенёс запись', Icon: CalendarClock },
  'booking.cancelled': { title: 'Администратор отменил запись', Icon: CalendarX2 },
}
function appointment(start: string, zone: string) {
  return (
    when(start, { day: 'numeric', month: 'long', year: 'numeric' }, zone) + ', ' + interval(start, zone)
  )
}

function canNotify() {
  return window.isSecureContext && 'Notification' in window
}
function preference(key: string) {
  try {
    return canNotify() && Notification.permission === 'granted' && localStorage.getItem(key) === 'yes'
  } catch {
    return false
  }
}

export function useInbox(me: User | undefined, detailed: boolean) {
  const key = 'slots.notifications.' + me?.id
  const [enabled, enable] = useState(false)
  const [hint, explain] = useState('')
  const [alert, announce] = useState<Change>()
  const latest = useRef<string | null>(null)
  useEffect(() => {
    enable(preference(key))
    explain('')
    latest.current = null
    announce(undefined)
  }, [key])
  const path = me ? '/client/notifications' + (detailed ? '' : '?view=summary') : null
  const { data: result, error, reload, refreshing } = useLoad<Feed>(path, 4000, enabled, me?.id)
  const data = result && me?.id === result.userId ? result : undefined
  useEffect(() => {
    if (result && me && result.userId !== me.id) location.reload()
  }, [result, me])
  const disable = () => {
    enable(false)
    try {
      localStorage.removeItem(key)
    } catch {
      /* session only */
    }
  }
  const toggle = async () => {
    explain('')
    if (enabled) {
      disable()
      return
    }
    try {
      const answer = await Notification.requestPermission()
      if (answer !== 'granted') {
        explain('Браузер не разрешил показ. Уведомления останутся в кабинете.')
        return
      }
      enable(true)
      try {
        localStorage.setItem(key, 'yes')
      } catch {
        /* session only */
      }
    } catch {
      explain('Здесь доступны только уведомления в кабинете.')
    }
  }
  useEffect(() => {
    if (!data) return
    const fresh = data.items[0]
    const before = latest.current
    latest.current = fresh?.id ?? ''
    // On login or reload, display the inbox without replaying old alerts.
    if (before === null || !fresh || fresh.readAt || before === fresh.id) return
    announce(fresh)
    if (!enabled) return
    try {
      const popup = new Notification('Слоты · ' + events[fresh.kind].title, {
        body: 'Откройте «Мои записи», чтобы проверить изменения.',
        icon: '/mark.svg',
        tag: 'slots-' + fresh.bookingId,
      })
      popup.onclick = () => {
        popup.close()
        window.focus()
        location.assign('/my-bookings')
      }
    } catch {
      disable()
      explain('Системные уведомления недоступны. Все изменения видны в кабинете.')
    }
  }, [data, enabled])
  useEffect(() => {
    if (!alert) return
    const timer = setTimeout(() => announce(undefined), 6000)
    return () => clearTimeout(timer)
  }, [alert])
  return {
    data,
    error,
    refreshing,
    reload,
    alert: data ? alert : undefined,
    announce,
    toggle,
    enabled,
    hint,
  }
}

export type Inbox = ReturnType<typeof useInbox>

export function AlertToast({ item, close }: { item: Change; close: () => void }) {
  return (
    <div className="client-toast" role="status">
      <BellRing size={20} />
      <a href="/my-bookings">
        {events[item.kind].title}
        <small>
          {item.business} · {appointment(item.startsAt, item.timezone)}
        </small>
      </a>
      <button className="icon" aria-label="Скрыть уведомление" onClick={close}>
        <X size={16} />
      </button>
    </div>
  )
}

export function Notifications({ inbox, show }: { inbox: Inbox; show: (item: RecordItem) => void }) {
  const { data, enabled, toggle, hint, reload, refreshing } = inbox
  const [expanded, expand] = useState(false)
  const [limit, more] = useState(5)
  const [problem, fail] = useState('')
  const [busy, marking] = useState(false)
  if (!data?.bookings) return null
  const { items, bookings, unread } = data
  const current = new Map(bookings.map((b) => [b.id, b]))
  const visible = expanded ? items.slice(0, limit) : items.filter((n) => !n.readAt).slice(0, 1)
  async function mark(ids: string[]) {
    if (!ids.length || busy) return
    marking(true)
    fail('')
    try {
      for (let i = 0; i < ids.length; i += 200)
        await api('/client/notifications/read', { ids: ids.slice(i, i + 200) })
      reload()
    } catch (e) {
      fail(message(e))
    } finally {
      marking(false)
    }
  }
  return (
    <section className={'card inbox' + (unread ? ' unread' : '')} aria-label="Уведомления">
      <div className="inbox-top">
        <button className="inbox-toggle" aria-expanded={expanded} onClick={() => expand(!expanded)}>
          <Bell size={19} />
          Уведомления
          {unread > 0 && <b className="unread-total">{unread}</b>}
          <ChevronDown size={16} />
        </button>
        <span className="inbox-summary">
          {unread ? 'Изменения в записях' : items.length ? 'Всё прочитано' : 'Нет новых'}
        </span>
        <button
          className="icon"
          title="Обновить записи и уведомления"
          aria-label="Обновить мои записи"
          onClick={reload}
          disabled={refreshing}
        >
          <RefreshCw size={16} className={refreshing ? 'spin' : ''} />
        </button>
      </div>
      {expanded && (
        <div className="inbox-options">
          <span>
            {canNotify()
              ? 'Уведомления браузера работают, пока сайт открыт.'
              : 'Здесь сохраняются изменения от администратора.'}
          </span>
          {canNotify() && (
            <button className="clear" aria-pressed={enabled} onClick={toggle}>
              <BellRing size={15} />
              {enabled ? 'Отключить в браузере' : 'Включить в браузере'}
            </button>
          )}
          {hint && <small role="status">{hint}</small>}
        </div>
      )}
      <Note error={problem} />
      {visible.map((n) => {
        const { title, Icon } = events[n.kind]
        const b = current.get(n.bookingId)
        const newer =
          b &&
          ((b.status === 'cancelled' && n.kind !== 'booking.cancelled') || b.startsAt !== n.startsAt)
        return (
          <article
            className={'inbox-item ' + n.kind.split('.')[1] + (n.readAt ? '' : ' new')}
            key={n.id}
          >
            <span className="change-icon">
              <Icon size={20} />
            </span>
            <div className="change-text">
              <div className="change-title">
                <strong>{title}</strong>
                {!n.readAt && <i aria-label="Не прочитано" />}
                <time dateTime={n.createdAt}>
                  {when(
                    n.createdAt,
                    { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' },
                    n.timezone,
                  )}
                </time>
              </div>
              <b>{n.business}</b>
              {n.previousStartsAt && (
                <del>
                  {appointment(n.previousStartsAt, n.previousTimezone || n.timezone)}
                  {n.previousTimezone !== n.timezone &&
                    ' · ' + zoneLabel(n.previousTimezone || n.timezone)}
                </del>
              )}
              <span>
                {appointment(n.startsAt, n.timezone)} · {zoneLabel(n.timezone)}
              </span>
              {newer && (
                <small>
                  {b.status === 'cancelled' ? 'Позже запись отменили' : 'Позже время изменилось'}
                </small>
              )}
            </div>
            {b && (
              <button
                className="clear show-current"
                onClick={() => {
                  if (!n.readAt) void mark([n.id])
                  expand(false)
                  inbox.announce(undefined)
                  show(b)
                }}
              >
                {b.status === 'cancelled' ? 'К отменённой записи' : 'К записи'}
                <ChevronRight size={15} />
              </button>
            )}
          </article>
        )
      })}
      {expanded && !items.length && (
        <p>Если администратор создаст, перенесёт или отменит запись, здесь появится уведомление.</p>
      )}
      {(!!unread || (expanded && items.length > limit)) && (
        <div className="inbox-controls">
          {!expanded && items.length > 1 && (
            <button className="clear" onClick={() => expand(true)}>
              Все уведомления · {items.length}
            </button>
          )}
          {expanded && items.length > limit && (
            <button className="clear" onClick={() => more(limit + 10)}>
              Показать ещё
            </button>
          )}
          {unread > 0 && (
            <button
              className="clear"
              disabled={busy}
              onClick={() => void mark(items.filter((n) => !n.readAt).map((n) => n.id))}
            >
              <CheckCheck size={16} />
              Прочитать все
            </button>
          )}
        </div>
      )}
    </section>
  )
}
