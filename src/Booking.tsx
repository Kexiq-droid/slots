import { useState, useRef } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  CalendarCheck,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Globe2,
  Users,
  UserRound,
  Flower2,
} from 'lucide-react'
import {
  api,
  ApiError,
  dayMonth,
  interval,
  message,
  time,
  useLoad,
  when,
  zoneLabel,
  type Calendar,
  type User,
} from './api'
import { Code, ContactFields, Loading, Note, Submit } from './common'

type BookingProps = { slug: string; me: User; onLogin: () => void }
export function Booking({ slug, me, onLogin }: BookingProps) {
  const [selected, setSelected] = useState(slug || 'balance')
  return (
    <>
      <div className="title">
        <h1>Онлайн-запись</h1>
        {!slug && <DemoCalendars selected={selected} select={setSelected} />}
      </div>
      <CalendarPanel key={selected} slug={selected} me={me} onLogin={onLogin} />
    </>
  )
}
function DemoCalendars({ selected, select }: { selected: string; select: (slug: string) => void }) {
  const { data } = useLoad<Record<string, { format: string; business: string }>>(
    '/demo/calendars',
    15000,
  )
  const same = data && data.balance?.format === data.anna?.format
  return (
    <div className="tabs" aria-label="Демонстрационные календари">
      {['balance', 'anna'].map((slug) => {
        const group = data?.[slug] ? data[slug].format === 'group' : slug === 'balance'
        return (
          <button key={slug} aria-pressed={selected === slug} onClick={() => select(slug)}>
            {group ? <Users /> : <UserRound />}
            {same ? data[slug]?.business : group ? 'Групповая' : 'Индивидуальная'}
          </button>
        )
      })}
    </div>
  )
}
function CalendarPanel({ slug, me, onLogin }: BookingProps) {
  const { data: cal, error, reload } = useLoad<Calendar>('/public/calendars/' + slug, 15000)
  const [day, setDay] = useState('')
  const [picked, pick] = useState('')
  const [stage, setStage] = useState<'choose' | 'contact' | 'code' | 'success'>('choose')
  const [person, setPerson] = useState({
    firstName: me?.firstName ?? '',
    lastName: me?.lastName ?? '',
    phone: me?.phone ?? '',
  })
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const attempt = useRef<{ input: string; key: string } | null>(null)
  if (!cal) return <Loading error={error} />
  const days = Object.keys(cal.days)
  const active = days.includes(day) ? day : days.find((d) => cal.days[d].some((x) => x.free)) || days[0]
  if (!active) return <Loading error="Нет доступных дат" />
  const week = Math.floor(days.indexOf(active) / 7) * 7
  const visible = days.slice(week, week + 7)
  const slots = cal.days[active]
  const startsAt = picked || slots.find((x) => x.free)?.startsAt || ''
  const valid = slots.some((x) => x.startsAt === startsAt && x.free)
  const group = cal.bookingFormat === 'group'
  const needsCode = person.phone !== me?.phone
  const zone = cal.timezone
  const month = (d: string) => when(d, { month: 'long' })
  const startMonth = month(visible[0]),
    endMonth = month(visible.at(-1)!)
  const year = visible[0].slice(0, 4),
    endYear = visible.at(-1)!.slice(0, 4)
  const range =
    year !== endYear
      ? 'Дек. ' + year + ' – янв. ' + endYear
      : (startMonth === endMonth ? startMonth : startMonth + ' – ' + endMonth) + ' ' + year
  const selectDay = (d: string) => {
    setDay(d)
    pick('')
    setProblem('')
  }
  const back = () => {
    setStage(stage === 'code' ? 'contact' : 'choose')
    setCode('')
    setProblem('')
  }
  const summary = startsAt ? dayMonth(startsAt, zone) + ', ' + interval(startsAt, zone) : ''
  const submit = async () => {
    setProblem('')
    if (stage === 'contact' && needsCode) {
      setStage('code')
      return
    }
    setBusy(true)
    try {
      const payload = { ...person, scheduleSlug: slug, startsAt }
      const input = JSON.stringify(payload)
      if (attempt.current?.input !== input) attempt.current = { input, key: crypto.randomUUID() }
      await api('/bookings', { ...payload, code }, 'POST', { 'Idempotency-Key': attempt.current.key })
      setStage('success')
      onLogin()
    } catch (e) {
      setProblem(message(e))
      if (
        e instanceof ApiError &&
        [409, 422].includes(e.status) &&
        /время|мест|прошло|расписани/i.test(e.message)
      ) {
        setStage('choose')
        pick('')
        reload()
      } else if (e instanceof ApiError && e.status === 422) setStage('contact')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="booking-layout">
      <aside className="card info">
        <div className="art">
          <img src={slug === 'balance' ? '/balance.svg' : '/lake.svg'} alt="" />
        </div>
        <div className="studio">
          <div className="lotus">{group ? <Flower2 /> : <UserRound />}</div>
          <h2>{cal.business}</h2>
          <div className="facts">
            <span>
              <Clock3 />
              60 минут
            </span>
            <span>
              {group ? <Users /> : <UserRound />}
              {group ? 'В группе до ' + cal.maxParticipants + ' чел.' : 'Индивидуальная встреча'}
            </span>
            <span>
              <Globe2 />
              {zoneLabel(zone)}
            </span>
          </div>
        </div>
      </aside>
      {stage === 'choose' ? (
        <section className="card schedule">
          <div className="row month">
            <h2>
              <CalendarDays />
              {range[0].toUpperCase() + range.slice(1)}
            </h2>
            <div className="arrows">
              <button
                aria-label="Предыдущая неделя"
                className="icon"
                disabled={week === 0}
                onClick={() => selectDay(days[week - 7])}
              >
                <ChevronLeft />
              </button>
              <button
                aria-label="Следующая неделя"
                className="icon"
                disabled={week + 7 >= days.length}
                onClick={() => selectDay(days[week + 7])}
              >
                <ChevronRight />
              </button>
            </div>
          </div>
          <div className="dates">
            {visible.map((d) => (
              <button
                key={d}
                aria-label={dayMonth(d)}
                aria-pressed={active === d}
                onClick={() => selectDay(d)}
                className={cal.days[d].some((x) => x.free) ? '' : 'off'}
              >
                <span>{when(d, { weekday: 'short' })}</span>
                <b>{Number(d.slice(8))}</b>
                {d === days[0] && <i />}
              </button>
            ))}
          </div>
          <div className="row times-label">
            <h3>Время начала</h3>
            <span>
              {active === days[0] ? 'Сегодня, ' : active === days[1] ? 'Завтра, ' : ''}
              {dayMonth(active)}
            </span>
          </div>
          {slots.length ? (
            <div className="times">
              {slots.map((s) => (
                <button
                  key={s.startsAt}
                  disabled={!s.free}
                  aria-pressed={s.startsAt === startsAt && !!s.free}
                  onClick={() => {
                    pick(s.startsAt)
                    setProblem('')
                  }}
                >
                  <b>{time(s.startsAt, zone)}</b>
                  <span>
                    {!s.free
                      ? 'Занято'
                      : group
                        ? s.free + ' из ' + cal.maxParticipants + ' мест'
                        : 'Свободно'}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="empty">В этот день нет приёма. Выберите другую дату.</p>
          )}
          <Note error={problem || error} />
          <div className="row action">
            <div>
              {valid ? (
                <>
                  <Check size={18} />
                  {summary}
                </>
              ) : (
                'Выберите свободное время'
              )}
            </div>
            <button
              className="primary"
              disabled={!valid}
              onClick={() => {
                setDay(active)
                pick(startsAt)
                setStage('contact')
                setProblem('')
              }}
            >
              Продолжить <ArrowRight size={18} />
            </button>
          </div>
        </section>
      ) : stage === 'success' ? (
        <section className="card success">
          <span className="symbol">
            <CalendarCheck size={36} />
          </span>
          <h2>Вы записаны!</h2>
          <p>
            {cal.business}
            <br />
            {summary} · {zoneLabel(zone)}
          </p>
          <a className="primary" href="/my-bookings">
            Мои записи <ArrowRight size={18} />
          </a>
          <a href={location.pathname}>Выбрать ещё время</a>
        </section>
      ) : (
        <form
          className="card form"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <button type="button" className="back" onClick={back}>
            <ArrowLeft size={17} />
            Назад
          </button>
          <h2>{stage === 'code' ? 'Подтвердите телефон' : 'Ваши данные'}</h2>
          <div className="summary">
            <CalendarDays size={18} />
            {summary}
          </div>
          {stage === 'contact' ? (
            <ContactFields person={person} change={setPerson} />
          ) : (
            <>
              <p>
                Номер телефона <b>{person.phone}</b>
              </p>
              <Code value={code} set={setCode} />
            </>
          )}
          <Note error={problem || error} />
          <Submit
            busy={busy}
            text={stage === 'contact' && needsCode ? 'Продолжить' : 'Подтвердить запись'}
          />
        </form>
      )}
    </div>
  )
}
