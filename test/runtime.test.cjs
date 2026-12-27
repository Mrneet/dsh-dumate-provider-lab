const assert = require('node:assert/strict')
const { registerHooks } = require('node:module')
const { pathToFileURL } = require('node:url')
const { test } = require('node:test')

assert.ok(process.env.DSH_INSTALL_DIR, '需要 DSH Desktop 提供 DSH_INSTALL_DIR')
const paths = [process.env.DSH_INSTALL_DIR]
const { Context } = require(require.resolve('@deepseek-ai/cordis', { paths }))
const llmId = '@deepseek-ai/dsh-llm'
const llmFile = require.resolve(llmId, { paths })
const schemasteryId = '@deepseek-ai/schemastery'
const schemasteryFile = require.resolve(schemasteryId, { paths })
const { LlmRuntime } = require(llmFile)
const manifest = require('../package.json')
const shipped = require(require.resolve(`${llmId}/package.json`, { paths }))

// Resolve only the plugin's shipped peer, without installing or linking packages.
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === llmId) return nextResolve(pathToFileURL(llmFile).href, context)
    if (specifier === schemasteryId) return nextResolve(pathToFileURL(schemasteryFile).href, context)
    return nextResolve(specifier, context)
  },
})
let plugin
try {
  plugin = require('../index.js')
} finally {
  hook.deregister()
}

const collect = async (stream) => {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

test('offline fixture streams and cancellation still work on the declared runtime', async () => {
  assert.equal(shipped.version, manifest.engines.dsh)
  const ctx = new Context()
  const llmFiber = ctx.plugin(LlmRuntime)
  const fixtureFiber = ctx.plugin({
    inject: ['llm'],
    apply(scope) {
      scope.effect(() => {
        const registration = scope.llm.registerAdapter([plugin.OFFLINE_PROVIDER], new plugin.OfflineFixtureAdapter())
        return () => registration()
      })
    },
  })
  try {
    await llmFiber
    await fixtureFiber
    const provider = plugin.OFFLINE_PROVIDER
    const model = 'offline-fixture'
    assert.equal(await ctx.llm.isModelInCatalog(provider, model), true)
    assert.deepEqual((await ctx.llm.listModels(provider))[0].inputModalities, ['text'])

    const call = await ctx.llm.prepareCall({ provider, model })
    const chunks = await collect(call.stream(Object.freeze({ provider, model, messages: Object.freeze([]) })))
    assert.deepEqual(chunks.map((chunk) => chunk.type), [
      'block-start', 'text-delta', 'text-delta', 'text-delta', 'block-end', 'finish',
    ])
    const text = chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => chunk.text).join('')
    assert.equal(text, '这是离线模拟响应，未调用 DuMate，未消耗企业资源点。')
    assert.equal(chunks.at(-2).block.text, text)
    assert.equal(chunks.at(-1).reason.kind, 'stop')

    const invalid = await collect(ctx.llm.stream({ provider, model: 'unlisted', messages: [] }))
    assert.equal(invalid.at(-1).reason.failure.code, 'MODEL_NOT_FOUND')

    const abort = new AbortController()
    const cancelled = []
    for await (const chunk of ctx.llm.stream({ provider, model, messages: [], signal: abort.signal })) {
      cancelled.push(chunk)
      if (chunk.type === 'text-delta') abort.abort()
    }
    assert.equal(cancelled.filter((chunk) => chunk.type === 'text-delta').length, 1)
    assert.equal(cancelled.at(-1).reason.kind, 'aborted')
  } finally {
    await fixtureFiber.dispose()
    await llmFiber.dispose()
  }
})

test('production entry registers the DuMate provider and removes it on unload', async () => {
  const ctx = new Context()
  const llmFiber = ctx.plugin(LlmRuntime)
  const pluginFiber = ctx.plugin(plugin)
  try {
    await llmFiber
    await pluginFiber
    assert.ok(ctx.llm.listProviders().some((entry) => entry.id === plugin.DUMATE_PROVIDER))
    assert.equal(ctx.llm.listProviders().some((entry) => entry.id === plugin.OFFLINE_PROVIDER), false)
    await pluginFiber.dispose()
    assert.equal(ctx.llm.listProviders().some((entry) => entry.id === plugin.DUMATE_PROVIDER), false)
  } finally {
    await pluginFiber.dispose()
    await llmFiber.dispose()
  }
})
