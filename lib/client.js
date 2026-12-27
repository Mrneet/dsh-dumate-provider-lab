import {
  CHAT_URL,
  MODELS_URL,
  buildDesktopHeaders,
  readDesktopLogin,
} from './auth.js'
import { TokenManager } from './token.js'
import { readLocalCatalog, fallbackModels, mergeLiveModels } from './catalog.js'
import { parseSSE, convertOpenAIStream, toOpenAIRequest, eventFromJson, errorFromResponse } from './openai.js'
import { DumateError } from './errors.js'
import { resolveRequestImages } from './images.js'
import { reasoningPlanFor } from './reasoning.js'

const CATALOG_TTL_MS = 10 * 60 * 1000
const CHAT_TIMEOUT_MS = 10 * 60 * 1000

export class DumateClient {
  constructor({ fetchImpl = (...args) => fetch(...args), env = process.env, userDataDir, enterpriseBase } = {}) {
    this.fetch = fetchImpl
    this.env = env
    this.userDataDir = userDataDir
    this.enterpriseBase = enterpriseBase
    this.tokens = new TokenManager({ fetchImpl })
    this.cache = undefined
    this.pending = undefined
    this.localModels = []
    this.lastLoad = undefined
  }

  login() {
    return readDesktopLogin({
      userDataDir: this.userDataDir,
      env: this.env,
      enterpriseBase: this.enterpriseBase,
    })
  }

  async getModels({ force = false } = {}) {
    if (!force && this.cache && Date.now() - this.cache.at < CATALOG_TTL_MS) return this.cache.models
    if (!force && this.pending) return this.pending
    const job = this.loadModels().finally(() => {
      if (this.pending === job) this.pending = undefined
    })
    this.pending = job
    return job
  }

  setModels(models) {
    this.cache = { at: Date.now(), models }
    return models
  }

  loaded(models, load) {
    this.lastLoad = { ...load, at: Date.now() }
    return this.setModels(models)
  }

  async loadModels() {
    const login = this.login()
    if (!login.ok) {
      this.localModels = []
      return this.loaded(fallbackModels(), { ok: false, source: 'static', error: login.error })
    }
    const local = readLocalCatalog(login, this.env)
    this.localModels = local
    let token
    try {
      token = (await this.tokens.get(login)).token
    } catch (error) {
      return this.loaded(local.length > 0 ? local : fallbackModels(), {
        ok: false,
        source: local.length > 0 ? 'local' : 'static',
        error: error?.message ?? String(error),
      })
    }
    let failure = 'DuMate 网关未返回模型列表。'
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let response
      try {
        response = await this.fetch(MODELS_URL, {
          method: 'GET',
          headers: buildDesktopHeaders(login, token, { accept: 'application/json' }),
          redirect: 'manual',
          signal: AbortSignal.timeout(15_000),
        })
      } catch (error) {
        failure = `无法连接 DuMate 模型列表：${error?.message ?? error}`
        break
      }
      if (response.status === 401 && attempt === 0) {
        this.tokens.invalidate(login)
        try {
          await response.body?.cancel?.()
        } catch {
          // The response is being discarded.
        }
        try {
          token = (await this.tokens.get(login, { force: true })).token
          continue
        } catch (error) {
          failure = error?.message ?? 'DuMate 登录态已失效。'
          break
        }
      }
      if (!response.ok) {
        failure = `DuMate 模型列表 HTTP ${response.status}`
        break
      }
      let payload
      try {
        payload = await response.json()
      } catch {
        failure = 'DuMate 模型列表返回无法解析的数据。'
        break
      }
      const live = Array.isArray(payload?.data) ? payload.data : []
      if (live.length > 0) return this.loaded(mergeLiveModels(live, local), { ok: true, source: 'gateway', error: null })
      failure = 'DuMate 网关返回了空的模型列表。'
      break
    }
    return this.loaded(local.length > 0 ? local : fallbackModels(), {
      ok: false,
      source: local.length > 0 ? 'local' : 'static',
      error: failure,
    })
  }

  async *chat(options, { attachments } = {}) {
    if (options.signal?.aborted) throw options.signal.reason ?? new DumateError('DuMate 请求已取消。')
    const login = this.login()
    if (!login.ok) throw new DumateError(login.error, { auth: true })
    const images = await resolveRequestImages(options.messages, attachments, options.signal)
    const modelInfo = (await this.getModels()).find((model) => model.id === options.model)
    const reasoningPlan = reasoningPlanFor(modelInfo)
    const body = toOpenAIRequest(options, { images, reasoningPlan })
    const signal = options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(CHAT_TIMEOUT_MS)])
      : AbortSignal.timeout(CHAT_TIMEOUT_MS)

    for (let attempt = 0; attempt < 2; attempt += 1) {
      let token
      try {
        token = (await this.tokens.get(login, { force: attempt > 0 })).token
      } catch (error) {
        if (error instanceof DumateError) throw error
        throw new DumateError(`读取 DuMate 令牌失败：${error?.message ?? error}`, { transport: true })
      }
      let response
      try {
        response = await this.fetch(CHAT_URL, {
          method: 'POST',
          headers: {
            ...buildDesktopHeaders(login, token, { accept: 'text/event-stream' }),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
          redirect: 'manual',
          signal,
        })
      } catch (error) {
        if (options.signal?.aborted) throw error
        if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
          throw new DumateError('DuMate 请求超时。', { timeout: true })
        }
        throw new DumateError(`无法连接 DuMate 网关：${error?.message ?? error}`, { transport: true })
      }
      if (response.status === 401 && attempt === 0) {
        this.tokens.invalidate(login)
        try {
          await response.body?.cancel?.()
        } catch {
          // The unauthorized response is being discarded before one refresh.
        }
        continue
      }
      if (response.status >= 300 && response.status < 400) {
        try {
          await response.body?.cancel?.()
        } catch {
          // The redirect response is not followed.
        }
        throw new DumateError('DuMate 登录态已失效（网关跳转到登录页），请重新登录百度搭子桌面端。', { auth: true, status: response.status })
      }
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        throw errorFromResponse(response.status, text)
      }
      const contentType = String(response.headers.get('content-type') ?? '').toLowerCase()
      if (contentType.includes('text/event-stream')) {
        if (!response.body) throw new DumateError('DuMate 返回了空的流式响应。', { transport: true })
        yield* convertOpenAIStream(parseSSE(response.body), { signal })
      } else {
        const text = await response.text()
        let payload
        try {
          payload = JSON.parse(text)
        } catch {
          throw new DumateError('DuMate 返回了无法解析的响应。', { status: response.status })
        }
        if (payload?.error) throw errorFromResponse(response.status, text)
        const events = (async function* () {
          yield* eventFromJson(payload)
        })()
        yield* convertOpenAIStream(events, { signal })
      }
      return
    }
    throw new DumateError('DuMate 授权无效，请重新登录百度搭子桌面端。', { auth: true })
  }
}
