// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cacheablePreviewURL, createImagePreviewCache } from './imagePreviewCache.js'

const ttl = 2 * 60 * 60 * 1000
const image = new Blob(['preview'], { type: 'image/webp' })
const original = '/uploads/image'
const source = cacheablePreviewURL(`${original}?preview=2`, original)
let cache

beforeEach(() => {
  vi.useFakeTimers()
  cache = createImagePreviewCache()
})

afterEach(() => {
  cache.clear()
  vi.useRealTimers()
})

it('expires two hours after the first successful preview without renewing on reads', () => {
  expect(cache.get(source)).toBeNull()
  cache.add(source, image)
  vi.advanceTimersByTime(ttl - 1)
  expect(cache.get(source)).toBe(image)
  cache.add(source, image)
  vi.advanceTimersByTime(1)
  expect(cache.get(source)).toBeNull()
})

it('discards signed previews by their expiration even if a later entry expires first', () => {
  const sigExpiry = Math.floor(Date.now() / 1000) + 60
  const signed = `${source}&sig=example&exp=${sigExpiry}`
  cache.add(source, image)
  cache.add(signed, image)
  expect(cache.get(signed)).toBe(image)
  vi.advanceTimersByTime(60_000)
  expect(cache.get(signed)).toBeNull()
  expect(cache.get(source)).toBe(image)
})

it('rejects unsuitable preview sources and keeps a bounded session cache', () => {
  expect(cacheablePreviewURL(original, original)).toBe('')
  expect(cacheablePreviewURL('https://other.example.test/image', original)).toBe('')
  cache.add(source, new Blob(['text'], { type: 'text/html' }))
  expect(cache.get(source)).toBeNull()
  for (let index = 0; index < 17; index++) cache.add(`${source}&index=${index}`, image)
  expect(cache.get(`${source}&index=0`)).toBeNull()
  expect(cache.get(`${source}&index=16`)).toBe(image)
  const generation = cache.generation
  cache.clear()
  expect(cache.generation).toBe(generation + 1)
  expect(cache.get(`${source}&index=16`)).toBeNull()
})
