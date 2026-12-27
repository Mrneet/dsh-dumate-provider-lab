import { DumateError } from './errors.js'
import { applyReasoning } from './reasoning.js'

export function blocksToText(content) {
  if (typeof content === 'string') return content
  return (Array.isArray(content) ? content : [])
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
}

function imageUrlPart(block, images) {
  const attachment = block?.attachment
  const image = attachment ? images?.get(attachment.attachmentId) : undefined
  if (!image) {
    throw new DumateError('请求包含一张无法读取的图片附件，请重新附加图片。', { unsupported: true })
  }
  return {
    type: 'image_url',
    image_url: { url: `data:${image.mediaType};base64,${image.base64}` },
  }
}

function projectContent(content, images) {
  const parts = []
  let hasImage = false
  for (const block of Array.isArray(content) ? content : []) {
    if (block?.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
      parts.push({ type: 'text', text: block.text })
    } else if (block?.type === 'image' && block.offloaded !== true) {
      parts.push(imageUrlPart(block, images))
      hasImage = true
    }
  }
  return { parts, hasImage }
}

export function toOpenAIMessages(options, images) {
  const out = []
  if (typeof options.system === 'string' && options.system.length > 0) {
    out.push({ role: 'system', content: options.system })
  }
  for (const message of Array.isArray(options.messages) ? options.messages : []) {
    if (!message || typeof message !== 'object') continue
    const content = Array.isArray(message.content) ? message.content : []
    if (message.role === 'user') {
      const projected = projectContent(content, images)
      out.push({ role: 'user', content: projected.hasImage ? projected.parts : blocksToText(content) })
    } else if (message.role === 'system' || message.role === 'developer') {
      const text = blocksToText(content)
      if (text) out.push({ role: 'system', content: text })
    } else if (message.role === 'assistant') {
      const text = blocksToText(content)
      const toolCalls = content
        .filter((block) => block?.type === 'tool-call')
        .map((block) => ({
          id: String(block.id ?? ''),
          type: 'function',
          function: {
            name: String(block.name ?? ''),
            arguments: typeof block.arguments === 'string' ? block.arguments : JSON.stringify(block.arguments ?? {}),
          },
      }))
      const projected = projectContent(content, images)
      const projectedMessage = {
        role: 'assistant',
        content: projected.hasImage
          ? projected.parts
          : toolCalls.length > 0 ? (text || null) : text,
      }
      if (toolCalls.length > 0) projectedMessage.tool_calls = toolCalls
      out.push(projectedMessage)
    } else if (message.role === 'tool') {
      const projected = projectContent(content, images)
      out.push({
        role: 'tool',
        tool_call_id: String(message.toolCallId ?? ''),
        content: projected.hasImage ? projected.parts : blocksToText(content),
      })
    }
  }
  return out
}

export function toOpenAITools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return undefined
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }))
}

export function toOpenAIRequest(options, { images, reasoningPlan } = {}) {
  const body = {
    model: options.model,
    messages: toOpenAIMessages(options, images),
    stream: true,
    stream_options: { include_usage: true },
  }
  const tools = toOpenAITools(options.tools)
  if (tools) body.tools = tools
  if (Number.isFinite(options.temperature)) body.temperature = options.temperature
  if (Number.isFinite(options.maxTokens)) body.max_tokens = options.maxTokens
  if (Array.isArray(options.stop) && options.stop.length > 0) body.stop = options.stop
  applyReasoning(body, options.reasoningEffort, reasoningPlan)
  return body
}

export function usageFrom(usage) {
  if (!usage || typeof usage !== 'object') return undefined
  const input = usage.prompt_tokens
  const output = usage.completion_tokens
  if (!Number.isFinite(input) || !Number.isFinite(output)) return undefined
  const result = { inputTokens: input, outputTokens: output }
  if (Number.isFinite(usage.total_tokens)) result.totalTokens = usage.total_tokens
  const cached = usage.prompt_tokens_details?.cached_tokens
  if (Number.isFinite(cached)) result.cacheReadTokens = cached
  const reasoning = usage.completion_tokens_details?.reasoning_tokens
  if (Number.isFinite(reasoning)) result.reasoningTokens = reasoning
  return result
}

export async function* parseSSE(body) {
  const decoder = new TextDecoder()
  let buffer = ''
  let data = []
  function* flushData() {
    if (data.length === 0) return
    const payload = data.join('\n').trim()
    data = []
    if (!payload) return
    if (payload === '[DONE]') {
      yield { __done: true }
      return
    }
    let parsed
    try {
      parsed = JSON.parse(payload)
    } catch {
      throw new DumateError('DuMate 流式响应包含无法解析的数据。', { transport: true })
    }
    yield parsed
  }
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true })
    let newline
    while ((newline = buffer.indexOf('\n')) >= 0) {
      let line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      if (line === '') {
        yield* flushData()
      } else if (line.startsWith('data:')) {
        let value = line.slice(5)
        if (value.startsWith(' ')) value = value.slice(1)
        data.push(value)
      }
    }
  }
  buffer += decoder.decode()
  const last = buffer.replace(/\r$/, '')
  if (last.startsWith('data:')) {
    let value = last.slice(5)
    if (value.startsWith(' ')) value = value.slice(1)
    data.push(value)
  }
  yield* flushData()
}

function finishChunk(reason) {
  if (reason === 'tool_calls' || reason === 'function_call') return { kind: 'tool-calls' }
  if (reason === 'length') return { kind: 'max-tokens' }
  if (reason === 'content_filter') {
    return {
      kind: 'error',
      failure: { message: 'DuMate 上游因内容策略结束了响应。', code: 'CONTENT_REFUSED' },
    }
  }
  return { kind: 'stop' }
}

function contentText(value) {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  return value.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('')
}

/**
 * Convert OpenAI chat-completions SSE events into DSH stream chunks.
 * The converter keeps text, reasoning and parallel tool-call blocks separate
 * and closes every block before yielding the terminal finish chunk.
 */
export async function* convertOpenAIStream(events, { signal } = {}) {
  let nextIndex = 0
  const textBlock = { index: undefined, text: '' }
  const reasoningBlock = { index: undefined, text: '' }
  const toolBlocks = new Map()
  let sawDone = false
  let finishReason = null
  let hadTools = false
  let usageChunk

  for await (const event of events) {
    if (signal?.aborted) throw signal.reason ?? new Error('aborted')
    if (event.__done) {
      sawDone = true
      continue
    }
    if (event?.error) {
      const message = typeof event.error === 'string'
        ? event.error
        : event.error.message || event.error.error_message || 'DuMate 上游返回了错误'
      throw new DumateError(String(message), { transport: true })
    }
    if (event?.usage) {
      const usage = usageFrom(event.usage)
      if (usage) usageChunk = { type: 'usage', usage }
    }
    const choice = Array.isArray(event?.choices) ? event.choices[0] : undefined
    if (!choice) continue
    const delta = choice.delta ?? choice.message ?? {}

    const reasoning = typeof delta.reasoning_content === 'string' && delta.reasoning_content
      ? delta.reasoning_content
      : typeof delta.reasoning === 'string' ? delta.reasoning : ''
    if (reasoning) {
      if (reasoningBlock.index === undefined) {
        reasoningBlock.index = nextIndex++
        yield { type: 'block-start', index: reasoningBlock.index, blockType: 'reasoning' }
      }
      reasoningBlock.text += reasoning
      yield { type: 'reasoning-delta', index: reasoningBlock.index, text: reasoning }
    }

    const text = contentText(delta.content)
    if (text) {
      if (textBlock.index === undefined) {
        textBlock.index = nextIndex++
        yield { type: 'block-start', index: textBlock.index, blockType: 'text' }
      }
      textBlock.text += text
      yield { type: 'text-delta', index: textBlock.index, text }
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const [position, toolCall] of delta.tool_calls.entries()) {
        const key = Number.isInteger(toolCall?.index) ? toolCall.index : position
        let state = toolBlocks.get(key)
        if (!state) {
          state = {
            index: nextIndex++,
            id: typeof toolCall?.id === 'string' && toolCall.id ? toolCall.id : `call-${key}-${Date.now().toString(36)}`,
            name: '',
            arguments: '',
          }
          toolBlocks.set(key, state)
          hadTools = true
          yield { type: 'block-start', index: state.index, blockType: 'tool-call' }
        }
        if (typeof toolCall?.id === 'string' && toolCall.id) state.id = toolCall.id
        const name = typeof toolCall?.function?.name === 'string' ? toolCall.function.name : ''
        if (name && !state.name) state.name = name
        const args = typeof toolCall?.function?.arguments === 'string' ? toolCall.function.arguments : ''
        state.arguments += args
        yield {
          type: 'tool-call-delta',
          index: state.index,
          id: state.id,
          ...(name ? { name: state.name } : {}),
          argumentsDelta: args,
        }
      }
    }
    if (choice.finish_reason) finishReason = choice.finish_reason
  }

  if (reasoningBlock.index !== undefined) {
    yield { type: 'block-end', index: reasoningBlock.index, block: { type: 'reasoning', text: reasoningBlock.text } }
  }
  if (textBlock.index !== undefined) {
    yield { type: 'block-end', index: textBlock.index, block: { type: 'text', text: textBlock.text } }
  }
  for (const state of [...toolBlocks.values()].sort((a, b) => a.index - b.index)) {
    yield {
      type: 'block-end',
      index: state.index,
      block: { type: 'tool-call', id: state.id, name: state.name, arguments: state.arguments },
    }
  }
  if (usageChunk) yield usageChunk
  if (!finishReason && !sawDone) {
    throw new DumateError('DuMate 流式响应在正常结束前中断。', { transport: true })
  }
  let reason = finishReason ? finishChunk(finishReason) : { kind: hadTools ? 'tool-calls' : 'stop' }
  if (hadTools && reason.kind === 'stop') reason = { kind: 'tool-calls' }
  yield { type: 'finish', reason }
}

export function eventFromJson(payload) {
  const choice = Array.isArray(payload?.choices) ? payload.choices[0] : undefined
  if (!choice) return []
  const message = choice.message ?? choice.delta ?? {}
  const toolCalls = Array.isArray(message.tool_calls)
    ? message.tool_calls.map((toolCall, position) => ({
        ...toolCall,
        index: Number.isInteger(toolCall?.index) ? toolCall.index : position,
      }))
    : undefined
  return [{
    choices: [{
      delta: {
        content: message.content,
        reasoning_content: message.reasoning_content ?? message.reasoning,
        ...(toolCalls ? { tool_calls: toolCalls } : {}),
      },
      finish_reason: choice.finish_reason ?? 'stop',
    }],
    ...(payload.usage ? { usage: payload.usage } : {}),
  }]
}

export function errorFromResponse(status, text) {
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    // Non-JSON upstream errors still get a useful status and short message.
  }
  const error = payload?.error
  const message = typeof error === 'string'
    ? error
    : error?.message || payload?.error_message || payload?.message || (text || '').slice(0, 300)
  const code = typeof error === 'object' ? error?.code : payload?.error_code
  const raw = String(message ?? '')
  return new DumateError(`DuMate 上游 HTTP ${status}${raw ? `：${raw}` : ''}`, {
    status,
    auth: status === 401 || (status === 403 && /api key|auth|登录|凭证|token/i.test(raw)),
    upstreamCode: code,
  })
}
