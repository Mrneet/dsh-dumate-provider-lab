/**
 * Model selection is kept as plain data in the Host config. Schemastery
 * volatile fields arrive as references read through get(); tests can pass
 * plain values instead.
 */
export function readConfigField(config, name, fallback) {
  const raw = config?.[name]
  const value = raw && typeof raw.get === 'function' ? raw.get() : raw
  return value === undefined ? fallback : value
}

export function readSelection(config) {
  const enabled = readConfigField(config, 'modelSelectionEnabled', false) === true
  const rawIds = readConfigField(config, 'visibleModelIds', [])
  const visibleModelIds = Array.isArray(rawIds)
    ? [...new Set(rawIds.filter((id) => typeof id === 'string' && id.length > 0))]
    : []
  return { enabled, visibleModelIds }
}

export function filterModelsBySelection(models, selection) {
  if (!selection?.enabled) return models
  const allowed = new Set(selection.visibleModelIds)
  return models.filter((model) => allowed.has(model.id))
}

export function normalizeSelectionInput(input) {
  if (!input || typeof input !== 'object') throw new TypeError('缺少模型显示设置。')
  if (typeof input.selectionEnabled !== 'boolean') throw new TypeError('selectionEnabled 必须是布尔值。')
  if (!Array.isArray(input.visibleModelIds) || !input.visibleModelIds.every((id) => typeof id === 'string')) {
    throw new TypeError('visibleModelIds 必须是字符串数组。')
  }
  return {
    enabled: input.selectionEnabled,
    visibleModelIds: [...new Set(input.visibleModelIds.filter((id) => id.length > 0))],
  }
}
