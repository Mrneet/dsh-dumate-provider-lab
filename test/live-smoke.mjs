// Opt-in live check. Reads the active desktop seat and sends ONE small request.
// Run only when you intend a real request that may consume DuMate resources:
//   DUMATE_LIVE_TEST=1 ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test/live-smoke.mjs
import { createRequire } from 'node:module'
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'

if (process.env.DUMATE_LIVE_TEST !== '1') {
  console.log('跳过实网测试（未设置 DUMATE_LIVE_TEST=1）')
  process.exit(0)
}

const require = createRequire(import.meta.url)
const paths = [process.env.DSH_INSTALL_DIR]
const llmId = '@deepseek-ai/dsh-llm'
const llmFile = require.resolve(llmId, { paths })
const { Context } = require(require.resolve('@deepseek-ai/cordis', { paths }))
const { LlmRuntime, createUserMessage } = require(llmFile)
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === llmId) return nextResolve(pathToFileURL(llmFile).href, context)
    return nextResolve(specifier, context)
  },
})
let plugin
let clientModule
try {
  plugin = await import('../index.js')
  clientModule = await import('../lib/client.js')
} finally {
  hook.deregister()
}

const modelId = process.env.DUMATE_SMOKE_MODEL || 'model-text'
const maxTokens = Number(process.env.DUMATE_SMOKE_MAX_TOKENS || 64)
const client = new clientModule.DumateClient()
const models = await client.getModels({ force: true })
console.log(`可用模型: ${models.length}；选择: ${modelId}`)
if (!models.some((model) => model.id === modelId)) throw new Error('所选模型不在当前网关清单中')

const ctx = new Context()
const llmFiber = ctx.plugin(LlmRuntime)
try {
  await llmFiber
  const fiber = ctx.plugin({
    inject: ['llm'],
    apply(scope) {
      scope.effect(() => {
        const registration = scope.llm.registerAdapter([plugin.DUMATE_PROVIDER], new plugin.DumateProviderAdapter({ client }))
        return () => registration()
      })
    },
  })
  await fiber
  try {
    const user = createUserMessage({ content: [{ type: 'text', text: '只回复：连接成功' }], source: { kind: 'user' } })
    const types = []
    let text = ''
    let finish
    let usage
    for await (const chunk of ctx.llm.stream({
      provider: plugin.DUMATE_PROVIDER,
      model: modelId,
      messages: [user],
      maxTokens,
    })) {
      types.push(chunk.type)
      if (chunk.type === 'text-delta') text += chunk.text
      if (chunk.type === 'reasoning-delta') process.stdout.write(`[思考片段 ${chunk.text.length} 字符]`)
      if (chunk.type === 'usage') usage = chunk.usage
      if (chunk.type === 'finish') finish = chunk.reason
    }
    console.log('返回文本:', JSON.stringify(text))
    console.log('结束原因:', JSON.stringify(finish))
    console.log('用量:', JSON.stringify(usage ?? null))
    console.log('块类型:', types.join(','))
    if (finish?.kind !== 'stop') process.exitCode = 1
  } finally {
    await fiber.dispose()
  }
} finally {
  await llmFiber.dispose()
}
