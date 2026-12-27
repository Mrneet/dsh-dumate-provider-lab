import { DumateError } from './errors.js'

export const SETTINGS_ROUTE = '/plugins/dsh-dumate-provider-lab/settings'

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > 64 * 1024) throw new DumateError('请求体过大。', { status: 413 })
    chunks.push(buffer)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new DumateError('请求体不是有效的 JSON。', { status: 400 })
  }
}

/**
 * Register the authenticated browser route used by the settings section.
 * The web server defaults to authenticated admission; the browser's existing
 * DSH session supplies that credential, so no plugin secret is needed.
 */
export function registerSettingsRoute(ctx, controller, { path = SETTINGS_ROUTE } = {}) {
  const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
  if (!webServer || typeof webServer.register !== 'function') return () => {}

  const handler = async (req, res) => {
    try {
      if (req.headers?.['sec-fetch-site'] === 'cross-site') {
        sendJson(res, 403, { ok: false, error: '跨站请求被拒绝。' })
        return
      }
      if (req.method === 'GET') {
        sendJson(res, 200, await controller.snapshot())
        return
      }
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'GET, POST')
        sendJson(res, 405, { ok: false, error: '不支持的请求方法。' })
        return
      }
      let body
      try {
        body = await readJson(req)
      } catch (error) {
        sendJson(res, error?.status || 400, { ok: false, error: error?.message || '请求体无效。' })
        return
      }
      sendJson(res, 200, await controller.handlePost(body))
    } catch (error) {
      if (res.headersSent) {
        try {
          res.end()
        } catch {
          // The response may already be closed.
        }
        return
      }
      const status = Number.isInteger(error?.status) ? error.status : 500
      sendJson(res, status, { ok: false, error: error?.message || 'DuMate 模型设置请求失败。' })
    }
  }

  const dispose = webServer.register({ kind: 'exact', path, handler })
  return () => {
    try {
      dispose?.()
    } catch {
      // Route cleanup races are harmless during profile recomposition.
    }
  }
}
