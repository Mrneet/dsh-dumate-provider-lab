/**
 * Translate DuMate's gateway thinking metadata into DSH reasoning levels.
 *
 * The gateway lists `thinking.mode` (never / switchable / always), optionally
 * `levels` and `default_effort` for each model. A live probe against
 * `glm-53-flash` showed reasoning_tokens 7 at low and 63/67 at high, so declared
 * levels are sent as `reasoning_effort` together with the gateway's thinking
 * toggle fields. Models with switchable thinking but no declared levels get a
 * binary off/high choice. The one special case is deepseek-v41-flash: its
 * highest level is `max`, documented by the reference plugins' live probes.
 */

const VALID_LEVELS = new Set(['low', 'medium', 'high'])
const EFFORT_NAMES = Object.freeze({
  off: 'Off',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  max: 'Max',
})
const EFFORT_DESCRIPTIONS = Object.freeze({
  off: 'Turn thinking off for this request.',
  low: 'Prefer faster, lighter reasoning.',
  medium: 'Use the model\'s balanced thinking level.',
  high: 'Think more deeply for harder tasks.',
  max: 'Use the highest thinking level offered by this model.',
})

function effortEntry(id) {
  return {
    id,
    name: EFFORT_NAMES[id] ?? id,
    ...(EFFORT_DESCRIPTIONS[id] ? { description: EFFORT_DESCRIPTIONS[id] } : {}),
  }
}

/**
 * Derive the model route's reasoning choices from the gateway metadata.
 * Returns undefined when the model offers no selectable reasoning control.
 */
export function reasoningPlanFor(model) {
  if (!model || typeof model !== 'object') return undefined
  const id = String(model.id ?? '').toLowerCase()
  const thinking = model.capabilities?.thinking
  const mode = thinking && typeof thinking.mode === 'string' ? thinking.mode : ''
  if (mode !== 'switchable' && mode !== 'always') return undefined

  const levels = Array.isArray(thinking.levels)
    ? [...new Set(thinking.levels.map((level) => String(level).toLowerCase()).filter((level) => VALID_LEVELS.has(level)))]
    : []
  if (levels.length > 0) {
    const effortIds = mode === 'switchable' ? ['off', ...levels] : levels
    const defaultEffort = typeof thinking.defaultEffort === 'string' && effortIds.includes(thinking.defaultEffort)
      ? thinking.defaultEffort
      : mode === 'always' ? levels[0] : undefined
    return {
      wireStyle: 'levels',
      efforts: effortIds.map(effortEntry),
      ...(defaultEffort ? { defaultEffort } : {}),
    }
  }

  if (id === 'deepseek-v41-flash') {
    return {
      wireStyle: 'v41',
      efforts: ['off', 'high', 'max'].map(effortEntry),
    }
  }

  if (mode === 'switchable') {
    return {
      wireStyle: 'toggle',
      efforts: ['off', 'high'].map(effortEntry),
    }
  }

  return {
    wireStyle: 'toggle',
    efforts: ['high'].map(effortEntry),
  }
}

export function reasoningInfoFor(model) {
  const plan = reasoningPlanFor(model)
  if (!plan) return undefined
  return {
    efforts: plan.efforts,
    ...(plan.defaultEffort ? { defaultEffort: plan.defaultEffort } : {}),
  }
}

/**
 * Add the selected thinking controls to an outbound chat-completions body.
 * With no selected effort the body is left untouched (upstream default).
 */
export function applyReasoning(body, effort, plan) {
  if (!body || typeof body !== 'object' || !plan || typeof effort !== 'string') return body
  if (!plan.efforts.some((entry) => entry.id === effort)) return body
  if (effort === 'off') {
    body.reasoning_effort = 'none'
    body.thinking = { ...(body.thinking && typeof body.thinking === 'object' ? body.thinking : {}), type: 'disabled' }
    body.enable_thinking = false
    return body
  }
  let wireEffort = effort
  if (plan.wireStyle === 'v41') wireEffort = effort === 'max' ? 'max' : 'high'
  else if (plan.wireStyle === 'toggle') wireEffort = 'high'
  body.reasoning_effort = wireEffort
  body.thinking = { ...(body.thinking && typeof body.thinking === 'object' ? body.thinking : {}), type: 'enabled' }
  body.enable_thinking = true
  return body
}
