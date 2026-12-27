import { DumateError } from './errors.js'

export const REQUEST_IMAGE_MAX_BYTES = 1_048_576

export function imageRequestTargetFor(image) {
  return {
    width: Number.isSafeInteger(image?.width) && image.width > 0 ? image.width : 1024,
    height: Number.isSafeInteger(image?.height) && image.height > 0 ? image.height : 1024,
    maxImageBytes: REQUEST_IMAGE_MAX_BYTES,
    imageTargetBytes: REQUEST_IMAGE_MAX_BYTES,
  }
}

export function collectImageRefs(messages) {
  const refs = new Map()
  for (const message of Array.isArray(messages) ? messages : []) {
    for (const block of Array.isArray(message?.content) ? message.content : []) {
      if (block?.type !== 'image' || block.offloaded === true) continue
      const ref = block.attachment
      if (ref && typeof ref.attachmentId === 'string' && ref.attachmentId && !refs.has(ref.attachmentId)) {
        refs.set(ref.attachmentId, ref)
      }
    }
  }
  return [...refs.values()]
}

/**
 * Turn durable image references into request-size base64 image data.
 * Any unreadable image fails the request rather than being silently dropped.
 */
export async function resolveRequestImages(messages, attachments, signal) {
  const refs = collectImageRefs(messages)
  const images = new Map()
  if (refs.length === 0) return images
  if (!attachments || typeof attachments.readImageRequest !== 'function') {
    throw new DumateError('当前 DSH 没有可用的图片附件服务，无法向 DuMate 发送图片。', { unsupported: true })
  }
  for (const ref of refs) {
    if (signal?.aborted) throw signal.reason ?? new Error('aborted')
    let version
    try {
      version = await attachments.readImageRequest(ref, imageRequestTargetFor(ref), signal)
    } catch (error) {
      throw new DumateError(`读取图片附件失败：${error?.message ?? error}`, { unsupported: true })
    }
    if (!version || !version.data || typeof version.mediaType !== 'string') {
      throw new DumateError('图片附件服务返回了无效的数据。', { unsupported: true })
    }
    images.set(ref.attachmentId, {
      mediaType: version.mediaType,
      base64: Buffer.from(version.data).toString('base64'),
    })
  }
  return images
}
