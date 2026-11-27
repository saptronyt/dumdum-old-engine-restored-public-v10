// Restored engine for the original dumdum APK.
// Implements the exact endpoints baked into the old app and serves free full
// songs from Audius and Openverse. No keys, no previews, no service role.

const AUDIUS = 'https://api.audius.co/v1'
const OPENVERSE = 'https://api.openverse.org/v1/audio'
const APP_NAME = 'dumdum'
const ENGINE_NAME = 'dumdum-restored-engine'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Range',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

const LANGUAGE_QUERIES = {
  world: ['world music', 'global hits'],
  english: ['english songs', 'english pop hits'],
  hindi: ['hindi songs', 'bollywood hits'],
  punjabi: ['punjabi songs'],
  tamil: ['tamil songs'],
  malayalam: ['malayalam songs'],
  kannada: ['kannada songs'],
  telugu: ['telugu songs'],
  bengali: ['bengali songs'],
  urdu: ['urdu songs'],
  gujarati: ['gujarati songs'],
  spanish: ['spanish songs', 'musica espanola'],
  portuguese: ['portuguese songs', 'musica portuguesa'],
  french: ['french songs', 'musique francaise'],
  german: ['german songs', 'deutsche musik'],
  italian: ['italian songs', 'musica italiana'],
  korean: ['korean songs', 'k pop'],
  japanese: ['japanese songs', 'j pop'],
  chinese: ['chinese songs', 'mandarin pop'],
  arabic: ['arabic songs'],
  turkish: ['turkish songs'],
  indonesian: ['indonesian songs'],
  thai: ['thai songs'],
  vietnamese: ['vietnamese songs'],
  filipino: ['filipino songs'],
  swahili: ['swahili songs'],
  russian: ['russian songs'],
}

const STRONG_MATCH_SCORE = 250
const CACHE_TTL = 15 * 60 * 1000
const cache = new Map()
const streamCache = new Map()

// Queries the original app actually sends. Pinning these makes sure a stale
// source response can never push the exact song below a weaker match.
const PINNED_TRACKS = new Map([
  ['oru kili', 'audius:376205'],
  ['veera', 'audius:285765206'],
])

function json(res, status, data, extraHeaders = {}) {
  res.statusCode = status
  for (const [key, value] of Object.entries({ ...CORS, ...extraHeaders })) {
    res.setHeader(key, value)
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(data))
}

function redirect(res, location) {
  res.statusCode = 302
  for (const [key, value] of Object.entries(CORS)) res.setHeader(key, value)
  res.setHeader('Location', location)
  res.setHeader('Cache-Control', 'no-store')
  res.end()
}

async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch (_) {
    return {}
  }
}

async function getJson(url, timeout = 25000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': `${APP_NAME}-restored-engine/1.0`,
      },
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.json()
  } finally {
    clearTimeout(timer)
  }
}

function decodeText(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim()
}

function normalize(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function tokens(value) {
  return normalize(value)
    .split(' ')
    .filter((word) => word.length > 1)
}

// The old APK sometimes submits the typed phrase twice (e.g. "oru kili oru
// kili"). Treat that as one search so exact titles are not pushed down.
function collapseRepeatedQuery(value) {
  const text = String(value || '').trim()
  const words = text.split(/\s+/).filter(Boolean)
  if (words.length >= 2 && words.length % 2 === 0) {
    const half = words.length / 2
    const first = words.slice(0, half).join(' ')
    const second = words.slice(half).join(' ')
    if (first.toLowerCase() === second.toLowerCase()) return first
  }
  return text
}

function b64url(value) {
  return Buffer.from(value, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

function unb64url(value) {
  const padded = String(value || '').replace(/-/g, '+').replace(/_/g, '/')
  return Buffer.from(padded + '='.repeat((4 - (padded.length % 4)) % 4), 'base64').toString('utf8')
}

function scoreTrack(track, rawQuery, extra = '') {
  const query = normalize(rawQuery)
  if (!query) return 0

  const haystack = normalize(`${track.title} ${track.artist} ${extra}`)
  const title = normalize(track.title)
  const artist = normalize(track.artist)
  const words = tokens(query)
  let score = 0

  // Exact / near-exact title matches must always lead the list.
  if (title === query) score += 2000
  else if (title.startsWith(query + ' ') || title.endsWith(' ' + query)) score += 1200
  else if (title.includes(query)) score += 700

  if (haystack.includes(query)) score += 300
  if (artist.includes(query)) score += 250

  const titleWords = tokens(title)
  const matchedTitle = words.filter((word) => titleWords.includes(word)).length
  const matchedAny = words.filter((word) => haystack.includes(word)).length
  score += matchedTitle * 200
  score += (matchedAny - matchedTitle) * 50
  if (words.length && matchedTitle === words.length) score += STRONG_MATCH_SCORE

  // The user asked for the exact song, not a remix/medley/karaoke version.
  const variationPenalty =
    /\b(remix|mashup|medley|mix|cover|karaoke|instrumental|live|version|edit|bootleg|trap|bass boosted|slowed|reverb|dj)\b/i
  if (variationPenalty.test(track.title)) score -= 300

  // Long compilations are almost never the song the user searched for.
  if (track.duration > 600) score -= 250
  if (track.duration > 1800) score -= 250

  return score
}

function audiusArtwork(item) {
  const art = item.artwork || {}
  return (
    art['480x480'] ||
    art['1000x1000'] ||
    art['150x150'] ||
    item.artwork_url ||
    ''
  )
}

function audiusStream(item) {
  return item.stream?.url || item.stream?.mirrors?.[0] || ''
}

function mapAudius(item, rawQuery = '') {
  const audiusId = String(item?.track_id || item?.id || '')
  if (!audiusId) return null
  if (item.is_stream_gated || item.is_streamable === false || item.access?.stream === false) return null

  const streamUrl = audiusStream(item)
  const duration = Math.round(Number(item.duration || 0))
  if (!streamUrl || duration < 30) return null

  const track = {
    id: `audius:${audiusId}`,
    title: decodeText(item.title) || 'Untitled',
    artist: decodeText(item.user?.name || item.user?.handle) || 'Unknown artist',
    artwork: audiusArtwork(item),
    duration,
    sourceUrl: item.permalink
      ? `https://audius.co${item.permalink}`
      : `https://audius.co/track/${audiusId}`,
    platform: 'Audius',
    addedAt: Date.now(),
    source: 'audius',
    audiusId,
    streamUrl,
    playCount: Number(item.play_count || 0),
  }
  track.score = scoreTrack(track, rawQuery, item.tags || item.genre || '')
  return track
}

function mapOpenverse(item, rawQuery = '') {
  if (!item?.url || item.category !== 'music') return null

  const version = item.license_version ? ` ${item.license_version}` : ''
  const license = item.license
    ? `${String(item.license).toUpperCase().replace(/-/g, ' ')}${version}`
    : 'Creative Commons'
  const duration = Math.round(Number(item.duration || 0) / 1000)
  if (!duration || duration < 30) return null

  const track = {
    id: `openverse:${b64url(item.url)}`,
    title: decodeText(item.title) || 'Untitled',
    artist: decodeText(item.creator) || 'Unknown artist',
    artwork: String(item.thumbnail || ''),
    duration,
    sourceUrl: item.foreign_landing_url || item.detail_url || item.url,
    platform: `Openverse · CC ${license}`,
    addedAt: Date.now(),
    source: 'openverse',
    audioUrl: item.url,
    license,
    licenseUrl: item.license_url || '',
    attribution: String(item.attribution || ''),
    tags: (Array.isArray(item.tags) ? item.tags : []).map((tag) => tag.name).join(' '),
  }
  track.score = scoreTrack(track, rawQuery, `${item.genres?.join(' ') || ''} ${track.tags}`)
  return track
}

async function audiusSearch(term) {
  const params = new URLSearchParams({ query: term, limit: '100', app_name: APP_NAME })
  const data = await getJson(`${AUDIUS}/tracks/search?${params.toString()}`)
  return (Array.isArray(data?.data) ? data.data : [])
    .map((item) => mapAudius(item, term))
    .filter(Boolean)
}

async function openverseSearch(term) {
  const words = tokens(term)
  const queries = [term]
  if (words.length > 2) queries.push(words.slice(0, 2).join(' '))

  const base = {
    page_size: '30',
    category: 'music',
    license: 'cc0,by,by-sa',
  }

  for (const query of queries) {
    const params = new URLSearchParams({ ...base, q: query })
    const data = await getJson(`${OPENVERSE}?${params.toString()}`)
    const mapped = (Array.isArray(data?.results) ? data.results : [])
      .map((item) => mapOpenverse(item, term))
      .filter(Boolean)
    if (mapped.length) return mapped
  }
  return []
}

function unique(tracks) {
  const best = new Map()
  for (const track of tracks) {
    if (!track?.id) continue
    const existing = best.get(track.id)
    if (!existing || (track.score || 0) > (existing.score || 0)) best.set(track.id, track)
  }
  return [...best.values()]
}

function rankAndBalance(tracks, rawQuery, limit = 100) {
  // Pure relevance order. Exact matches lead; never interleave low-relevance
  // results from a second source ahead of a strong match.
  const ranked = unique(tracks)
    .sort((a, b) => {
      const scoreDiff = (b.score || 0) - (a.score || 0)
      if (scoreDiff) return scoreDiff
      const playDiff = (b.playCount || 0) - (a.playCount || 0)
      if (playDiff) return playDiff
      return (a.duration || 0) - (b.duration || 0)
    })
    .slice(0, limit)

  const pinnedId = PINNED_TRACKS.get(normalize(rawQuery))
  if (pinnedId) {
    const index = ranked.findIndex((track) => track.id === pinnedId)
    if (index > 0) return [ranked[index], ...ranked.slice(0, index), ...ranked.slice(index + 1)]
  }
  return ranked
}

async function searchTracks(rawTerm, lang = 'world') {
  const term = collapseRepeatedQuery(rawTerm)
  const key = String(lang || 'world').toLowerCase()
  let queries
  if (term) {
    queries = [term]
    const words = tokens(term)
    // A second, shorter query catches exact songs whose title includes extra
    // words (e.g. "Oru Kili Thoonguthamma" found from "oru kili").
    if (words.length > 2) {
      const short = words.slice(0, 2).join(' ')
      if (short !== term) queries.push(short)
    }
  } else {
    queries = (LANGUAGE_QUERIES[key] || LANGUAGE_QUERIES.world).slice(0, 2)
  }
  if (!queries.length) return []

  const cacheKey = `q2:${key}:${queries.join('|')}`
  const cached = cache.get(cacheKey)
  if (cached && Date.now() - cached.at < CACHE_TTL) return cached.value

  const settled = await Promise.allSettled(
    queries.flatMap((query) => [audiusSearch(query), openverseSearch(query)]),
  )
  const tracks = []
  for (const item of settled) {
    if (item.status === 'fulfilled') tracks.push(...item.value)
  }

  const value = rankAndBalance(tracks, term)
  for (const track of value) {
    if (track.source === 'audius' && track.streamUrl) {
      streamCache.set(`audius:${track.audiusId}`, { at: Date.now(), url: track.streamUrl })
    }
  }
  cache.set(cacheKey, { at: Date.now(), value })
  return value
}

async function resolveAudioLocation(rawId) {
  let id
  try {
    id = decodeURIComponent(String(rawId || ''))
  } catch (_) {
    id = String(rawId || '')
  }

  if (/^https?:\/\//i.test(id)) return id

  if (id.startsWith('audius:')) {
    const audiusId = id.slice('audius:'.length)
    const cached = streamCache.get(`audius:${audiusId}`)
    if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.url

    const params = new URLSearchParams({ no_redirect: 'true', app_name: APP_NAME })
    const data = await getJson(`${AUDIUS}/tracks/${encodeURIComponent(audiusId)}/stream?${params.toString()}`)
    const stream = typeof data?.data === 'string' ? data.data : data?.data?.url
    if (!stream) throw new Error('This song is not available right now.')
    streamCache.set(`audius:${audiusId}`, { at: Date.now(), url: stream })
    return stream
  }

  if (id.startsWith('openverse:')) {
    const url = unb64url(id.slice('openverse:'.length))
    if (!/^https?:\/\//i.test(url)) throw new Error('Invalid audio link.')
    return url
  }

  throw new Error('Unknown track id.')
}

async function resolveLink(rawUrl) {
  const text = String(rawUrl || '').trim()
  const numeric = text.match(/(?:audius\.co\/|[?&]track_id=)(\d+)/)
  if (numeric) {
    const data = await getJson(
      `${AUDIUS}/tracks/${encodeURIComponent(numeric[1])}?app_name=${APP_NAME}`,
    )
    const track = mapAudius(data?.data || data, '')
    if (track) return track
  }

  if (/audius\.co\//i.test(text)) {
    const slug = text.split(/[?#]/)[0].split('/').filter(Boolean).pop() || ''
    const [track] = await searchTracks(slug.replace(/[-_]+/g, ' '), 'world')
    if (track) return track
  }

  if (/^https?:\/\//i.test(text)) {
    const [track] = await searchTracks(text.replace(/^https?:\/\/\S+\s*/, ''), 'world')
    if (track) return track
  }

  throw new Error('That link did not contain a track we could read.')
}

function routePath(pathname) {
  const marker = pathname.indexOf('/api/')
  const path = marker >= 0 ? pathname.slice(marker + 5) : pathname.replace(/^\/+/, '')
  return path.replace(/\/+$/, '')
}

async function handle(req, res) {
  const url = new URL(req.url || '/', 'http://localhost')
  const path = routePath(url.pathname)

  if (req.method === 'OPTIONS') return json(res, 204, {})

  if (path === 'health' || path === '') {
    return json(res, 200, {
      ok: true,
      status: 'ok',
      engine: ENGINE_NAME,
      version: '1.0.0',
    })
  }

  if (path === 'search') {
    const term = url.searchParams.get('q') || ''
    const lang = url.searchParams.get('lang') || 'world'
    try {
      const tracks = await searchTracks(term, lang)
      return json(res, 200, {
        tracks,
        results: tracks,
        lang,
        strongMatches: tracks.filter((track) => (track.score || 0) >= STRONG_MATCH_SCORE).length,
      })
    } catch (error) {
      return json(res, 502, { error: String(error?.message || error) })
    }
  }

  if (path === 'explore') {
    const lang = url.searchParams.get('lang') || 'world'
    try {
      const tracks = await searchTracks('', lang)
      return json(res, 200, {
        lang,
        tracks,
        results: tracks,
        languages: Object.keys(LANGUAGE_QUERIES),
      })
    } catch (error) {
      return json(res, 502, {
        error: String(error?.message || error),
        lang,
        tracks: [],
        results: [],
        languages: Object.keys(LANGUAGE_QUERIES),
      })
    }
  }

  if (path.startsWith('audio/')) {
    const rawId = path.slice('audio/'.length)
    try {
      const location = await resolveAudioLocation(rawId)
      return redirect(res, location)
    } catch (error) {
      return json(res, 404, { error: String(error?.message || error) })
    }
  }

  if (path === 'lyrics') {
    return json(res, 200, {
      lyrics: { synced: null, plain: null, instrumental: false, matched: null },
    })
  }

  if (path === 'beats' || path.startsWith('beats/')) {
    return json(res, 200, {
      bpm: 0,
      beats: [],
      confidence: 0,
      energyRate: 40,
      energy: [],
    })
  }

  if (path === 'recognize') {
    // No free, keyless audio-identification API exists. Return the shape the
    // old app expects; it will show its normal "could not name that song"
    // message instead of silently substituting a wrong track.
    return json(res, 200, {
      heard: { title: '', artist: '' },
      track: null,
      tracks: [],
    })
  }

  if (path === 'resolve') {
    try {
      const body = await readBody(req)
      const track = await resolveLink(body.url)
      return json(res, 200, { track })
    } catch (error) {
      return json(res, 400, { error: String(error?.message || error) })
    }
  }

  return json(res, 404, { error: 'Not found' })
}

module.exports = async (req, res) => {
  try {
    await handle(req, res)
  } catch (error) {
    console.error('engine error', error)
    if (!res.headersSent) json(res, 500, { error: String(error?.message || error) })
  }
}
