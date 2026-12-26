import '@fontsource-variable/manrope'
import './style.css'
import { createRoot } from 'react-dom/client'
import {
  CalendarDays,
  UserRound,
  LogOut,
  CalendarCheck2,
  Webhook,
  Zap,
  FlaskConical,
} from 'lucide-react'
import { api, useLoad, type User } from './api'
import { Loading } from './common'
import { Booking } from './Booking'
import { Admin, Auth, MyBookings } from './Account'
import { Monitor, Race } from './Tools'
import { useInbox, AlertToast } from './Notifications'

const path = location.pathname.replace(/\/$/, '') || '/'
function App() {
  const { data: me, error, reload } = useLoad<User>('/auth/me')
  const book = path === '/' || path.startsWith('/book/')
  const admin = path.startsWith('/admin')
  const inbox = useInbox(me, path === '/my-bookings')
  function page(me: User) {
    if (book) return <Booking me={me} slug={path === '/' ? '' : path.slice(6)} onLogin={reload} />
    if (path === '/my-bookings') return me ? <MyBookings inbox={inbox} /> : <Auth admin={false} />
    if (admin) return me?.admin ? <Admin /> : <Auth admin />
    if (path === '/webhooks-monitor') return <Monitor />
    if (path === '/race') return <Race />
    return <Loading error="Страница не найдена" />
  }
  return (
    <>
      <header>
        <div className="wrap header">
          <a href="/" className="brand">
            <img src="/mark.svg" width="35" alt="" />
            Слоты
          </a>
          <nav>
            <a href="/" className={book ? 'on' : ''}>
              <CalendarDays />
              Запись
            </a>
            <a
              href="/my-bookings"
              aria-label="Мои записи"
              className={path === '/my-bookings' ? 'on' : ''}
            >
              <CalendarCheck2 />
              Мои записи
              {!!inbox.data?.unread && (
                <span className="nav-unread" title={'Непрочитанных уведомлений — ' + inbox.data.unread}>
                  {inbox.data.unread > 99 ? '99+' : inbox.data.unread}
                </span>
              )}
            </a>
            <a href="/webhooks-monitor" className={path === '/webhooks-monitor' ? 'on' : ''}>
              <Webhook />
              Вебхуки
            </a>
            <a href="/race" className={path === '/race' ? 'on' : ''}>
              <Zap />
              Тест гонки
            </a>
          </nav>
          <div className="profile">
            <a
              className={'secondary ' + (admin ? 'on' : '')}
              href={me?.admin ? '/admin' : '/admin/auth'}
            >
              <UserRound size={18} />
              {me?.admin ? me.firstName : 'Кабинет админа'}
            </a>
            {me && (
              <button
                aria-label="Выйти"
                title={'Выйти · ' + me.phone}
                className="icon"
                onClick={async () => {
                  await api('/auth/logout', {})
                  location.assign('/')
                }}
              >
                <LogOut size={18} />
              </button>
            )}
          </div>
        </div>
      </header>
      {inbox.alert && <AlertToast item={inbox.alert} close={() => inbox.announce(undefined)} />}
      <main className="wrap">{me === undefined ? <Loading error={error} /> : page(me)}</main>
      <footer className="wrap">
        <span>
          <FlaskConical size={16} /> Демо-режим <i /> Код подтверждения <b>0000</b>
        </span>
        <span>{me ? me.firstName + ' · ' + me.phone : 'Используйте вымышленные данные'}</span>
        <a href="/docs">Swagger UI</a>
        <a href="https://github.com/Kexiq-droid/slots" target="_blank" rel="noopener noreferrer">
          GitHub
        </a>
        {location.hostname === 'slots.2alexs.ru' && (
          <span>Демо в этом браузере · Данные удаляются через 45 минут бездействия</span>
        )}
      </footer>
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
