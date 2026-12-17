import { useCallback, useEffect, useState } from 'react'
import { api, type BoothPhoto } from '../api.ts'
import { readBoothToken, removeBoothToken } from '../boothTokens.ts'
import { useStore } from '../store.tsx'
import { LAYER, useEscape } from '../useEscape.ts'

interface AlbumPhoto {
  src: string
  width: number
  height: number
}

const TILTS = ['-rotate-2', 'rotate-1', '-rotate-1', 'rotate-2', 'rotate-0']

/** Same breakpoints as Tailwind's sm and lg: 2, 3 or 4 columns. */
function useColumnCount(): number {
  const count = () => (window.matchMedia('(min-width: 1024px)').matches ? 4 : window.matchMedia('(min-width: 640px)').matches ? 3 : 2)
  const [columns, setColumns] = useState(count)
  useEffect(() => {
    const queries = ['(min-width: 640px)', '(min-width: 1024px)'].map((q) => window.matchMedia(q))
    const update = () => setColumns(count())
    queries.forEach((q) => q.addEventListener('change', update))
    return () => queries.forEach((q) => q.removeEventListener('change', update))
  }, [])
  return columns
}

/** Deals photos across the columns like cards, so the newest ones fill the top row instead of the first column. */
export function dealIntoColumns<T>(items: T[], columns: number): { item: T; index: number }[][] {
  const dealt: { item: T; index: number }[][] = Array.from({ length: columns }, () => [])
  items.forEach((item, index) => dealt[index % columns].push({ item, index }))
  return dealt
}

export default function Memories() {
  const { event, role } = useStore()
  const memories = event?.memories
  const [photos, setPhotos] = useState<AlbumPhoto[] | null>(null)
  const [boothPhotos, setBoothPhotos] = useState<BoothPhoto[] | null>(null)
  const [open, setOpen] = useState<number | null>(null)
  const [openBooth, setOpenBooth] = useState<number | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const columns = useColumnCount()

  const loadBoothPhotos = useCallback(() => {
    api<BoothPhoto[]>('/api/booth/photos')
      .then(setBoothPhotos)
      .catch(() => setBoothPhotos([]))
  }, [])

  useEffect(() => {
    api<AlbumPhoto[]>('/api/memories/photos')
      .then(setPhotos)
      .catch(() => setPhotos([]))
    loadBoothPhotos()
  }, [loadBoothPhotos])

  // Refresh booth strips when returning from the /booth tab so new or deleted strips sync immediately.
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) loadBoothPhotos()
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [loadBoothPhotos])

  const closeBooth = useCallback(() => {
    setOpenBooth(null)
    setConfirmDelete(false)
    setDeleteError('')
  }, [])

  useEscape(open !== null && (() => setOpen(null)), LAYER.dialog)
  useEscape(openBooth !== null && closeBooth, LAYER.dialog)

  useEffect(() => {
    if (open === null || !photos) return
    const onKey = (e: KeyboardEvent) => {
      // Right-to-left page: the left arrow moves forward.
      if (e.key === 'ArrowLeft') setOpen((i) => (i === null ? i : (i + 1) % photos.length))
      if (e.key === 'ArrowRight') setOpen((i) => (i === null ? i : (i - 1 + photos.length) % photos.length))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, photos])

  useEffect(() => {
    if (openBooth === null || !boothPhotos || boothPhotos.length === 0) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        setConfirmDelete(false)
        setDeleteError('')
        setOpenBooth((i) => (i === null ? i : (i + 1) % boothPhotos.length))
      }
      if (e.key === 'ArrowRight') {
        setConfirmDelete(false)
        setDeleteError('')
        setOpenBooth((i) => (i === null ? i : (i - 1 + boothPhotos.length) % boothPhotos.length))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openBooth, boothPhotos])

  const activeBooth = openBooth !== null && boothPhotos ? boothPhotos[openBooth] ?? null : null
  const activeBoothToken = activeBooth ? readBoothToken(activeBooth.id) : null
  const canDeleteBooth = Boolean(activeBooth && (role === 'admin' || activeBoothToken))

  async function handleDeleteBooth(photo: BoothPhoto) {
    if (deleting) return
    setDeleting(true)
    setDeleteError('')
    try {
      const token = readBoothToken(photo.id)
      const headers = token ? { 'x-booth-delete-token': token } : undefined
      await api(`/api/booth/photos/${photo.id}`, { method: 'DELETE', headers })
      removeBoothToken(photo.id)
      setBoothPhotos((prev) => {
        const next = (prev ?? []).filter((p) => p.id !== photo.id)
        if (next.length === 0) setOpenBooth(null)
        else setOpenBooth((i) => (i === null ? null : Math.min(i, next.length - 1)))
        return next
      })
      setConfirmDelete(false)
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'מחיקת התמונה נכשלה')
    } finally {
      setDeleting(false)
    }
  }

  const albumButton = memories?.albumUrl && (
    <a className="btn btn-pink" href={memories.albumUrl} target="_blank" rel="noreferrer">
      פתיחת האלבום והוספת תמונות
    </a>
  )

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 pb-28 sm:p-8 sm:pb-28">
      <h1 className="heading">לוח הזכרונות</h1>

      {/* A one-hour-photo envelope. */}
      <div className="chunk relative bg-sun p-5 shadow-chunk-lg sm:p-6">
        <div className="pixel absolute end-4 top-2 hidden text-xl sm:block">פיתוח בשעה / {photos?.length || 24} תמונות</div>
        <h2 className="font-display text-2xl" dir="auto">
          {memories?.albumTitle ?? 'אלבום משותף'}
        </h2>
        <p className="mt-1 mb-4 max-w-2xl text-lg" dir="auto">
          {memories?.blurb}
        </p>
        {albumButton || <p className="font-bold">קישור האלבום עדיין לא הוגדר.</p>}
        <p className="mt-3 text-sm">
          האלבום נמצא ב-Google Photos. כדי להוסיף תמונות, פתחו אותו כשאתם מחוברים לחשבון גוגל והשתמשו בכפתור הוספת התמונות.
        </p>
      </div>

      {event?.booth && (
        <div className="chunk flex flex-wrap items-center justify-between gap-4 bg-sky p-5 shadow-chunk sm:p-6">
          <div>
            <h2 className="font-display text-2xl">עמדת הצילום</h2>
            <p className="mt-1 text-lg">הצטלמו לסטריפ תמונות של המחזור, ישר מהטלפון או מהאייפד.</p>
          </div>
          <a className="btn btn-pink shrink-0" href="/booth" target="_blank" rel="noreferrer">
            פתיחת עמדת הצילום
          </a>
        </div>
      )}

      {boothPhotos && boothPhotos.length > 0 && (
        <section className="space-y-4" aria-label="תמונות מעמדת הצילום">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <h2 className="font-display text-2xl">תמונות מעמדת הצילום</h2>
              <span className="lcd text-lg">{boothPhotos.length === 1 ? 'סטריפ אחד' : `${boothPhotos.length} סטריפים`}</span>
            </div>
            {role === 'admin' && (
              <a className="btn btn-sm" href="/api/admin/booth/export.zip" download>
                הורדת כל התמונות (ZIP)
              </a>
            )}
          </div>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
            {boothPhotos.map((photo, i) => (
              <button
                key={photo.id}
                onClick={() => {
                  setOpen(null)
                  setConfirmDelete(false)
                  setDeleteError('')
                  setOpenBooth(i)
                }}
                className={`polaroid block w-full cursor-zoom-in pb-3 transition-transform hover:relative hover:z-10 hover:scale-[1.03] hover:rotate-0 ${TILTS[i % TILTS.length]}`}
                aria-label={`פתיחת סטריפ ${i + 1}`}
              >
                <img src={photo.src} width={photo.width} height={photo.height} alt="" loading="lazy" className="h-auto w-full bg-paper" />
              </button>
            ))}
          </div>
        </section>
      )}

      {photos === null && <p className="pixel text-center text-2xl">מפתחים תמונות...</p>}

      {photos && photos.length > 0 && (
        <div className="flex items-start gap-4">
          {dealIntoColumns(photos, columns).map((column, c) => (
            <div key={c} className="min-w-0 flex-1">
              {column.map(({ item: photo, index: i }) => (
                <button
                  key={photo.src}
                  onClick={() => setOpen(i)}
                  className={`polaroid mb-4 block w-full cursor-zoom-in pb-3 transition-transform hover:relative hover:z-10 hover:scale-[1.03] hover:rotate-0 ${TILTS[i % TILTS.length]}`}
                  aria-label={`פתיחת תמונה ${i + 1}`}
                >
                  {/* no-referrer keeps the site address out of requests to Google's image servers. */}
                  <img
                    src={`${photo.src}=w480`}
                    width={photo.width}
                    height={photo.height}
                    alt=""
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="h-auto w-full bg-paper"
                  />
                </button>
              ))}
            </div>
          ))}
        </div>
      )}

      {open !== null && photos?.[open] && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/90 p-4" role="dialog" aria-label="צפייה בתמונה" onClick={() => setOpen(null)}>
          <img
            src={`${photos[open].src}=w1800`}
            alt=""
            referrerPolicy="no-referrer"
            className="max-h-full max-w-full border-[6px] border-white object-contain shadow-chunk-lg"
            onClick={(e) => e.stopPropagation()}
          />
          <div className="absolute inset-x-0 bottom-4 flex justify-center gap-3" onClick={(e) => e.stopPropagation()}>
            <button className="btn btn-plain pixel text-xl" onClick={() => setOpen((open - 1 + photos.length) % photos.length)} aria-label="התמונה הקודמת">
              הקודמת
            </button>
            <span className="lcd text-xl">
              {open + 1}/{photos.length}
            </span>
            <button className="btn btn-plain pixel text-xl" onClick={() => setOpen((open + 1) % photos.length)} aria-label="התמונה הבאה">
              הבאה
            </button>
            <button className="btn btn-pink pixel text-xl" onClick={() => setOpen(null)}>
              סגירה
            </button>
          </div>
        </div>
      )}

      {activeBooth && boothPhotos && openBooth !== null && (
        <div
          className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-ink/90 p-4 pb-24"
          role="dialog"
          aria-label="צפייה בסטריפ מעמדת הצילום"
          onClick={closeBooth}
        >
          <img
            src={activeBooth.src}
            alt="סטריפ מעמדת הצילום"
            className="max-h-full max-w-full border-[6px] border-white object-contain shadow-chunk-lg"
            onClick={(e) => e.stopPropagation()}
          />
          {deleteError && (
            <p className="rounded-lg border-2 border-ink bg-pink px-3 py-1 font-bold text-white" onClick={(e) => e.stopPropagation()}>
              {deleteError}
            </p>
          )}
          <div className="absolute inset-x-0 bottom-4 flex flex-wrap items-center justify-center gap-2 px-4 sm:gap-3" onClick={(e) => e.stopPropagation()}>
            {boothPhotos.length > 1 && (
              <>
                <button
                  className="btn btn-plain pixel text-xl"
                  onClick={() => {
                    setConfirmDelete(false)
                    setDeleteError('')
                    setOpenBooth((openBooth - 1 + boothPhotos.length) % boothPhotos.length)
                  }}
                  aria-label="התמונה הקודמת"
                >
                  הקודמת
                </button>
                <span className="lcd text-xl">
                  {openBooth + 1}/{boothPhotos.length}
                </span>
                <button
                  className="btn btn-plain pixel text-xl"
                  onClick={() => {
                    setConfirmDelete(false)
                    setDeleteError('')
                    setOpenBooth((openBooth + 1) % boothPhotos.length)
                  }}
                  aria-label="התמונה הבאה"
                >
                  הבאה
                </button>
              </>
            )}
            <a className="btn btn-teal text-base" href={activeBooth.src} download={`booth-${activeBooth.id}.jpg`}>
              הורדה
            </a>
            {canDeleteBooth &&
              (!confirmDelete ? (
                <button className="btn btn-plain text-base text-red-700" onClick={() => setConfirmDelete(true)}>
                  מחיקה
                </button>
              ) : (
                <>
                  <button className="btn btn-pink text-base" disabled={deleting} onClick={() => handleDeleteBooth(activeBooth)}>
                    {deleting ? 'מוחק...' : 'אישור מחיקה'}
                  </button>
                  <button className="btn btn-plain text-base" disabled={deleting} onClick={() => setConfirmDelete(false)}>
                    ביטול
                  </button>
                </>
              ))}
            <button className="btn btn-pink pixel text-xl" onClick={closeBooth}>
              סגירה
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
