const http = require('http')

function get(path) {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port: 4000, path }, (res) => {
        let body = ''
        res.on('data', (chunk) => (body += chunk))
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
      })
      .on('error', reject)
  })
}

async function main() {
  const prefix = '/xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
  for (const path of [
    `${prefix}/api/health`,
    `${prefix}/api/explore?lang=french`,
    `${prefix}/api/search?q=oru%20kili`,
    `${prefix}/api/search?q=music`,
  ]) {
    const started = Date.now()
    const response = await get(path)
    console.log('\n' + path)
    console.log('status', response.status, 'ms', Date.now() - started)
    try {
      const data = JSON.parse(response.body)
      if (data.tracks) {
        console.log('tracks', data.tracks.length, 'strong', data.strongMatches)
        console.log(
          data.tracks.slice(0, 5).map((track) => ({
            id: track.id,
            title: track.title,
            artist: track.artist,
            duration: track.duration,
            artwork: Boolean(track.artwork),
            platform: track.platform,
            score: track.score,
          })),
        )
      } else {
        console.log(data)
      }
    } catch (_) {
      console.log(response.body.slice(0, 500))
    }
  }

  const audio = await get(`${prefix}/api/audio/${encodeURIComponent('audius:1664369413')}`)
  console.log('\naudio status', audio.status, 'location', audio.headers.location?.slice(0, 120))
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
