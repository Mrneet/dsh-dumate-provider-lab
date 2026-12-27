// Opt-in live check for DSH durable attachment -> DuMate image request.
// Run only when you intend a real request that may consume DuMate resources:
//   DUMATE_LIVE_TEST=1 ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test/live-images.mjs
import { createRequire } from 'node:module'
import { registerHooks } from 'node:module'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

if (process.env.DUMATE_LIVE_TEST !== '1') {
  console.log('跳过实网图片测试（未设置 DUMATE_LIVE_TEST=1）')
  process.exit(0)
}

const require = createRequire(import.meta.url)
const paths = [process.env.DSH_INSTALL_DIR]
const llmId = '@deepseek-ai/dsh-llm'
const llmFile = require.resolve(llmId, { paths })
const schemasteryId = '@deepseek-ai/schemastery'
const schemasteryFile = require.resolve(schemasteryId, { paths })
const { Context } = require(require.resolve('@deepseek-ai/cordis', { paths }))
const { LlmRuntime, createUserMessage } = require(llmFile)
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === llmId) return nextResolve(pathToFileURL(llmFile).href, context)
    if (specifier === schemasteryId) return nextResolve(pathToFileURL(schemasteryFile).href, context)
    return nextResolve(specifier, context)
  },
})
let plugin
let clientModule
let LocalAttachmentStore
try {
  plugin = await import('../index.js')
  clientModule = await import('../lib/client.js')
  LocalAttachmentStore = (await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-attachment-local', { paths })).href)).default
} finally {
  hook.deregister()
}

const tempHome = mkdtempSync(join(tmpdir(), 'dsh-dumate-live-image-'))
const ctx = new Context()
let storeFiber
let llmFiber
let adapterFiber
try {
  storeFiber = ctx.plugin(LocalAttachmentStore, { dshHome: tempHome })
  await storeFiber
  const store = ctx.get('attachments')
  if (!store) throw new Error('附件服务没有激活')
  const png = readFileSync(new URL('./fixtures/red-64.png', import.meta.url))
  const ref = await store.saveImage({ data: png, mediaType: 'image/png', name: 'red-64.png' })
  console.log('图片已存入临时附件库:', ref.width, 'x', ref.height, ref.mediaType, ref.bytes, 'bytes')

  llmFiber = ctx.plugin(LlmRuntime)
  await llmFiber
  const client = new clientModule.DumateClient()
  const adapter = new plugin.DumateProviderAdapter({
    client,
    getAttachments: () => ctx.get('attachments'),
  })
  adapterFiber = ctx.plugin({
    inject: ['llm'],
    apply(scope) {
      scope.effect(() => {
        const registration = scope.llm.registerAdapter([plugin.DUMATE_PROVIDER], adapter)
        return () => registration()
      })
    },
  })
  await adapterFiber

  const model = process.env.DUMATE_SMOKE_IMAGE_MODEL || 'qwen38-flash'
  const info = await ctx.llm.resolveModelInfo(plugin.DUMATE_PROVIDER, model)
  console.log('模型声明:', JSON.stringify({
    inputModalities: info.inputModalities,
    reasoning: info.reasoning?.efforts?.map((entry) => entry.id) ?? [],
  }))
  const user = createUserMessage({
    content: [
      { type: 'text', text: '图片中的主要颜色是什么？只回答颜色。' },
      { type: 'image', attachment: ref },
    ],
    source: { kind: 'user' },
  })
  let text = ''
  let finish
  let usage
  for await (const chunk of ctx.llm.stream({
    provider: plugin.DUMATE_PROVIDER,
    model,
    messages: [user],
    maxTokens: 64,
  })) {
    if (chunk.type === 'text-delta') text += chunk.text
    if (chunk.type === 'usage') usage = chunk.usage
    if (chunk.type === 'finish') finish = chunk.reason
  }
  console.log('返回文本:', JSON.stringify(text))
  console.log('结束原因:', JSON.stringify(finish))
  console.log('用量:', JSON.stringify(usage ?? null))
  if (finish?.kind !== 'stop') process.exitCode = 1
} finally {
  if (adapterFiber) await adapterFiber.dispose()
  if (llmFiber) await llmFiber.dispose()
  if (storeFiber) await storeFiber.dispose()
  rmSync(tempHome, { recursive: true, force: true })
}
