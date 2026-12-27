import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { localAccountDir } from './auth.js'

// Internal helpers, embeddings and OCR entries share the gateway list with real
// chat models. Do not present them as selectable conversation models.
const INTERNAL_MODEL_RE =
  /^(model-(routing(?:2|3)?|followup(?:2)?|ppt-validate|artifact-validate|meeting-notes|reason-summary|wiki|gui-use|aiassist(?:2)?|coding-routing(?:2)?|mm(?:-fallback)?|compression|agent-perm)|qianfan-ocr(?:-.*)?|llm-mock|qwen2\.5-vl.*|qwen3-embedding(?:-.*)?|qwen3-reranker(?:-.*)?|dumate-image.*|tmp\d+-.*)$/i

const DISPLAY_NAMES = Object.freeze({
  'model-text': '智能路由',
  'dm-auto-model/text.L0': '自动路由 L0',
  'dm-auto-model/text.L1': '自动路由 L1',
  'dm-auto-model/text.L2': '自动路由 L2',
  'dm-auto-model/mm.L0': '自动多模态 L0',
  'dm-auto-model/mm.L1': '自动多模态 L1',
  'dm-auto-model/mm.L2': '自动多模态 L2',
  'deepseek-v41-flash': 'DeepSeek V4.1 Flash',
  'deepseek-v4-pro': 'DeepSeek V4 Pro',
  'deepseek-v4-flash-0731': 'DeepSeek V4 Flash',
  'qwen4-max': 'Qwen4 Max',
  'qwen3.8-max': 'Qwen3.8 Max',
  'qwen38-flash': 'Qwen3.8 Flash',
  'qwen3.5-397b-a17b': 'Qwen3.5 397B',
  'qwen3.5-27b': 'Qwen3.5 27B',
  'qwen3.5-35b-a3b': 'Qwen3.5 35B',
  'qwen2.5-vl-32b-instruct': 'Qwen2.5 VL',
  'glm-53': 'GLM-5.3',
  'glm-53-flash': 'GLM-5.3 Flash',
  'glm-54': 'GLM-5.4',
  'glm-5': 'GLM-5',
  'kimi-k31': 'Kimi K3.1 Pro',
  'kimi-k3': 'Kimi K3',
  'kimi-k3.2-flash': 'Kimi K3.2 Flash',
  'doubao-seed-2-0-pro': 'Doubao Seed 2.0 Pro',
  'doubao-seed-2-1-lite': 'Doubao Seed 2.1 Lite',
  'ernie-4.5-turbo-vl-32k': 'ERNIE 4.5 Turbo VL',
  'ernie-v55-flash-preview': 'ERNIE 5.5 Flash Preview',
  'minimax-m4': 'MiniMax M4',
  'model-tm-deepseek': 'DeepSeek (model-tm-deepseek)',
  'model-tm-qwen-small': 'Qwen Small',
})

// Used only when the desktop catalog and the live gateway list are both
// unavailable. Presence here does not imply that the seat may call the model.
const STATIC_MODELS = Object.freeze([
  ['model-text', 1_000_000, 384_000],
  ['dm-auto-model/text.L0', 1_000_000, 384_000],
  ['deepseek-v41-flash', 1_000_000, 384_000],
  ['deepseek-v4-pro', 1_000_000, 128_000],
  ['qwen3.8-max', 983_000, 128_000],
  ['glm-53', 1_000_000, 128_000],
  ['kimi-k3', 1_048_576, 128_000],
  ['doubao-seed-2-0-pro', 200_000, 32_000],
].map(([id, contextWindow, maxTokens]) => ({ id, name: DISPLAY_NAMES[id] ?? id, contextWindow, maxTokens })))

const positive = (value) => (Number.isSafeInteger(value) && value > 0 ? value : undefined)

export function capabilitiesFromGateway(row) {
  const hasInput = Array.isArray(row?.modalities?.input)
  const input = hasInput ? row.modalities.input.filter((item) => typeof item === 'string') : []
  const thinking = row?.thinking && typeof row.thinking === 'object' && typeof row.thinking.mode === 'string'
    ? {
        mode: row.thinking.mode,
        levels: Array.isArray(row.thinking.levels) ? row.thinking.levels.filter((level) => typeof level === 'string') : [],
        ...(typeof row.thinking.default_effort === 'string' ? { defaultEffort: row.thinking.default_effort } : {}),
      }
    : null
  return {
    image: hasInput ? input.includes('image') : null,
    video: hasInput ? input.includes('video') : null,
    thinking,
    // The gateway currently advertises no web-search capability field. null
    // deliberately means "unknown", not "unsupported".
    webSearch: null,
  }
}

export function isChatModel(id) {
  return Boolean(id) && !INTERNAL_MODEL_RE.test(String(id))
}

export function displayNameOf(id, rawName) {
  return DISPLAY_NAMES[id] || (typeof rawName === 'string' && rawName.trim()) || id
}

export function fallbackModels() {
  return STATIC_MODELS.map((model) => ({ ...model, source: 'static' }))
}

export function catalogPathFor(login, env = process.env) {
  const override = String(env.DUMATE_OPENCODE_CONFIG ?? '').trim()
  if (override) return isAbsolute(override) ? override : ''
  const accountDir = localAccountDir(login)
  return accountDir ? join(accountDir, 'config', 'opencode', 'opencode.json') : ''
}

export function readLocalCatalog(login, env = process.env) {
  const path = catalogPathFor(login, env)
  if (!path || !existsSync(path)) return []
  try {
    const json = JSON.parse(readFileSync(path, 'utf8'))
    const providers = json?.provider && typeof json.provider === 'object' ? json.provider : {}
    const preferred = providers.QianfanPersonalQuota?.models ?? {}
    const maps = Object.keys(preferred).length > 0 ? [preferred] : Object.values(providers).map((p) => p?.models).filter(Boolean)
    const seen = new Map()
    for (const map of maps) {
      if (!map || typeof map !== 'object') continue
      for (const [key, value] of Object.entries(map)) {
        if (!value || typeof value !== 'object') continue
        const id = String(value.id || key)
        if (!isChatModel(id) || seen.has(id)) continue
        const input = Array.isArray(value.modalities?.input) ? value.modalities.input : ['text']
        if (!input.includes('text')) continue
        const contextWindow = positive(value.limit?.context) ?? positive(value.limit?.input) ?? positive(value.contextWindow)
        const maxTokens = positive(value.limit?.output) ?? positive(value.maxTokens)
        seen.set(id, {
          id,
          name: displayNameOf(id, value.name),
          ...(contextWindow ? { contextWindow } : {}),
          ...(maxTokens ? { maxTokens } : {}),
          capabilities: {
            image: input.includes('image'),
            video: input.includes('video'),
            thinking: null,
            webSearch: null,
          },
          source: 'local',
        })
      }
    }
    return [...seen.values()]
  } catch {
    return []
  }
}

export function mergeLiveModels(liveRows, localModels) {
  const local = new Map(localModels.map((model) => [model.id, model]))
  const out = []
  const seen = new Set()
  for (const row of Array.isArray(liveRows) ? liveRows : []) {
    const id = typeof row?.id === 'string' ? row.id.trim() : ''
    if (!id || seen.has(id) || !isChatModel(id)) continue
    seen.add(id)
    const known = local.get(id)
    const contextWindow = positive(row?.limit?.input) ?? known?.contextWindow
    const maxTokens = positive(row?.limit?.output) ?? known?.maxTokens
    out.push({
      id,
      name: known?.name ?? displayNameOf(id, row?.name),
      ...(contextWindow ? { contextWindow } : {}),
      ...(maxTokens ? { maxTokens } : {}),
      capabilities: capabilitiesFromGateway(row),
      source: 'gateway',
    })
  }
  return out.length > 0 ? out : localModels.length > 0 ? localModels : fallbackModels()
}

export { STATIC_MODELS }
