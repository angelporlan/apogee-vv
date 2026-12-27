import { useEffect, useState } from 'react'

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export async function api<T>(url: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${url}`, options)
  if (response.status === 204) return undefined as T
  const data = await response.json()
  if (!response.ok) {
    const location = data.issues?.[0]?.path?.join('.')
    const reason = data.issues?.[0]?.message ?? data.error ?? response.statusText
    throw new HttpError(response.status, `${location ? `${location} · ` : ''}${reason}`)
  }
  return data as T
}
export function post<T>(path: string, body: object) {
  return api<T>(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}
export const message = (error: unknown) =>
  error instanceof Error ? error.message : 'Connection unavailable'

interface Resource<T> {
  url: string
  data?: T
  error?: string
}
/** Drop responses from stale zoom intervals and previous route selections. */
export function useResource<T>(url: string | null, version = 0) {
  const [resource, setResource] = useState<Resource<T>>()
  useEffect(() => {
    if (!url) return
    const controller = new AbortController()
    api<T>(url, { signal: controller.signal, cache: version > 0 ? 'no-cache' : 'default' })
      .then((data) => {
        if (!controller.signal.aborted) setResource({ url, data })
      })
      .catch((error) => {
        if (!controller.signal.aborted) setResource({ url, error: message(error) })
      })
    return () => controller.abort()
  }, [url, version])
  const match = resource?.url === url ? resource : undefined
  return { data: match?.data, error: match?.error, loading: Boolean(url && !match) }
}

export function timecode(ms: number, relative = false) {
  const absolute = Math.abs(Math.round(ms))
  const minutes = Math.floor(absolute / 60000)
  const seconds = Math.floor(absolute / 1000) % 60
  const sign = ms < 0 ? '−' : relative ? '+' : ''
  return `${sign}${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(absolute % 1000).padStart(3, '0')}`
}
export const decimal = (n: number | undefined, digits = 2) =>
  n == null || !Number.isFinite(n) ? '—' : n.toFixed(digits)
export const dateUTC = (value: string) =>
  new Date(value).toISOString().replace('T', ' ').slice(0, 19)
export const pretty = (name: string) => name.replaceAll('_', ' ')
