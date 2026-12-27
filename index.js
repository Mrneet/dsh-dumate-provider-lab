import { setTimeout as pause } from 'node:timers/promises'
import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import z from '@deepseek-ai/schemastery'
import { DumateClient } from './lib/client.js'
import { mapToLlmError } from './lib/errors.js'
import { filterModelsBySelection, readSelection } from './lib/selection.js'
import { createSettingsController } from './lib/settings.js'
import { registerSettingsRoute } from './lib/settings-route.js'
import { reasoningInfoFor } from './lib/reasoning.js'
import { imageRequestTargetFor } from './lib/images.js'

export const name = 'dsh-dumate-provider-lab'
export const inject = ['llm']
export const DUMATE_PROVIDER = 'dumate'
export const OFFLINE_PROVIDER = 'dumate-provider-lab'

const asVolatile = (schema) => (typeof schema.volatile === 'function' ? schema.volatile() : schema)

export const Config = z.object({
  modelSelectionEnabled: asVolatile(z.boolean().default(false).description(
    'Only show the models listed in visibleModelIds. The settings page sets this when you save a selection.',
  )),
  visibleModelIds: asVolatile(z.array(z.string()).default([]).description(
    'DuMate model IDs to show when modelSelectionEnabled is true. Empty means show no DuMate models until one is selected.',
  )),
})

/**
 * Fixed-response adapter kept for isolated, zero-network regression tests.
 * It is not registered by the production plugin entry.
 */
export class OfflineFixtureAdapter extends LlmAdapter {
  providerInfo() {
    return { id: OFFLINE_PROVIDER, name: 'DuMate 接入验证（离线）' }
  }

  async listModels(provider) {
    if (provider !== OFFLINE_PROVIDER) return []
    return [{
      provider: OFFLINE_PROVIDER,
      id: 'offline-fixture',
      name: '离线演示 · 固定文本',
      description: '只验证 DSH 流式链路，不进行模型推理。',
      inputModalities: ['text'],
    }]
  }

  async resolveModel(provider, model, signal) {
    signal?.throwIfAborted()
    if (provider !== OFFLINE_PROVIDER || model !== 'offline-fixture') {
      throw new LlmError('离线演示没有这个模型。', 'MODEL_NOT_FOUND')
    }
    return {
      provider: OFFLINE_PROVIDER,
      id: 'offline-fixture',
      name: '离线演示 · 固定文本',
      inputModalities: ['text'],
    }
  }

  async *stream({ signal }) {
    const parts = ['这是离线模拟响应，', '未调用 DuMate，', '未消耗企业资源点。']
    signal?.throwIfAborted()
    yield { type: 'block-start', index: 0, blockType: 'text' }
    for (const text of parts) {
      await pause(20, undefined, { signal })
      yield { type: 'text-delta', index: 0, text }
    }
    signal?.throwIfAborted()
    yield { type: 'block-end', index: 0, block: { type: 'text', text: parts.join('') } }
    signal?.throwIfAborted()
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/**
 * DuMate provider backed by the locally signed-in desktop seat. Text only for
 * now: images are deliberately not advertised, and tools/history pass through
 * as OpenAI Chat Completions messages.
 */
export class DumateProviderAdapter extends LlmAdapter {
  constructor({
    client = new DumateClient(),
    getSelection = () => ({ enabled: false, visibleModelIds: [] }),
    getAttachments = () => undefined,
  } = {}) {
    super()
    this.client = client
    this.getSelection = getSelection
    this.getAttachments = getAttachments
  }

  providerInfo(provider = DUMATE_PROVIDER) {
    return { id: provider, name: '百度搭子 DuMate' }
  }

  async listModels(provider) {
    if (provider !== DUMATE_PROVIDER) return []
    const models = filterModelsBySelection(await this.client.getModels(), this.getSelection())
    return models.map((model) => ({
      provider: DUMATE_PROVIDER,
      id: model.id,
      name: model.name || model.id,
      inputModalities: model.capabilities?.image === true ? ['text', 'image'] : ['text'],
    }))
  }

  async resolveModel(provider, model, signal) {
    signal?.throwIfAborted()
    if (provider !== DUMATE_PROVIDER) throw new LlmError('未知的 DuMate 供应商。', 'MODEL_NOT_FOUND')
    let models = await this.client.getModels()
    let hit = models.find((entry) => entry.id === model)
    if (!hit) {
      models = await this.client.getModels({ force: true })
      hit = models.find((entry) => entry.id === model)
    }
    signal?.throwIfAborted()
    if (!hit) throw new LlmError(`模型 ${model} 不在当前 DuMate 可用清单中。`, 'MODEL_NOT_FOUND')
    const reasoning = reasoningInfoFor(hit)
    return {
      provider: DUMATE_PROVIDER,
      id: hit.id,
      name: hit.name || hit.id,
      inputModalities: hit.capabilities?.image === true ? ['text', 'image'] : ['text'],
      ...(hit.contextWindow ? { context: { contextWindow: hit.contextWindow } } : {}),
      ...(reasoning ? { reasoning } : {}),
    }
  }

  imageRequestTarget(provider, model, image) {
    return imageRequestTargetFor(image)
  }

  async *stream(options) {
    if (options.provider !== DUMATE_PROVIDER) {
      throw new LlmError('未知的 DuMate 供应商。', 'MODEL_NOT_FOUND')
    }
    try {
      yield* this.client.chat(options, { attachments: this.getAttachments() })
    } catch (error) {
      if (options.signal?.aborted) throw error
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw new LlmError('DuMate 请求超时。', 'TIMEOUT')
      }
      throw mapToLlmError(error, LlmError)
    }
  }
}

export function apply(ctx, config = {}) {
  const client = new DumateClient()
  const adapter = new DumateProviderAdapter({
    client,
    getSelection: () => readSelection(config),
    getAttachments: () => ctx.get('attachments'),
  })

  let registration
  ctx.effect(() => {
    registration = ctx.llm.registerAdapter([DUMATE_PROVIDER], adapter)
    return () => registration()
  })

  const announce = () => {
    if (!registration) return
    try {
      registration.replace?.([DUMATE_PROVIDER])
    } catch {
      // The adapter may already be disposed during profile recomposition.
    }
  }
  const controller = createSettingsController({
    client,
    getSelection: () => readSelection(config),
    saveSelection: async (selection) => {
      const editor = ctx.get('configEditor')
      const entry = ctx.fiber?.entry
      if (!editor || typeof editor.edit !== 'function' || !entry) {
        throw new Error('当前 DSH 未提供可写的插件配置。')
      }
      await editor.edit(entry, (current) => ({
        ...current,
        modelSelectionEnabled: selection.enabled,
        visibleModelIds: selection.visibleModelIds,
      }))
    },
    announce,
  })
  ctx.effect(() => registerSettingsRoute(ctx, controller))
}
