// Local runner for the restored engine, used with `adb reverse tcp:4000 tcp:4000`.
const http = require('http')
const fs = require('fs')
const engine = require('./api/[...path].js')

const PORT = Number(process.env.PORT || 4000)
const LOG = 'C:/Users/arvin/AppData/Local/Temp/opencode/old-engine-requests.jsonl'

http
  .createServer((req, res) => {
    try {
      fs.appendFileSync(
        LOG,
        JSON.stringify({
          at: new Date().toISOString(),
          method: req.method,
          url: req.url,
          headers: req.headers,
        }) + '\n',
      )
    } catch (_) {}
    console.log(`${req.method} ${req.url}`)
    Promise.resolve(engine(req, res)).catch((error) => {
      console.error(error)
      if (!res.headersSent) {
        res.statusCode = 500
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ error: String(error?.message || error) }))
      }
    })
  })
  .listen(PORT, '0.0.0.0', () => {
    console.log(`dumdum restored engine listening on http://localhost:${PORT}`)
  })
