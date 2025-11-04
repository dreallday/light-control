const Koa = require('koa')
const Router = require('@koa/router')
const bodyParser = require('koa-bodyparser')
const { Client } = require('tplink-smarthome-api')
const util = require('util')
// --- Configure bulb hosts ---
// Prefer environment variable (comma-separated IPs), else fall back to the list
// Example: BULB_HOSTS="192.168.1.108,192.168.1.109,192.168.1.111,192.168.1.110"
// const BULB_HOSTS = (process.env.BULB_HOSTS?.split(',').map(s => s.trim()).filter(Boolean)) || [
//     '192.168.1.108', // Game 1
//     '192.168.1.109', // Game 2
//     '192.168.1.111', // Game 3
//     '192.168.1.110', // Game 4
//     '192.168.1.179' // Singular
// ]
let BULB_HOSTS = new Map() // key: host, value: device instance

const PORT = process.env.PORT || 3001
const REQUEST_TIMEOUT_MS = Number(process.env.REQUEST_TIMEOUT_MS || 4000)
const DISCOVERY_TIMEOUT_MS = Number(process.env.DISCOVERY_TIMEOUT_MS || 30000)
const client = new Client({ transport: 'tcp' }) // default is fine; tcp faster than udp for direct host

const logEvent = (eventName = 'unknown', device, state) => {
    const stateString = state != null ? util.inspect(state) : ''

    let logString = `${new Date().toISOString()} ${eventName}`
    logString += device ? ` ${device?.model} ${device?.host}:${device?.port}` : ''
    logString += ` ${stateString}`

    console.log(logString)
}
// client.on('device-new', (device) => {
//   logEvent('device-new', device)

//   // Poll device every 5 seconds
//   setTimeout(function pollDevice () {
//     device.getInfo().then((data) => {
//       console.log(data)
//       setTimeout(pollDevice, 5000)
//     })
//   }, 5000)

//   // Device (Common) Events
//   device.on('emeter-realtime-update', (emeterRealtime) => {
//     logEvent('emeter-realtime-update', device, emeterRealtime)
//   })

//   // Plug Events
//   device.on('power-on', () => {
//     logEvent('power-on', device)
//   })
//   device.on('power-off', () => {
//     logEvent('power-off', device)
//   })
//   device.on('power-update', (powerOn) => {
//     logEvent('power-update', device, powerOn)
//   })
//   device.on('in-use', () => {
//     logEvent('in-use', device)
//   })
//   device.on('not-in-use', () => {
//     logEvent('not-in-use', device)
//   })
//   device.on('in-use-update', (inUse) => {
//     logEvent('in-use-update', device, inUse)
//   })

//   // Bulb Events
//   device.on('lightstate-on', (lightstate) => {
//     logEvent('lightstate-on', device, lightstate)
//   })
//   device.on('lightstate-off', (lightstate) => {
//     logEvent('lightstate-off', device, lightstate)
//   })
//   device.on('lightstate-change', (lightstate) => {
//     logEvent('lightstate-change', device, lightstate)
//   })
//   device.on('lightstate-update', (lightstate) => {
//     logEvent('lightstate-update', device, lightstate)
//   })
// })
// client.on('device-online', (device) => {
//   logEvent('device-online', device)
// })
// client.on('device-offline', (device) => {
//   logEvent('device-offline', device)
// })

client.on('bulb-online', (device) => {
    logEvent('bulb-online', device)
})

const app = new Koa()
const router = new Router()

// dynamic bulb registry

// ---- discover bulbs on startup ----
async function discoverBulbs() {
    logEvent('discovery', null, `🔍 Starting Kasa device discovery for ${DISCOVERY_TIMEOUT_MS}ms...`)
    return new Promise((resolve) => {
        const found = new Map()

        client.startDiscovery().on('bulb-new', (device) => {
            if (device.lighting) {
                found.set(device.host, device)
                logEvent('bulb-new', device, `💡 Found bulb: ${device.alias} @ ${device.host}`)
            } else {
                logEvent('bulb-new', device, `⚙️  Skipping non-light device: ${device.alias || device.model}`)
            }
        });

        setTimeout(() => {
            client.stopDiscovery()
            BULB_HOSTS = found
            logEvent('bulb-new', null, `✅ Discovery complete. Found ${BULB_HOSTS.size} bulbs.`)
            resolve(found)
        }, DISCOVERY_TIMEOUT_MS)
    })
}
// ---- simple validator for LightState ----
function validateLightState(input) {
    if (input == null || typeof input !== 'object') {
        return 'Body must be a JSON object.'
    }
    const allowedKeys = new Set([
        'on_off', 'hue', 'saturation', 'brightness', 'color_temp', 'transition_period'
    ])
    for (const k of Object.keys(input)) {
        if (!allowedKeys.has(k)) {
            return `Unknown key: ${k}. Allowed keys: ${[...allowedKeys].join(', ')}`
        }
    }

    // Range checks (only if provided)
    if ('on_off' in input && ![0, 1].includes(input.on_off)) return 'on_off must be 0 or 1'
    if ('hue' in input && !(Number.isInteger(input.hue) && input.hue >= 0 && input.hue <= 360)) return 'hue must be an integer 0–360'
    if ('saturation' in input && !(Number.isInteger(input.saturation) && input.saturation >= 0 && input.saturation <= 100)) return 'saturation must be an integer 0–100'
    if ('brightness' in input && !(Number.isInteger(input.brightness) && input.brightness >= 1 && input.brightness <= 100)) return 'brightness must be an integer 1–100'
    if ('color_temp' in input && !(Number.isInteger(input.color_temp) && (input.color_temp === 0 || (input.color_temp >= 2500 && input.color_temp <= 9000)))) {
        return 'color_temp must be an integer in kelvin (e.g., 2500–9000)'
    }
    if ('transition_period' in input && !(Number.isInteger(input.transition_period) && input.transition_period >= 0)) {
        return 'transition_period must be a non-negative integer (ms)'
    }
    return null
}

// Utility: per-host timeout wrapper
function withTimeout(promise, ms, label = 'operation') {
    let t
    const timeout = new Promise((_, reject) => {
        t = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    })
    return Promise.race([
        promise.finally(() => clearTimeout(t)),
        timeout
    ])
}

// Core action: set light state on a single device if it has lighting
async function setLightStateOnHost(host, desiredState) {
    const device = await withTimeout(client.getDevice({ host }), REQUEST_TIMEOUT_MS, `getDevice(${host})`)
    const { alias } = await device.getSysInfo()
    // Filter: only bulbs (devices that expose .lighting)
    if (!device.lighting || typeof device.lighting.setLightState !== 'function') {
        throw new Error(`Device at ${host} is not a supported light (no lighting interface).`)
    }

    // Apply
    const result = await withTimeout(
        device.lighting.setLightState(desiredState),
        REQUEST_TIMEOUT_MS,
        `setLightState(${host})`
    )

    return { host: alias, ok: true, result }
}

/**
 * POST /lights/state
 * Body: LightState object, e.g.
 *  { "hue": 300 } or { "on_off": 1, "hue": 120, "saturation": 80, "brightness": 50 }
 *
 * Behavior: Applies state to all bulbs in BULB_HOSTS
 */

const run = async (ctx) => {
    const body = ctx.request.body || {}

    // Provide sensible defaults:
    // - Turn on unless user explicitly sets on_off
    // - If user sets hue without saturation/brightness, give strong saturation and keep existing brightness
    const defaults = {
        transition_period: 500,
        color_temp: 0
    }
    if (!('on_off' in body)) defaults.on_off = 1

    // Build final state
    const desired = { ...defaults, ...body }

    const err = validateLightState(desired)
    if (err) {
        ctx.status = 400
        ctx.body = { error: err }
        return
    }

    // If user provided hue but not saturation, default saturation to 100 (vivid color)
    if ('hue' in desired && !('saturation' in desired)) {
        desired.saturation = 100
    }

    console.log(JSON.stringify(desired, null, 2));
    // Apply to all
    const tasks = Array.from(BULB_HOSTS.keys()).map(async (host) => {
        try {
            return await setLightStateOnHost(host, desired)
        } catch (e) {
            return { host, ok: false, error: e.message || String(e) }
        }
    })

    const results = await Promise.allSettled(tasks)
    const flat = results.map(r => (r.status === 'fulfilled' ? r.value : r.reason))

    const summary = {
        requestedState: desired,
        results: flat,
        successCount: flat.filter(x => x.ok).length,
        total: Array.from(BULB_HOSTS.keys()).length
    }

    // If any failed, mark 207 Multi-Status; else 200
    const anyFailed = summary.successCount !== summary.total
    ctx.status = anyFailed ? 207 : 200
    ctx.body = summary
}

router.post('/lights/state', run)

// router.get('/api/health', (ctx) => {
//     ctx.body = { status: 'ok', bulbs: BULB_HOSTS.length }
// })

router.get('/health', (ctx) => {
    ctx.body = { status: 'ok', bulbs: Array.from(BULB_HOSTS.keys()).length }
})

app.use(bodyParser())
app.use(router.routes()).use(router.allowedMethods());

// ---- startup ----
(async () => {
    await discoverBulbs()
    app.listen(PORT, () => console.log(`🚀 Kasa Bulb API running on http://localhost:${PORT}`))
})()
