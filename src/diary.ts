import type { AdminBooking, Rule } from './api'
import { dayMonth, when } from './api'

export type View = 'day' | 'week' | 'month' | 'list'
export type Phase = 'next' | 'live' | 'past' | 'cancelled'
export type Filters = { query: string; phase: Phase | ''; format: AdminBooking['bookingFormat'] | '' }
export const phases: Record<Phase, string> = {
  next: 'Предстоящие',
  live: 'Сейчас',
  past: 'Прошедшие',
  cancelled: 'Отменённые',
}
export const labels: Record<Phase, string> = {
  next: 'Предстоит',
  live: 'Идёт сейчас',
  past: 'Завершена',
  cancelled: 'Отменена',
}
export const noFilters: Filters = { query: '', phase: '', format: '' }

// YYYY-MM-DD values represent wall-calendar dates. Only convert instants to
// the owner's zone at the boundary, arithmetic on these date keys uses UTC.
export function localDate(iso: string, zone: string) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso))
}
export function shift(date: string, n: number) {
  const d = new Date(date)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
export function weekday(date: string) {
  return (new Date(date).getUTCDay() + 6) % 7
}
export function weekOf(date: string) {
  return shift(date, -weekday(date))
}
export function first(date: string) {
  return date.slice(0, 7) + '-01'
}
export function changeMonth(date: string, step: number) {
  const target = new Date(first(date))
  target.setUTCMonth(target.getUTCMonth() + step)
  const day = Number(date.slice(8))
  const last = new Date(target)
  last.setUTCMonth(last.getUTCMonth() + 1, 0)
  target.setUTCDate(Math.min(day, last.getUTCDate()))
  return target.toISOString().slice(0, 10)
}
export function dateRange(date: string, view: View) {
  const start = view === 'month' ? weekOf(first(date)) : view === 'week' ? weekOf(date) : date
  const lastWeek = weekOf(shift(changeMonth(first(date), 1), -1))
  const count =
    view === 'month'
      ? (Date.parse(lastWeek) - Date.parse(start)) / 86400000 + 7
      : view === 'week'
        ? 7
        : 1
  return Array.from({ length: count }, (_, i) => shift(start, i))
}
export const capitalize = (s: string) => s[0].toUpperCase() + s.slice(1)
export function caption(date: string, view: View) {
  const year = date.slice(0, 4)
  if (view === 'month') return capitalize(when(date, { month: 'long' })) + ' ' + year
  if (view === 'day') return dayMonth(date) + ' ' + year
  if (view === 'list') return 'Все записи'
  const start = weekOf(date),
    end = shift(start, 6)
  if (start.slice(0, 7) === end.slice(0, 7))
    return Number(start.slice(8)) + '–' + dayMonth(end) + ' ' + year
  const outside = start.slice(0, 4) !== end.slice(0, 4)
  return (
    dayMonth(start) +
    (outside ? ' ' + start.slice(0, 4) : '') +
    ' – ' +
    dayMonth(end) +
    ' ' +
    end.slice(0, 4)
  )
}
export function phase(b: AdminBooking, now: number): Phase {
  if (b.status === 'cancelled') return 'cancelled'
  if (Date.parse(b.endsAt) <= now) return 'past'
  return Date.parse(b.startsAt) <= now ? 'live' : 'next'
}
function normalized(s: string) {
  return s.trim().toLowerCase().replaceAll('ё', 'е').replace(/\s+/g, ' ')
}
function digits(s: string) {
  return s.replace(/\D/g, '').replace(/^8(?=\d{10}$)/, '7')
}
export function matches(b: AdminBooking, filters: Filters, now: number) {
  const query = normalized(filters.query)
  const phone = /^[+()\d\s.-]+$/.test(query) ? digits(query) : ''
  return (
    (!filters.phase || phase(b, now) === filters.phase) &&
    (!filters.format || b.bookingFormat === filters.format) &&
    (!query || normalized(b.client).includes(query) || (!!phone && digits(b.phone).includes(phone)))
  )
}

export type SlotGroup = {
  start: string
  day: string
  clock: string
  hour: number
  all: AdminBooking[]
  visible: AdminBooking[]
}
export function indexDiary(bookings: AdminBooking[], zone: string, filters: Filters, now: number) {
  const dates = new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: zone,
  })
  const clocks = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: zone })
  const slots = new Map<string, SlotGroup>()
  const byDay = new Map<string, SlotGroup[]>()
  const records: AdminBooking[] = []
  for (const entry of bookings) {
    let group = slots.get(entry.startsAt)
    if (!group) {
      const start = new Date(entry.startsAt)
      const day = dates.format(start),
        clock = clocks.format(start)
      group = {
        start: entry.startsAt,
        day,
        clock,
        hour: Number(clock.slice(0, 2)),
        all: [],
        visible: [],
      }
      slots.set(entry.startsAt, group)
    }
    group.all.push(entry)
    if (matches(entry, filters, now)) {
      if (!group.visible.length) {
        if (!byDay.has(group.day)) byDay.set(group.day, [])
        byDay.get(group.day)!.push(group)
      }
      group.visible.push(entry)
      records.push(entry)
    }
  }
  return { slots, byDay, records }
}
export function isWorkDay(date: string, rules: Rule[]) {
  return rules.find((r) => r.dayOfWeek === weekday(date) + 1)
}
export function phoneLabel(number: string) {
  return number.replace(/^\+7(\d{3})(\d{3})(\d{2})(\d{2})$/, '+7 $1 $2-$3-$4')
}
export function countLabel(n: number) {
  const last = n % 10,
    teens = n % 100 >= 11 && n % 100 <= 14
  return (
    n + ' ' + (!teens && last === 1 ? 'запись' : !teens && last >= 2 && last <= 4 ? 'записи' : 'записей')
  )
}
