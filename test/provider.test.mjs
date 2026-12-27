import assert from 'node:assert/strict'
import { createCipheriv, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

assert.ok(process.env.DSH_INSTALL_DIR, '需要 DSH Desktop 提供 DSH_INSTALL_DIR')
const require = createRequire(import.meta.url)
const paths = [process.env.DSH_INSTALL_DIR]
const { Context } = require(require.resolve('@deepseek-ai/cordis', { paths }))
const llmId = '@deepseek-ai/dsh-llm'
const llmFile = require.resolve(llmId, { paths })
const schemasteryId = '@deepseek-ai/schemastery'
const schemasteryFile = require.resolve(schemasteryId, { paths })
const { LlmRuntime, BlockAssembler, createUserMessage } = require(llmFile)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === llmId) return nextResolve(pathToFileURL(llmFile).href, context)
    if (specifier === schemasteryId) return nextResolve(pathToFileURL(schemasteryFile).href, context)
    return nextResolve(specifier, context)
  },
})
let plugin
let clientModule
let authModule
let selectionModule
let settingsModule
let routeModule
let catalogModule
let imageModule
let reasoningModule
let openaiModule
try {
  plugin = await import('../index.js')
  clientModule = await import('../lib/client.js')
  authModule = await import('../lib/auth.js')
  selectionModule = await import('../lib/selection.js')
  settingsModule = await import('../lib/settings.js')
  routeModule = await import('../lib/settings-route.js')
  catalogModule = await import('../lib/catalog.js')
  imageModule = await import('../lib/images.js')
  reasoningModule = await import('../lib/reasoning.js')
  openaiModule = await import('../lib/openai.js')
} finally {
  hook.deregister()
}

const encoder = new TextEncoder()
function sseResponse(parts) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part))
      controller.close()
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}
const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { 'content-type': 'application/json' },
})
async function collect(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

function makeLoginFixture({ enterprise = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-dumate-fixture-'))
  const key = randomBytes(32)
  const cookies = [{
    name: enterprise ? 'dumate_enterprise_sessionid' : 'bce-sessionid',
    value: 'fixture-session',
    domain: enterprise ? 'tenant.dumate.cn' : '.baidu.com',
  }]
  const iv = randomBytes(12)
  const encryptor = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([encryptor.update(JSON.stringify(cookies), 'utf8'), encryptor.final()])
  const sealed = Buffer.concat([iv, encryptor.getAuthTag(), ciphertext]).toString('base64')
  writeFileSync(join(dir, '.cookie-key'), key)
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({
    activeProviderType: enterprise ? 'enterprise' : 'personal',
    ...(enterprise ? { enterpriseApiBaseUrl: 'https://tenant.dumate.cn' } : {}),
    activeProfileId: 'profile-1',
    accountProfiles: [{
      profileId: 'profile-1',
      bceAccountId: 'account-1',
      displayName: 'Fixture User',
      ...(enterprise ? { tenantName: 'Fixture Co' } : {}),
    }],
    cookies: sealed,
  }))
  writeFileSync(join(dir, 'app.json'), JSON.stringify({ fileAssociationSyncVersion: '1.0.105' }))
  const catalogDir = join(dir, 'qianfan_desk_xdg', 'account-1', 'config', 'opencode')
  mkdirSync(catalogDir, { recursive: true })
  writeFileSync(join(catalogDir, 'opencode.json'), JSON.stringify({
    provider: {
      QianfanPersonalQuota: {
        models: {
          'deepseek-v41-flash': { id: 'deepseek-v41-flash', limit: { input: 128000, output: 8192 } },
          'qwen3.8-max': { id: 'qwen3.8-max', limit: { input: 963000, output: 128000 } },
          'model-routing': { id: 'model-routing', limit: { input: 200000, output: 32000 } },
        },
      },
    },
  }))
  return dir
}

test('enterprise desktop seat exchanges token, lists models and streams text', async () => {
  const dir = makeLoginFixture()
  const requests = []
  let chatCount = 0
  const fetchImpl = async (input, init = {}) => {
    const url = String(input)
    const headers = new Headers(init.headers)
    requests.push({ url, headers, body: init.body ? JSON.parse(init.body) : undefined })
    if (url === 'https://tenant.dumate.cn/api/dumate-enterprise/app/v1/user_token') {
      assert.equal(headers.get('cookie'), 'dumate_enterprise_sessionid=fixture-session')
      return jsonResponse({ token: 'fixture-token', expiresAt: new Date(Date.now() + 3600_000).toISOString() })
    }
    if (url === 'https://dumate-svc.baidu.com/gateway/apis/v1/models') {
      assert.equal(headers.get('authorization'), 'Bearer fixture-token')
      assert.equal(headers.get('x-dumate-prd-source'), 'enterprise')
      assert.equal(headers.get('x-dumate-client-type'), 'desktop')
      assert.equal(headers.get('dumate-version'), '1.0.105')
      return jsonResponse({
        data: [
          { id: 'deepseek-v41-flash', limit: { input: 1000000, output: 384000 } },
          { id: 'qwen3.8-max', limit: { input: 983000, output: 128000 } },
          { id: 'model-routing' },
          { id: 'qwen3-embedding-4b' },
        ],
      })
    }
    if (url === 'https://dumate-svc.baidu.com/gateway/apis/v1/chat/completions') {
      chatCount += 1
      const body = JSON.parse(init.body)
      assert.equal(body.model, 'deepseek-v41-flash')
      assert.equal(body.stream, true)
      assert.equal(body.messages.at(-1).content, '你好')
      assert.equal(headers.get('x-dumate-prd-source'), 'enterprise')
      return sseResponse([
        'data: {"choices":[{"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        'data: {"choices":[{"delta":{"content":"你好"},"finish_reason":null}]}\n\n',
        'data: {"choices":[{"delta":{"content":"，世界"},"finish_reason":null}]}\n\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":3,"total_tokens":15}}\n\n',
        'data: [DONE]\n\n',
      ])
    }
    throw new Error(`unexpected fetch: ${url}`)
  }

  const client = new clientModule.DumateClient({ fetchImpl, userDataDir: dir, env: {} })
  const adapter = new plugin.DumateProviderAdapter({ client })
  const ctx = new Context()
  const llmFiber = ctx.plugin(LlmRuntime)
  try {
    await llmFiber
    const fiber = ctx.plugin({
      inject: ['llm'],
      apply(scope) {
        scope.effect(() => {
          const registration = scope.llm.registerAdapter([plugin.DUMATE_PROVIDER], adapter)
          return () => registration()
        })
      },
    })
    await fiber
    try {
      const models = await ctx.llm.listModels(plugin.DUMATE_PROVIDER)
      assert.deepEqual(models.map((model) => model.id), ['deepseek-v41-flash', 'qwen3.8-max'])
      assert.equal(models[0].name, 'DeepSeek V4.1 Flash')

      const user = createUserMessage({ content: [{ type: 'text', text: '你好' }], source: { kind: 'user' } })
      const chunks = await collect(ctx.llm.stream({
        provider: plugin.DUMATE_PROVIDER,
        model: 'deepseek-v41-flash',
        messages: [user],
      }))
      const text = chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => chunk.text).join('')
      assert.equal(text, '你好，世界')
      assert.equal(chunks.at(-2).type, 'usage')
      assert.deepEqual(chunks.at(-2).usage, { inputTokens: 12, outputTokens: 3, totalTokens: 15 })
      assert.equal(chunks.at(-1).reason.kind, 'stop')

      const tokenRequests = requests.filter((request) => request.url.endsWith('/user_token'))
      assert.equal(tokenRequests.length, 1)
    } finally {
      await fiber.dispose()
    }
  } finally {
    await llmFiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tool calls, tools payload and token refresh on 401 are bridged correctly', async () => {
  const dir = makeLoginFixture()
  let tokenCalls = 0
  let chatCalls = 0
  const fetchImpl = async (input, init = {}) => {
    const url = String(input)
    const headers = new Headers(init.headers)
    if (url.endsWith('/user_token')) {
      tokenCalls += 1
      return jsonResponse({ token: `fixture-token-${tokenCalls}`, expiresAt: new Date(Date.now() + 3600_000).toISOString() })
    }
    if (url.endsWith('/models')) {
      return jsonResponse({ data: [{ id: 'deepseek-v41-flash', limit: { input: 1000000, output: 384000 } }] })
    }
    if (url.endsWith('/chat/completions')) {
      chatCalls += 1
      if (chatCalls === 1) return jsonResponse({ error: { message: 'expired token' } }, 401)
      assert.equal(headers.get('authorization'), 'Bearer fixture-token-2')
      const body = JSON.parse(init.body)
      assert.equal(body.tools[0].type, 'function')
      assert.equal(body.tools[0].function.name, 'echo')
      return sseResponse([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"echo","arguments":"{\\"text\\":"}}]},"finish_reason":null}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"hi\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":4,"total_tokens":24}}\n\n',
        'data: [DONE]\n\n',
      ])
    }
    throw new Error(`unexpected fetch: ${url}`)
  }
  const client = new clientModule.DumateClient({ fetchImpl, userDataDir: dir, env: {} })
  const adapter = new plugin.DumateProviderAdapter({ client })
  const ctx = new Context()
  const llmFiber = ctx.plugin(LlmRuntime)
  try {
    await llmFiber
    const fiber = ctx.plugin({
      inject: ['llm'],
      apply(scope) {
        scope.effect(() => {
          const registration = scope.llm.registerAdapter([plugin.DUMATE_PROVIDER], adapter)
          return () => registration()
        })
      },
    })
    await fiber
    try {
      const user = createUserMessage({ content: [{ type: 'text', text: '请调用 echo' }], source: { kind: 'user' } })
      const chunks = await collect(ctx.llm.stream({
        provider: plugin.DUMATE_PROVIDER,
        model: 'deepseek-v41-flash',
        messages: [user],
        tools: [{ name: 'echo', description: 'Echo text', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }],
      }))
      assert.equal(tokenCalls, 2)
      assert.equal(chatCalls, 2)
      const tool = chunks.find((chunk) => chunk.type === 'block-end' && chunk.block.type === 'tool-call')
      assert.ok(tool)
      assert.equal(tool.block.id, 'call_1')
      assert.equal(tool.block.name, 'echo')
      assert.equal(tool.block.arguments, '{"text":"hi"}')
      assert.ok(chunks.some((chunk) => chunk.type === 'tool-call-delta' && chunk.name === 'echo'))
      assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
      const assembler = new BlockAssembler()
      for (const chunk of chunks) assembler.push(chunk)
      assert.deepEqual(assembler.blocks(), [{ type: 'tool-call', id: 'call_1', name: 'echo', arguments: '{"text":"hi"}' }])
      assert.equal(assembler.usage?.totalTokens, 24)
    } finally {
      await fiber.dispose()
    }
  } finally {
    await llmFiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enterprise base validation rejects non-DuMate hosts', () => {
  assert.equal(authModule.validateEnterpriseBase('https://tenant.dumate.cn'), 'https://tenant.dumate.cn')
  assert.equal(authModule.validateEnterpriseBase('http://tenant.dumate.cn'), '')
  assert.equal(authModule.validateEnterpriseBase('https://example.com'), '')
  assert.equal(authModule.validateEnterpriseBase('https://user@tenant.dumate.cn'), '')
})

test('personal desktop seat uses the personal token endpoint and product header', async () => {
  const dir = makeLoginFixture({ enterprise: false })
  const fetchImpl = async (input, init = {}) => {
    const url = String(input)
    const headers = new Headers(init.headers)
    if (url === 'https://console.bce.baidu.com/api/dumate/app/token/get') {
      assert.equal(headers.get('cookie'), 'bce-sessionid=fixture-session')
      assert.equal(headers.get('x-dumate-client-type'), 'desktop')
      return jsonResponse({ code: 0, result: { token: 'personal-token', expired_at: new Date(Date.now() + 3600_000).toISOString() } })
    }
    if (url === 'https://dumate-svc.baidu.com/gateway/apis/v1/models') {
      assert.equal(headers.get('authorization'), 'Bearer personal-token')
      assert.equal(headers.get('x-dumate-prd-source'), 'personal')
      return jsonResponse({ data: [{ id: 'deepseek-v41-flash' }] })
    }
    throw new Error(`unexpected fetch: ${url}`)
  }
  const client = new clientModule.DumateClient({ fetchImpl, userDataDir: dir, env: {} })
  try {
    const models = await client.getModels({ force: true })
    assert.deepEqual(models.map((model) => model.id), ['deepseek-v41-flash'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('gateway capability metadata is normalized for display', () => {
  const models = catalogModule.mergeLiveModels([
    {
      id: 'deepseek-v41-flash',
      limit: { input: 1_000_000, output: 384_000 },
      modalities: { input: ['text', 'image'] },
      thinking: { mode: 'switchable', levels: ['low', 'high'], default_effort: 'high' },
    },
    {
      id: 'model-text',
      limit: { input: 1_000_000, output: 384_000 },
      modalities: { input: ['text'] },
      thinking: { mode: 'never' },
    },
    { id: 'model-routing', modalities: { input: ['text'] } },
  ], [])
  assert.equal(models.length, 2)
  const first = models.find((model) => model.id === 'deepseek-v41-flash')
  assert.equal(first.capabilities.image, true)
  assert.equal(first.capabilities.video, false)
  assert.deepEqual(first.capabilities.thinking, {
    mode: 'switchable',
    levels: ['low', 'high'],
    defaultEffort: 'high',
  })
  assert.equal(first.capabilities.webSearch, null)
  const second = models.find((model) => model.id === 'model-text')
  assert.equal(second.capabilities.image, false)
  assert.deepEqual(second.capabilities.thinking, { mode: 'never', levels: [] })
})

test('manual selection filters listModels but hidden models still resolve in an existing session', async () => {
  const records = [
    { id: 'deepseek-v41-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 1_000_000 },
    { id: 'qwen3.8-max', name: 'Qwen3.8 Max' },
  ]
  let selection = { enabled: true, visibleModelIds: ['deepseek-v41-flash'] }
  const adapter = new plugin.DumateProviderAdapter({
    client: { getModels: async () => records },
    getSelection: () => selection,
  })
  assert.deepEqual((await adapter.listModels('dumate')).map((model) => model.id), ['deepseek-v41-flash'])
  assert.equal((await adapter.resolveModel('dumate', 'qwen3.8-max')).id, 'qwen3.8-max')
  selection = { enabled: false, visibleModelIds: [] }
  assert.equal((await adapter.listModels('dumate')).length, 2)
  assert.deepEqual(
    selectionModule.readSelection({
      modelSelectionEnabled: { get: () => true },
      visibleModelIds: { get: () => ['a', 'a', 'b'] },
    }),
    { enabled: true, visibleModelIds: ['a', 'b'] },
  )
})

test('settings controller exposes capability states, saves selection and refreshes the list', async () => {
  const models = [
    {
      id: 'deepseek-v41-flash',
      name: 'DeepSeek V4.1 Flash',
      contextWindow: 1_000_000,
      capabilities: {
        image: true,
        thinking: { mode: 'switchable', levels: ['low', 'high'] },
        webSearch: null,
      },
    },
    { id: 'qwen3.8-max', name: 'Qwen3.8 Max' },
  ]
  let selection = { enabled: false, visibleModelIds: [] }
  let saved
  let announces = 0
  const getModelsCalls = []
  const client = {
    cache: { at: 1234 },
    lastLoad: { ok: true, source: 'gateway', at: 1234 },
    async getModels(options = {}) {
      getModelsCalls.push(options)
      return models
    },
  }
  const controller = settingsModule.createSettingsController({
    client,
    getSelection: () => selection,
    saveSelection: async (next) => {
      saved = next
      selection = next
    },
    announce: () => {
      announces += 1
    },
  })
  const initial = await controller.snapshot()
  assert.equal(initial.total, 2)
  assert.equal(initial.visibleCount, 2)
  assert.equal(initial.models[0].capabilities.image, true)
  assert.equal(initial.models[0].capabilities.thinking.mode, 'switchable')
  assert.equal(initial.models[0].capabilities.webSearch, null)

  const afterSave = await controller.handlePost({
    action: 'save',
    selectionEnabled: true,
    visibleModelIds: ['deepseek-v41-flash', 'deepseek-v41-flash'],
  })
  assert.deepEqual(saved, { enabled: true, visibleModelIds: ['deepseek-v41-flash'] })
  assert.equal(afterSave.selection.enabled, true)
  assert.equal(afterSave.visibleCount, 1)
  assert.equal(afterSave.models.find((model) => model.id === 'qwen3.8-max').visible, false)
  assert.equal(announces, 1)

  await controller.handlePost({ action: 'refresh' })
  assert.equal(getModelsCalls.some((call) => call.force === true), true)
  assert.equal(announces, 2)

  await assert.rejects(
    () => controller.handlePost({ action: 'save', selectionEnabled: 'yes', visibleModelIds: [] }),
    /selectionEnabled/,
  )
})

test('settings route serves JSON and rejects cross-site writes', async () => {
  let route
  const fakeCtx = {
    get(name) {
      if (name !== 'webServer') return undefined
      return {
        register(next) {
          route = next
          return () => {}
        },
      }
    },
  }
  const controller = {
    snapshot: async () => ({ ok: true, models: [] }),
    handlePost: async (body) => ({ ok: true, echoed: body.action }),
  }
  const dispose = routeModule.registerSettingsRoute(fakeCtx, controller)
  assert.equal(route.path, routeModule.SETTINGS_ROUTE)
  assert.equal(route.kind, 'exact')
  assert.equal(typeof dispose, 'function')

  function makeResponse() {
    return {
      status: 0,
      headers: {},
      body: '',
      headersSent: false,
      writeHead(status, headers) {
        this.status = status
        this.headers = headers
      },
      setHeader(name, value) {
        this.headers[name] = value
      },
      end(body) {
        this.headersSent = true
        this.body = body
      },
    }
  }
  function makeReq(method, body, headers = {}) {
    return {
      method,
      headers,
      async *[Symbol.asyncIterator]() {
        if (body !== undefined) yield Buffer.from(JSON.stringify(body))
      },
    }
  }

  const getResponse = makeResponse()
  await route.handler(makeReq('GET', undefined), getResponse)
  assert.equal(getResponse.status, 200)
  assert.equal(JSON.parse(getResponse.body).ok, true)

  const postResponse = makeResponse()
  await route.handler(makeReq('POST', { action: 'refresh' }), postResponse)
  assert.equal(postResponse.status, 200)
  assert.equal(JSON.parse(postResponse.body).echoed, 'refresh')

  const blockedResponse = makeResponse()
  await route.handler(makeReq('POST', { action: 'refresh' }, { 'sec-fetch-site': 'cross-site' }), blockedResponse)
  assert.equal(blockedResponse.status, 403)
})

test('image attachments become OpenAI image_url content and invalid images fail closed', async () => {
  const ref = { attachmentId: 'attachment-1', mediaType: 'image/png', bytes: 2, width: 320, height: 200 }
  const messages = [{
    role: 'user',
    content: [
      { type: 'text', text: '看图' },
      { type: 'image', attachment: ref },
    ],
  }]
  let requestedTarget
  const images = await imageModule.resolveRequestImages(messages, {
    async readImageRequest(inputRef, target) {
      assert.equal(inputRef.attachmentId, 'attachment-1')
      requestedTarget = target
      return { data: Uint8Array.from([0x89, 0x50]), mediaType: 'image/png' }
    },
  })
  assert.equal(requestedTarget.width, 320)
  assert.equal(requestedTarget.maxImageBytes, 1_048_576)
  const projected = openaiModule.toOpenAIMessages({ messages }, images)
  assert.deepEqual(projected[0].content, [
    { type: 'text', text: '看图' },
    {
      type: 'image_url',
      image_url: { url: `data:image/png;base64,${Buffer.from([0x89, 0x50]).toString('base64')}` },
    },
  ])
  await assert.rejects(
    () => imageModule.resolveRequestImages(messages, undefined),
    /图片附件服务/,
  )
})

test('gateway thinking metadata produces DSH reasoning levels and request controls', () => {
  const always = reasoningModule.reasoningPlanFor({
    id: 'glm-53-flash',
    capabilities: { thinking: { mode: 'always', levels: ['low', 'medium', 'high'], defaultEffort: 'medium' } },
  })
  assert.deepEqual(always.efforts.map((entry) => entry.id), ['low', 'medium', 'high'])
  assert.equal(always.defaultEffort, 'medium')
  const highBody = reasoningModule.applyReasoning({}, 'high', always)
  assert.deepEqual(highBody, {
    reasoning_effort: 'high',
    thinking: { type: 'enabled' },
    enable_thinking: true,
  })
  const unsupportedOff = reasoningModule.applyReasoning({}, 'off', always)
  assert.equal('reasoning_effort' in unsupportedOff, false)

  const switchable = reasoningModule.reasoningPlanFor({
    id: 'kimi-k31',
    capabilities: { thinking: { mode: 'switchable', levels: ['low', 'medium', 'high'], defaultEffort: 'low' } },
  })
  assert.deepEqual(switchable.efforts.map((entry) => entry.id), ['off', 'low', 'medium', 'high'])
  assert.equal(switchable.defaultEffort, 'low')
  assert.deepEqual(reasoningModule.applyReasoning({}, 'off', switchable), {
    reasoning_effort: 'none',
    thinking: { type: 'disabled' },
    enable_thinking: false,
  })

  const v41 = reasoningModule.reasoningPlanFor({
    id: 'deepseek-v41-flash',
    capabilities: { thinking: { mode: 'switchable', levels: [] } },
  })
  assert.deepEqual(v41.efforts.map((entry) => entry.id), ['off', 'high', 'max'])
  assert.equal(reasoningModule.applyReasoning({}, 'max', v41).reasoning_effort, 'max')
  assert.equal(reasoningModule.applyReasoning({}, 'high', v41).reasoning_effort, 'high')
  assert.equal(reasoningModule.reasoningPlanFor({ id: 'no-thinking', capabilities: { thinking: { mode: 'never' } } }), undefined)
})

test('adapter advertises image input and reasoning only for capable models', async () => {
  const model = {
    id: 'deepseek-v41-flash',
    name: 'DeepSeek V4.1 Flash',
    contextWindow: 1_000_000,
    capabilities: { image: true, thinking: { mode: 'switchable', levels: [] } },
  }
  const adapter = new plugin.DumateProviderAdapter({
    client: { getModels: async () => [model] },
  })
  const listed = await adapter.listModels('dumate')
  assert.deepEqual(listed[0].inputModalities, ['text', 'image'])
  const resolved = await adapter.resolveModel('dumate', 'deepseek-v41-flash')
  assert.deepEqual(resolved.inputModalities, ['text', 'image'])
  assert.deepEqual(resolved.reasoning.efforts.map((entry) => entry.id), ['off', 'high', 'max'])
  assert.deepEqual(adapter.imageRequestTarget('dumate', 'deepseek-v41-flash', { width: 320, height: 200 }), {
    width: 320,
    height: 200,
    maxImageBytes: 1_048_576,
    imageTargetBytes: 1_048_576,
  })
})

test('client chat sends resolved images and reasoning controls to the gateway', async () => {
  const dir = makeLoginFixture()
  let captured
  const fetchImpl = async (input, init = {}) => {
    const url = String(input)
    if (url.endsWith('/user_token')) {
      return jsonResponse({ token: 'fixture-token', expiresAt: new Date(Date.now() + 3600_000).toISOString() })
    }
    if (url.endsWith('/models')) {
      return jsonResponse({
        data: [{
          id: 'glm-53-flash',
          limit: { input: 1_000_000, output: 128_000 },
          modalities: { input: ['text', 'image'] },
          thinking: { mode: 'always', levels: ['low', 'medium', 'high'], default_effort: 'medium' },
        }],
      })
    }
    if (url.endsWith('/chat/completions')) {
      captured = JSON.parse(init.body)
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"红色"},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n',
      ])
    }
    throw new Error(`unexpected fetch: ${url}`)
  }
  const client = new clientModule.DumateClient({ fetchImpl, userDataDir: dir, env: {} })
  try {
    const messages = [{
      role: 'user',
      content: [
        { type: 'text', text: '图片是什么颜色？' },
        { type: 'image', attachment: { attachmentId: 'a1', mediaType: 'image/png', bytes: 2, width: 320, height: 200 } },
      ],
    }]
    const attachments = {
      async readImageRequest() {
        return { data: Uint8Array.from([0x89, 0x50]), mediaType: 'image/png' }
      },
    }
    const chunks = await collect(client.chat({
      model: 'glm-53-flash',
      messages,
      reasoningEffort: 'high',
    }, { attachments }))
    assert.equal(captured.reasoning_effort, 'high')
    assert.deepEqual(captured.thinking, { type: 'enabled' })
    assert.equal(captured.enable_thinking, true)
    assert.deepEqual(captured.messages[0].content[1], {
      type: 'image_url',
      image_url: { url: `data:image/png;base64,${Buffer.from([0x89, 0x50]).toString('base64')}` },
    })
    assert.equal(chunks.at(-1).reason.kind, 'stop')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('DSH runtime accepts the advertised image and reasoning capabilities', async () => {
  const ctx = new Context()
  const llmFiber = ctx.plugin(LlmRuntime)
  try {
    await llmFiber
    const adapter = new plugin.DumateProviderAdapter({
      client: {
        getModels: async () => [{
          id: 'glm-53-flash',
          name: 'GLM-5.3 Flash',
          contextWindow: 1_000_000,
          capabilities: {
            image: true,
            thinking: { mode: 'always', levels: ['low', 'medium', 'high'], defaultEffort: 'medium' },
          },
        }],
      },
    })
    const release = ctx.llm.registerAdapter([plugin.DUMATE_PROVIDER], adapter)
    try {
      const info = await ctx.llm.resolveModelInfo(plugin.DUMATE_PROVIDER, 'glm-53-flash')
      assert.deepEqual(info.inputModalities, ['text', 'image'])
      assert.deepEqual(info.reasoning.efforts.map((entry) => entry.id), ['low', 'medium', 'high'])
      assert.equal(info.reasoning.defaultEffort, 'medium')
      const prepared = await ctx.llm.resolveCallConfig({
        provider: plugin.DUMATE_PROVIDER,
        model: 'glm-53-flash',
        reasoningEffort: 'high',
      })
      assert.equal(prepared.reasoningEffort, 'high')
    } finally {
      release()
    }
  } finally {
    await llmFiber.dispose()
  }
})
