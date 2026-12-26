import { it, expect } from 'vitest'
import type { AdminBooking } from '../src/api'
import {
  changeMonth,
  dateRange,
  weekOf,
  localDate,
  phase,
  indexDiary,
  noFilters,
  matches,
  countLabel,
} from '../src/diary'

const entry: AdminBooking = {
  id: '1',
  business: 'Тест',
  slug: 'test',
  timezone: 'UTC',
  bookingFormat: 'group',
  startsAt: '2026-01-01T00:30:00Z',
  endsAt: '2026-01-01T01:30:00Z',
  status: 'confirmed',
  client: 'Пётр Орлов',
  phone: '+79990000003',
  createdAt: '2025-12-20T08:30:00Z',
  cancelledAt: null,
  bookedCount: 1,
  capacity: 3,
}
const cancelled: AdminBooking = {
  ...entry,
  id: '2',
  client: 'Алиса Белова',
  phone: '+79990000004',
  status: 'cancelled',
  cancelledAt: '2025-12-21T08:30:00Z',
}
it('начинает неделю с понедельника и дополняет месяц полными неделями', () => {
  expect(weekOf('2026-01-04')).toBe('2025-12-29')
  expect(dateRange('2025-12-30', 'week').at(-1)).toBe('2026-01-04')
  expect(dateRange('2021-02-01', 'month')).toHaveLength(28)
  expect(dateRange('2026-03-31', 'month')).toHaveLength(42)
  expect(changeMonth('2024-01-31', 1)).toBe('2024-02-29')
  expect(changeMonth('2025-03-31', -1)).toBe('2025-02-28')
})
it('группирует по местным датам календаря, различает два одинаковых часа в конце летнего времени', () => {
  const zone = 'America/New_York'
  expect(localDate(entry.startsAt, zone)).toBe('2025-12-31')
  const autumn = ['2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z'].map((startsAt, i) => ({
    ...entry,
    startsAt,
    id: String(i),
  }))
  const { byDay } = indexDiary(autumn, zone, noFilters, 0)
  expect(byDay.get('2026-11-01')?.map((s) => s.clock)).toEqual(['01:30', '01:30'])
})
it('определяет состояние на границах интервала и учитывает отмену', () => {
  const start = Date.parse(entry.startsAt)
  expect(phase(entry, start - 1)).toBe('next')
  expect(phase(entry, start)).toBe('live')
  expect(phase(entry, Date.parse(entry.endsAt))).toBe('past')
  expect(phase(cancelled, start)).toBe('cancelled')
})
it('поиск нормализует телефон и имя, фильтр не скрывает состав группы в карточке', () => {
  for (const query of ['8 (999) 000-00-03', '+7 999 000-00-03', 'петр  орл', 'ОРЛОВ']) {
    expect(matches(entry, { ...noFilters, query }, 0)).toBe(true)
  }
  const { byDay, records } = indexDiary(
    [entry, cancelled],
    'Europe/Moscow',
    { ...noFilters, phase: 'cancelled' },
    0,
  )
  const groups = byDay.get('2026-01-01')!
  expect(records).toEqual([cancelled])
  expect(groups).toHaveLength(1)
  expect(groups[0].visible).toEqual([cancelled])
  expect(groups[0].all).toEqual([entry, cancelled])
  expect([1, 4, 11, 21, 114].map(countLabel)).toEqual([
    '1 запись',
    '4 записи',
    '11 записей',
    '21 запись',
    '114 записей',
  ])
})
