import { filterModelsBySelection, normalizeSelectionInput } from './selection.js'
import { DumateError } from './errors.js'

export async function buildSettingsSnapshot(client, selection) {
  const models = await client.getModels()
  const visible = new Set(filterModelsBySelection(models, selection).map((model) => model.id))
  return {
    ok: true,
    selection: {
      enabled: selection.enabled,
      visibleModelIds: [...selection.visibleModelIds],
    },
    models: models.map((model) => ({
      id: model.id,
      name: model.name || model.id,
      ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
      ...(model.maxTokens ? { maxTokens: model.maxTokens } : {}),
      source: model.source || 'unknown',
      capabilities: model.capabilities ?? null,
      visible: visible.has(model.id),
    })),
    total: models.length,
    visibleCount: visible.size,
    fetchedAt: client.cache?.at ?? null,
    lastLoad: client.lastLoad ?? null,
  }
}

export function createSettingsController({ client, getSelection, saveSelection, announce = () => {} }) {
  async function snapshot() {
    return buildSettingsSnapshot(client, getSelection())
  }

  async function handlePost(body) {
    if (!body || typeof body !== 'object') throw new DumateError('请求体格式无效。', { status: 400 })
    if (body.action === 'refresh') {
      await client.getModels({ force: true })
      announce()
      return snapshot()
    }
    if (body.action === 'save') {
      let selection
      try {
        selection = normalizeSelectionInput(body)
      } catch (error) {
        throw new DumateError(error.message, { status: 400 })
      }
      if (typeof saveSelection !== 'function') {
        throw new DumateError('当前 DSH 环境无法保存插件配置。', { status: 503 })
      }
      try {
        await saveSelection(selection)
      } catch (error) {
        throw new DumateError(`保存模型显示设置失败：${error?.message ?? error}`, { status: 500 })
      }
      announce()
      return snapshot()
    }
    throw new DumateError('不支持的模型设置操作。', { status: 400 })
  }

  return { snapshot, handlePost }
}
