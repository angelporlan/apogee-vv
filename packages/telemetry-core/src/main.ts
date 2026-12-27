import { buildServer } from './index.js'

const { app, udpPort } = await buildServer()
const url = await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 4000) })
console.log(`Telemetry Core ready · ${url} · UDP ${udpPort}`)
process.once('SIGINT', () => app.close())
process.once('SIGTERM', () => app.close())
