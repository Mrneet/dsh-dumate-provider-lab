import { createHash } from 'node:crypto'
import {
  CONSOLE_BASE,
  ENTERPRISE_TOKEN_PATH,
  PERSONAL_TOKEN_PATH,
  buildCookieHeader,
  buildUserAgent,
} from './auth.js'
import { DumateError } from './errors.js'

const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000
const TOKEN_FALLBACK_TTL_MS = 60 * 60 * 1000

function tokenEndpoint(login) {
  return login.enterprise
    ? { base: login.enterpriseBase, path: ENTERPRISE_TOKEN_PATH }
    : { base: CONSOLE_BASE, path: PERSONAL_TOKEN_PATH }
}

function parseExpiry(value) {
  const ms = typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value : NaN
  return Number.isFinite(ms) && ms > Date.now() ? ms : 0
}

export class TokenManager {
  constructor({ fetchImpl = (...args) => fetch(...args) } = {}) {
    this.fetch = fetchImpl
    this.cache = new Map()
    this.pending = new Map()
  }

  keyOf(login) {
    const endpoint = tokenEndpoint(login)
    const cookieHeader = buildCookieHeader(login.cookies, new URL(endpoint.base).hostname)
    return `${endpoint.base}${endpoint.path}\0${createHash('sha256').update(cookieHeader).digest('hex')}`
  }

  invalidate(login) {
    if (login) this.cache.delete(this.keyOf(login))
    else this.cache.clear()
  }

  async get(login, { force = false } = {}) {
    const endpoint = tokenEndpoint(login)
    const hostname = new URL(endpoint.base).hostname
    const cookieHeader = buildCookieHeader(login.cookies, hostname)
    if (!cookieHeader) {
      throw new DumateError('未找到适用于 DuMate 企业工作台的登录 Cookie，请重新登录百度搭子桌面端。', { auth: true })
    }
    const key = this.keyOf(login)
    const cached = this.cache.get(key)
    if (!force && cached && cached.expiresAt - TOKEN_REFRESH_MARGIN_MS > Date.now()) return cached
    if (!force && this.pending.has(key)) return this.pending.get(key)

    const job = (async () => {
      const headers = {
        Cookie: cookieHeader,
        Accept: 'application/json',
        Referer: `${endpoint.base}/`,
        'User-Agent': buildUserAgent(login.appVersion, login.platform),
      }
      if (!login.enterprise) {
        headers['dumate-version'] = login.appVersion
        headers['X-Dumate-Client-Type'] = 'desktop'
      }
      let response
      try {
        response = await this.fetch(endpoint.base + endpoint.path, {
          method: 'GET',
          headers,
          redirect: 'manual',
          signal: AbortSignal.timeout(20_000),
        })
      } catch (error) {
        throw new DumateError(`无法连接 DuMate 令牌服务：${error?.message ?? error}`, {
          transport: true,
          timeout: error?.name === 'TimeoutError',
        })
      }
      if (response.status >= 300 && response.status < 400) {
        try {
          await response.body?.cancel?.()
        } catch {
          // The redirect response is being discarded.
        }
        throw new DumateError('DuMate 登录态已失效（令牌接口跳转到登录页），请重新登录百度搭子桌面端。', { auth: true, status: response.status })
      }
      if (response.status === 401 || response.status === 403) {
        throw new DumateError('DuMate 登录态已失效或没有接口权限，请重新登录百度搭子桌面端。', { auth: true, status: response.status })
      }
      const text = await response.text()
      let payload
      try {
        payload = JSON.parse(text)
      } catch {
        if (/登录|login|<!DOCTYPE|<html/i.test(text.slice(0, 500))) {
          throw new DumateError('DuMate 登录态已失效（接口返回登录页），请重新登录百度搭子桌面端。', { auth: true })
        }
        throw new DumateError(`DuMate 令牌接口返回了非 JSON 响应（HTTP ${response.status}）`, { status: response.status })
      }
      if (!response.ok) {
        throw new DumateError(payload?.message || payload?.error_message || `DuMate 令牌接口 HTTP ${response.status}`, { status: response.status })
      }
      if (!login.enterprise && payload?.code !== undefined && payload.code !== 0) {
        throw new DumateError(typeof payload.message === 'string' ? payload.message : `DuMate 令牌接口错误（code ${payload.code}）`, { status: 401 })
      }
      const result = payload?.result ?? payload
      const token = typeof result?.token === 'string' ? result.token.trim() : ''
      if (!token) throw new DumateError('DuMate 未返回有效的网关令牌，请重新登录百度搭子桌面端。', { auth: true })
      const expiresAt = parseExpiry(result?.expired_at) || parseExpiry(result?.expiredAt) || Date.now() + TOKEN_FALLBACK_TTL_MS
      const value = { token, expiresAt }
      this.cache.set(key, value)
      return value
    })().finally(() => this.pending.delete(key))

    this.pending.set(key, job)
    return job
  }
}
