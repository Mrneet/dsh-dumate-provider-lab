import { createDecipheriv } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const GATEWAY_BASE = 'https://dumate-svc.baidu.com/gateway/apis/v1'
export const CHAT_URL = `${GATEWAY_BASE}/chat/completions`
export const MODELS_URL = `${GATEWAY_BASE}/models`
export const CONSOLE_BASE = 'https://console.bce.baidu.com'
export const ENTERPRISE_TOKEN_PATH = '/api/dumate-enterprise/app/v1/user_token'
export const PERSONAL_TOKEN_PATH = '/api/dumate/app/token/get'
export const FALLBACK_APP_VERSION = '1.0.103'

export function desktopUserDataDir({ env = process.env, platform = process.platform, home = homedir() } = {}) {
  const override = String(env.DUMATE_USER_DATA_DIR ?? '').trim()
  if (override) return override
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'qianfan-desktop-app')
  if (platform === 'linux') return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'qianfan-desktop-app')
  return join(env.APPDATA || '', 'qianfan-desktop-app')
}

export function validateEnterpriseBase(raw) {
  const value = String(raw ?? '').trim().replace(/\/+$/, '')
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return ''
    if (!/^([a-z0-9-]+\.)*dumate\.cn$/i.test(url.hostname)) return ''
    if (url.pathname !== '/' && url.pathname !== '') return ''
    return url.origin
  } catch {
    return ''
  }
}

export function cookieMatchesHostname(cookie, hostname) {
  if (!cookie || typeof cookie.name !== 'string' || typeof cookie.domain !== 'string' || !cookie.domain) return false
  const domain = cookie.domain.startsWith('.') ? cookie.domain.slice(1) : cookie.domain
  return Boolean(hostname) && (hostname === domain || hostname.endsWith(`.${domain}`))
}

export function buildCookieHeader(cookies, hostname) {
  return (Array.isArray(cookies) ? cookies : [])
    .filter((cookie) => cookieMatchesHostname(cookie, hostname))
    .map((cookie) => {
      let value = String(cookie.value ?? '').replace(/^["']+|["']+$/g, '')
      if (/[:|;=\s]/.test(value)) value = `"${value}"`
      return `${cookie.name}=${value}`
    })
    .join('; ')
}

export function extractCsrfToken(cookies, hostname) {
  const hit = (Array.isArray(cookies) ? cookies : []).find(
    (cookie) => cookie?.name === 'bce-user-info' && cookieMatchesHostname(cookie, hostname),
  )
  return hit ? String(hit.value ?? '').replace(/^["']+|["']+$/g, '') : ''
}

function readAppVersion(dir) {
  try {
    const raw = JSON.parse(readFileSync(join(dir, 'dumate-install.json'), 'utf8'))
    if (typeof raw?.version === 'string' && /^\d+\.\d+\.\d+$/.test(raw.version)) return raw.version
  } catch {
    // The installer record is optional.
  }
  try {
    const raw = JSON.parse(readFileSync(join(dir, 'app.json'), 'utf8'))
    const candidates = [raw?.fileAssociationSyncVersion, ...Object.keys(raw?.launchedVersions ?? {})]
      .filter((version) => typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version))
      .map((version) => version.split('.').map(Number))
      .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])
    if (candidates.length > 0) return candidates.at(-1).join('.')
  } catch {
    // Older clients do not have app.json.
  }
  return FALLBACK_APP_VERSION
}

export function readDeviceId({ userDataDir, env = process.env } = {}) {
  const override = String(env.DUMATE_DEVICE_ID ?? '').trim()
  if (override) return /^\d+\|[A-Za-z0-9._-]+$/.test(override) ? override : ''
  try {
    const raw = JSON.parse(readFileSync(join(userDataDir, 'qianfan_desk_xdg', 'data', 'sts', 'device_id.json'), 'utf8'))
    const value = String(raw?.device_id ?? raw?.deviceId ?? raw?.id ?? '').trim()
    return /^\d+\|[A-Za-z0-9._-]+$/.test(value) ? value : ''
  } catch {
    return ''
  }
}

export function buildUserAgent(appVersion = FALLBACK_APP_VERSION, platform = process.platform) {
  const os = platform === 'darwin'
    ? 'Macintosh; Intel Mac OS X 10_15_7'
    : platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : 'X11; Linux x86_64'
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) DuMate/${appVersion} Chrome/150.0.7871.114 Electron/43.1.1 Safari/537.36`
}

/**
 * Read the active desktop login only. Both files are opened read-only; cookie
 * values never leave memory except as the exact request header they describe.
 */
export function readDesktopLogin({
  userDataDir,
  env = process.env,
  platform = process.platform,
  enterpriseBase,
} = {}) {
  const dir = userDataDir || desktopUserDataDir({ env, platform })
  const authPath = join(dir, 'auth.json')
  const keyPath = join(dir, '.cookie-key')
  let auth
  let key
  try {
    const st = statSync(authPath)
    if (!st.isFile() || st.size <= 0 || st.size > 1024 * 1024) return { ok: false, error: 'DuMate 登录文件大小异常' }
    auth = JSON.parse(readFileSync(authPath, 'utf8'))
    key = readFileSync(keyPath)
  } catch {
    return { ok: false, error: '未找到可读取的 DuMate 桌面登录态，请先登录百度搭子桌面端' }
  }
  if (!Buffer.isBuffer(key) || key.length !== 32) return { ok: false, error: '.cookie-key 不是有效的 32 字节密钥' }
  if (typeof auth?.cookies !== 'string' || !auth.cookies) {
    return { ok: false, error: 'DuMate 桌面登录文件里没有 cookies，请先登录百度搭子' }
  }
  let cookies
  try {
    const raw = Buffer.from(auth.cookies, 'base64')
    if (raw.length < 29) return { ok: false, error: 'DuMate cookies 密文长度异常' }
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12))
    decipher.setAuthTag(raw.subarray(12, 28))
    cookies = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'))
  } catch {
    return { ok: false, error: '无法解密 DuMate 桌面登录态，请重新登录百度搭子桌面端' }
  }
  if (!Array.isArray(cookies) || cookies.length === 0) return { ok: false, error: 'DuMate 登录态为空' }

  const profiles = Array.isArray(auth.accountProfiles) ? auth.accountProfiles.filter((p) => p && typeof p === 'object') : []
  const active = auth.activeProfileId
    ? profiles.find((profile) => profile?.profileId === auth.activeProfileId)
    : profiles.length === 1 ? profiles[0] : undefined
  if (!active) return { ok: false, error: 'DuMate 登录态里没有当前激活的账号' }

  const enterprise = auth.activeProviderType === 'enterprise'
  let base = ''
  if (enterprise) {
    base = validateEnterpriseBase(enterpriseBase) || validateEnterpriseBase(auth.enterpriseApiBaseUrl)
    if (!base) return { ok: false, error: '企业版登录缺少有效的企业工作台地址' }
  }

  return {
    ok: true,
    source: 'desktop',
    cookies,
    enterprise,
    enterpriseBase: base || undefined,
    bceAccountId: String(active.bceAccountId ?? ''),
    accountId: String(active.bceAccountId ?? ''),
    accountName: String(active.displayName ?? ''),
    tenantName: String(active.tenantName ?? ''),
    appVersion: readAppVersion(dir),
    platform,
    userDataDir: dir,
  }
}

export function accountIdHeader(login) {
  if (login.enterprise) return 'global'
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(login.accountId) ? login.accountId : 'global'
}

export function buildDesktopHeaders(login, token, { accept = 'application/json' } = {}) {
  const originBase = login.enterprise ? login.enterpriseBase : CONSOLE_BASE
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: accept,
    'User-Agent': buildUserAgent(login.appVersion, login.platform),
    'X-Dumate-Client-Type': 'desktop',
    'X-Dumate-Account-Id': accountIdHeader(login),
    'dumate-version': login.appVersion,
    'X-Requested-With': 'XMLHttpRequest',
    Origin: originBase,
    Referer: `${originBase}/`,
    'X-Dumate-Prd-Source': login.enterprise ? 'enterprise' : 'personal',
  }
  const csrf = extractCsrfToken(login.cookies, new URL(originBase).hostname)
  if (csrf) headers.csrftoken = csrf
  const deviceId = readDeviceId({ userDataDir: login.userDataDir })
  if (deviceId) headers['X-Dumate-Device-Id'] = deviceId
  return headers
}

export function localAccountDir(login) {
  const root = join(login.userDataDir, 'qianfan_desk_xdg')
  const id = String(login.bceAccountId || '')
  if (/^[a-zA-Z0-9_-]{1,160}$/.test(id) && existsSync(join(root, id))) return join(root, id)
  try {
    const dirs = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !['global', 'data'].includes(entry.name) && /^[a-zA-Z0-9_-]{1,160}$/.test(entry.name))
    if (dirs.length === 1) return join(root, dirs[0].name)
  } catch {
    // No desktop catalog.
  }
  return ''
}
