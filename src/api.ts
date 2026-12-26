import { useState, useEffect } from 'react'

export interface Contact {
  firstName: string
  lastName: string
  phone: string
}
export type User = (Contact & { id: string; admin: boolean }) | null
export interface Info {
  business: string
  slug: string
  timezone: string
  maxParticipants: number
  bookingFormat: 'group' | 'individual'
}
export interface Slot {
  startsAt: string
  free: number
}
export type Calendar = Info & { days: Record<string, Slot[]> }
export type RecordItem = Pick<Info, 'business' | 'timezone' | 'bookingFormat' | 'slug'> & {
  id: string
  startsAt: string
  endsAt: string
  previousStartsAt?: string | null
  movedAt?: string | null
  status: 'confirmed' | 'cancelled'
  client: string
  phone: string
}
export interface Rule {
  dayOfWeek: number
  startHour: number
  endHour: number
}
export type AdminBooking = RecordItem & {
  createdAt: string
  cancelledAt: string | null
  bookedCount: number
  capacity: number
}
export type Settings = Info & {
  rules: Rule[]
  bookings: AdminBooking[]
  publicUrl: string
  webhookUrl: string
}
export class ApiError extends Error {
  status = 0
}
export async function api<T = unknown>(
  path: string,
  body?: object,
  method = body ? 'POST' : 'GET',
  headers: Record<string, string> = {},
): Promise<T> {
  const response = await fetch('/api/v1' + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json', ...headers } : headers,
    body: body ? JSON.stringify(body) : undefined,
  })
  if (response.status === 204) return undefined as T
  const result = await response.json()
  if (!response.ok)
    throw Object.assign(new ApiError(result.detail || 'Не удалось выполнить запрос'), {
      status: response.status,
    })
  return result
}
export function useLoad<T>(path: string | null, interval = 0, background = false, account = '') {
  const [data, setData] = useState<T>()
  const [loadedFor, setLoadedFor] = useState(account)
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  useEffect(() => {
    if (!path) {
      setData(undefined)
      setError('')
      setRefreshing(false)
      return
    }
    let active = true
    let pending = false
    const refresh = async () => {
      if (pending) return
      pending = true
      setRefreshing(true)
      try {
        const result = await api<T>(path)
        if (active) {
          setData(result)
          setLoadedFor(account)
          setError('')
        }
      } catch (e) {
        if (active) {
          if (e instanceof ApiError && [401, 403].includes(e.status)) setData(undefined)
          setError(message(e))
        }
      } finally {
        pending = false
        if (active) setRefreshing(false)
      }
    }
    void refresh()
    const refreshVisible = () => {
      if (!document.hidden) void refresh()
    }
    const timer = interval ? setInterval(background ? refresh : refreshVisible, interval) : undefined
    if (interval) document.addEventListener('visibilitychange', refreshVisible)
    return () => {
      active = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refreshVisible)
    }
  }, [path, version, interval, background, account])
  return {
    data: loadedFor === account ? data : undefined,
    error,
    refreshing,
    setData,
    reload: () => setVersion((x) => x + 1),
  }
}
export function message(e: unknown) {
  return e instanceof ApiError ? e.message : 'Сервис недоступен. Попробуйте ещё раз.'
}
export function when(value: string, options: Intl.DateTimeFormatOptions, timeZone = 'UTC') {
  return new Intl.DateTimeFormat('ru-RU', { timeZone, ...options }).format(new Date(value))
}
export function time(value: string, zone: string) {
  return when(value, { hour: '2-digit', minute: '2-digit' }, zone)
}
export function dayMonth(value: string, zone = 'UTC') {
  return when(value, { day: 'numeric', month: 'long' }, zone)
}
export function interval(startsAt: string, zone: string) {
  return time(startsAt, zone) + '–' + time(new Date(Date.parse(startsAt) + 3600000).toISOString(), zone)
}
export function zoneLabel(zone: string) {
  return zone === 'Europe/Moscow' ? 'Москва (UTC+3)' : zone.replaceAll('_', ' ')
}
export const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
export const zones = ['UTC', ...Intl.supportedValuesOf('timeZone')]
export const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone
export const defaultZone = zones.includes(localZone) ? localZone : 'Europe/Moscow'
export const demoPhone = '+7 999 000-00-03'
