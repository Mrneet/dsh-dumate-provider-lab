window.__ModuleLoader__.load({
  id: 'dsh-dumate-provider-lab',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useState } = React

    const NAMESPACE = 'dsh-dumate-provider-lab-settings'
    const SETTINGS_PATH = '/plugins/dsh-dumate-provider-lab/settings'

    const zh = {
      nav: 'DuMate 模型',
      title: 'DuMate 模型显示',
      intro: '选择要在 DSH 模型选择器里显示的 DuMate 模型。列表和能力状态来自当前席位的网关声明。',
      refresh: '刷新可用模型',
      refreshing: '正在刷新…',
      refreshHint: '会重新读取网关列表；未保存的勾选会被重置。',
      save: '保存显示设置',
      saving: '正在保存…',
      showAll: '显示全部模型',
      selectAll: '全选',
      clearAll: '清空',
      retry: '重试',
      loading: '正在读取模型列表…',
      loadError: '读取模型设置失败：',
      saveError: '保存失败：',
      saveSuccess: '显示设置已保存。',
      saveAllSuccess: '已恢复为显示全部模型。',
      refreshSuccess: '已刷新模型列表。',
      refreshError: '刷新失败：',
      noModels: '当前没有可显示的模型。',
      emptyHint: '未勾选任何模型。保存后，DSH 模型选择器里不会出现 DuMate 模型。',
      allMode: '当前：显示全部可用模型',
      manualMode: '当前：按勾选显示',
      dirty: '有未保存的更改',
      summaryPrefix: '共 ',
      summaryMid: ' 个可用模型，当前显示 ',
      summarySuffix: ' 个',
      lastFetched: '列表时间：',
      sourceGateway: '网关',
      sourceLocal: '本地回退',
      sourceStatic: '内置回退',
      fallbackWarning: '这不是网关实时结果，模型权限尚未验证。',
      capabilityNote: '能力状态来自网关 /models 的声明，并非逐一实测。声明支持图片的模型可接收附加图片；声明了思考档位的模型可在模型选择器中调整深度（部分模型只提供开/关）。网关没有声明联网能力，所以显示“未声明”。',
      image: '图片',
      thinking: '思考',
      web: '联网',
      unknown: '未知',
      no: '不支持',
      imageUpstream: '支持',
      thinkNever: '不思考',
      thinkSwitchable: '可切换',
      thinkAlways: '始终思考',
      defaultEffort: '默认档位',
      webUnknown: '未声明',
      context: '上下文',
      output: '输出',
      modelId: '模型 ID',
      expandDetails: '查看详情',
      collapseDetails: '收起详情',
      yes: '是',
      noValue: '否',
    }

    const en = {
      nav: 'DuMate models',
      title: 'DuMate model visibility',
      intro: 'Choose which DuMate models appear in the DSH model picker. The list and capability states come from your current seat’s gateway declarations.',
      refresh: 'Refresh available models',
      refreshing: 'Refreshing…',
      refreshHint: 'Reloads the gateway list; unsaved checkmarks will be reset.',
      save: 'Save visibility settings',
      saving: 'Saving…',
      showAll: 'Show all models',
      selectAll: 'Select all',
      clearAll: 'Clear',
      retry: 'Retry',
      loading: 'Loading models…',
      loadError: 'Could not load model settings: ',
      saveError: 'Save failed: ',
      saveSuccess: 'Visibility settings saved.',
      saveAllSuccess: 'Restored showing all models.',
      refreshSuccess: 'Model list refreshed.',
      refreshError: 'Refresh failed: ',
      noModels: 'No models are available to display.',
      emptyHint: 'No models are selected. After saving, the DSH model picker will show no DuMate models.',
      allMode: 'Current: showing all available models',
      manualMode: 'Current: showing only checked models',
      dirty: 'Unsaved changes',
      summaryPrefix: 'Available: ',
      summaryMid: ' · shown in DSH: ',
      summarySuffix: '',
      lastFetched: 'List time: ',
      sourceGateway: 'gateway',
      sourceLocal: 'local fallback',
      sourceStatic: 'built-in fallback',
      fallbackWarning: 'This is not a live gateway result; model permissions have not been verified.',
      capabilityNote: 'Capability states come from the gateway’s /models declarations and have not all been individually verified live. Models that declare image input can receive attached images. Models with declared thinking levels expose a depth control in the model picker (some only offer on/off). The gateway declares no web-search capability, so it is shown as undeclared.',
      image: 'Image',
      thinking: 'Thinking',
      web: 'Web search',
      unknown: 'unknown',
      no: 'not supported',
      imageUpstream: 'supported',
      thinkNever: 'never',
      thinkSwitchable: 'switchable',
      thinkAlways: 'always',
      defaultEffort: 'default level',
      webUnknown: 'not declared',
      context: 'Context',
      output: 'Output',
      modelId: 'Model ID',
      expandDetails: 'Show details',
      collapseDetails: 'Hide details',
      yes: 'yes',
      noValue: 'no',
    }

    let t = (key) => key

    function resolveRequestUrl(logical) {
      if (typeof document === 'undefined') return logical
      try {
        const url = new URL(String(logical).replace(/^\/+/u, ''), document.baseURI)
        return `${url.pathname}${url.search}`
      } catch {
        return logical
      }
    }

    async function requestJson(logical, init = {}) {
      const headers = { accept: 'application/json', ...(init.headers || {}) }
      const response = await fetch(resolveRequestUrl(logical), {
        ...init,
        credentials: 'same-origin',
        headers,
      })
      let payload
      try {
        payload = await response.json()
      } catch {
        throw new Error(`HTTP ${response.status}`)
      }
      if (!response.ok || payload?.ok === false) {
        throw new Error(payload?.error || `HTTP ${response.status}`)
      }
      return payload
    }

    function checkedFromSnapshot(snapshot) {
      if (!snapshot) return new Set()
      if (!snapshot.selection?.enabled) return new Set((snapshot.models || []).map((model) => model.id))
      const saved = new Set(snapshot.selection.visibleModelIds || [])
      return new Set((snapshot.models || []).filter((model) => saved.has(model.id)).map((model) => model.id))
    }

    function sameSet(left, right) {
      if (left.size !== right.size) return false
      for (const value of left) if (!right.has(value)) return false
      return true
    }

    function formatTokens(value) {
      if (!Number.isFinite(value)) return ''
      if (value >= 1_000_000) return `${(value / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 2 })}M`
      if (value >= 1_000) return `${(value / 1_000).toLocaleString(undefined, { maximumFractionDigits: 1 })}K`
      return String(value)
    }

    function Badge({ text, tone = 'neutral', title }) {
      return h('span', { className: 'dsd-badge', 'data-tone': tone, title }, text)
    }

    function CapabilityBadges({ model }) {
      const caps = model.capabilities
      const items = []
      if (!caps || typeof caps.image !== 'boolean') {
        items.push(h(Badge, { key: 'image', text: `${t('image')}：${t('unknown')}` }))
      } else if (caps.image) {
        items.push(h(Badge, {
          key: 'image',
          text: `${t('image')}：${t('imageUpstream')}`,
          tone: 'warn',
          title: t('capabilityNote'),
        }))
      } else {
        items.push(h(Badge, { key: 'image', text: `${t('image')}：${t('no')}` }))
      }

      const thinking = caps?.thinking
      if (!thinking) {
        items.push(h(Badge, { key: 'thinking', text: `${t('thinking')}：${t('unknown')}` }))
      } else {
        const mode = thinking.mode === 'never'
          ? t('thinkNever')
          : thinking.mode === 'switchable'
            ? t('thinkSwitchable')
            : thinking.mode === 'always'
              ? t('thinkAlways')
              : thinking.mode || t('unknown')
        const levels = Array.isArray(thinking.levels) && thinking.levels.length > 0
          ? ` (${thinking.levels.join(' / ')})`
          : ''
        const defaultEffort = thinking.defaultEffort ? ` · ${t('defaultEffort')} ${thinking.defaultEffort}` : ''
        items.push(h(Badge, {
          key: 'thinking',
          text: `${t('thinking')}：${mode}${levels}${defaultEffort}`,
          tone: thinking.mode === 'never' ? 'neutral' : 'info',
        }))
      }

      items.push(h(Badge, { key: 'web', text: `${t('web')}：${t('webUnknown')}`, title: t('capabilityNote') }))
      return h('div', { className: 'dsd-badges' }, items)
    }

    function DuMateSettingsPage() {
      const [snapshot, setSnapshot] = useState(null)
      const [checkedIds, setCheckedIds] = useState(() => new Set())
      const [loading, setLoading] = useState(true)
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState(null)
      const [fatalError, setFatalError] = useState('')
      const [detailsId, setDetailsId] = useState('')

      const applySnapshot = useCallback((next) => {
        setSnapshot(next)
        setCheckedIds(checkedFromSnapshot(next))
      }, [])

      useEffect(() => {
        let alive = true
        setLoading(true)
        requestJson(SETTINGS_PATH)
          .then((next) => {
            if (alive) {
              applySnapshot(next)
              setFatalError('')
            }
          })
          .catch((error) => {
            if (alive) setFatalError(error?.message || String(error))
          })
          .finally(() => {
            if (alive) setLoading(false)
          })
        return () => {
          alive = false
        }
      }, [applySnapshot])

      const post = useCallback(async (body) => {
        const next = await requestJson(SETTINGS_PATH, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        applySnapshot(next)
        return next
      }, [applySnapshot])

      const baseline = useMemo(() => checkedFromSnapshot(snapshot), [snapshot])
      const dirty = !sameSet(checkedIds, baseline)
      const models = snapshot?.models || []
      const noticeIsError = notice?.kind === 'error'
      const lastLoad = snapshot?.lastLoad

      const refresh = async () => {
        setBusy('refresh')
        setNotice(null)
        try {
          const next = await post({ action: 'refresh' })
          if (next.lastLoad?.ok === false) {
            setNotice({ kind: 'error', text: t('refreshError') + (next.lastLoad.error || '') })
          } else {
            setNotice({ kind: 'success', text: t('refreshSuccess') })
          }
        } catch (error) {
          setNotice({ kind: 'error', text: t('refreshError') + (error?.message || String(error)) })
        } finally {
          setBusy('')
        }
      }

      const saveSelection = async (enabled) => {
        setBusy(enabled ? 'save' : 'all')
        setNotice(null)
        try {
          await post({
            action: 'save',
            selectionEnabled: enabled,
            visibleModelIds: enabled ? [...checkedIds] : [],
          })
          setNotice({ kind: 'success', text: enabled ? t('saveSuccess') : t('saveAllSuccess') })
        } catch (error) {
          setNotice({ kind: 'error', text: t('saveError') + (error?.message || String(error)) })
        } finally {
          setBusy('')
        }
      }

      if (fatalError) {
        return h('div', { className: 'dsd-page' },
          h('h2', { className: 'dsd-title' }, t('title')),
          h('div', { className: 'dsd-notice dsd-error', role: 'alert' }, t('loadError') + fatalError),
          h('button', { type: 'button', className: 'dsd-btn', onClick: () => {
            setFatalError('')
            setLoading(true)
            requestJson(SETTINGS_PATH)
              .then((next) => { applySnapshot(next) })
              .catch((error) => { setFatalError(error?.message || String(error)) })
              .finally(() => { setLoading(false) })
          } }, t('retry')),
        )
      }

      if (!snapshot) {
        return h('div', { className: 'dsd-page' },
          h('h2', { className: 'dsd-title' }, t('title')),
          h('p', { className: 'dsd-sub' }, loading ? t('loading') : t('noModels')),
        )
      }

      const disabled = busy !== ''
      const checked = (id) => checkedIds.has(id)
      const toggle = (id) => {
        setCheckedIds((previous) => {
          const next = new Set(previous)
          if (next.has(id)) next.delete(id)
          else next.add(id)
          return next
        })
      }

      const rows = models.map((model) => {
        const limits = []
        if (model.contextWindow) limits.push(`${t('context')} ${formatTokens(model.contextWindow)}`)
        if (model.maxTokens) limits.push(`${t('output')} ${formatTokens(model.maxTokens)}`)
        const isOpen = detailsId === model.id
        return h('li', { key: model.id, className: 'dsd-row' },
          h('div', { className: 'dsd-row-head' },
            h('label', { className: 'dsd-row-main' },
              h('input', {
                type: 'checkbox',
                checked: checked(model.id),
                onChange: () => toggle(model.id),
                'aria-label': model.name || model.id,
                className: 'dsd-check',
              }),
              h('span', { className: 'dsd-row-text' },
                h('span', { className: 'dsd-name' }, model.name || model.id),
                h('span', { className: 'dsd-id' }, model.id),
                limits.length > 0 ? h('span', { className: 'dsd-limits' }, limits.join(' · ')) : null,
              ),
            ),
            h('button', {
              type: 'button',
              className: 'dsd-link',
              onClick: () => setDetailsId(isOpen ? '' : model.id),
              'aria-expanded': isOpen,
            }, isOpen ? t('collapseDetails') : t('expandDetails')),
          ),
          h(CapabilityBadges, { model }),
          isOpen
            ? h('dl', { className: 'dsd-details' },
                h('dt', null, t('modelId')),
                h('dd', null, h('code', null, model.id)),
                h('dt', null, t('image')),
                h('dd', null, model.capabilities && typeof model.capabilities.image === 'boolean'
                  ? (model.capabilities.image ? t('imageUpstream') : t('no'))
                  : t('unknown')),
                h('dt', null, t('thinking')),
                h('dd', null, model.capabilities?.thinking
                  ? JSON.stringify(model.capabilities.thinking)
                  : t('unknown')),
                h('dt', null, t('web')),
                h('dd', null, t('webUnknown')),
              )
            : null,
        )
      })

      const source = lastLoad?.source
      const fetchedText = snapshot.fetchedAt ? new Date(snapshot.fetchedAt).toLocaleTimeString() : ''

      return h('div', { className: 'dsd-page' },
        h('style', null, `
          .dsd-page { max-width: 920px; padding: 28px 32px 56px; box-sizing: border-box; color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 1.5; }
          .dsd-title { margin: 0 0 6px; font-size: 20px; font-weight: 600; }
          .dsd-sub { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 13px; }
          .dsd-toolbar, .dsd-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 16px 0; }
          .dsd-toolbar { margin-bottom: 10px; }
          .dsd-btn, .dsd-link { font: inherit; color: var(--dsw-alias-label-primary); background: transparent; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; padding: 5px 11px; cursor: pointer; }
          .dsd-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); }
          .dsd-btn:disabled { opacity: .55; cursor: default; }
          .dsd-btn-primary { color: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); }
          .dsd-link { border-color: transparent; color: var(--dsw-alias-label-secondary); padding: 3px 6px; font-size: 12px; }
          .dsd-link:hover { color: var(--dsw-alias-label-primary); text-decoration: underline; }
          .dsd-muted { color: var(--dsw-alias-label-secondary); font-size: 12px; }
          .dsd-grow { flex: 1; }
          .dsd-notice { margin: 10px 0; padding: 8px 10px; border-radius: 8px; font-size: 13px; white-space: pre-wrap; overflow-wrap: anywhere; }
          .dsd-error { color: var(--dsw-alias-state-error-primary); }
          .dsd-success { color: var(--dsw-alias-state-success-primary); }
          .dsd-warning { color: var(--dsw-alias-state-warn-primary); font-size: 12px; margin: 8px 0; }
          .dsd-dirty { color: var(--dsw-alias-state-warn-primary); font-size: 12px; }
          .dsd-list { list-style: none; padding: 0; margin: 12px 0 0; display: flex; flex-direction: column; gap: 8px; }
          .dsd-row { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; padding: 10px 12px; background: var(--dsw-alias-bg-layer-1); }
          .dsd-row-head { display: flex; align-items: flex-start; gap: 8px; }
          .dsd-row-main { display: flex; align-items: flex-start; gap: 9px; flex: 1; min-width: 0; cursor: pointer; }
          .dsd-check { margin-top: 3px; accent-color: var(--dsw-alias-brand-primary); flex: none; }
          .dsd-row-text { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; min-width: 0; }
          .dsd-name { font-weight: 600; }
          .dsd-id { color: var(--dsw-alias-label-secondary); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; overflow-wrap: anywhere; }
          .dsd-limits { color: var(--dsw-alias-label-secondary); font-size: 12px; flex-basis: 100%; }
          .dsd-badges { display: flex; flex-wrap: wrap; gap: 6px; margin: 7px 0 0 24px; }
          .dsd-badge { display: inline-flex; align-items: center; border: 1px solid var(--dsw-alias-border-l1); border-radius: 999px; padding: 1px 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-size: 12px; }
          .dsd-badge[data-tone="warn"] { color: var(--dsw-alias-state-warn-primary); }
          .dsd-badge[data-tone="info"] { color: var(--dsw-alias-label-primary); }
          .dsd-details { margin: 8px 0 0 24px; display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 2px 12px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
          .dsd-details dt { color: var(--dsw-alias-label-secondary); }
          .dsd-details dd { margin: 0; overflow-wrap: anywhere; }
          .dsd-details code { color: var(--dsw-alias-label-primary); }
          .dsd-foot { color: var(--dsw-alias-label-secondary); font-size: 12px; margin: 14px 0 0; }
          .dsd-cap-note { color: var(--dsw-alias-label-secondary); font-size: 12px; margin: 16px 0 0; }
        `),
        h('h2', { className: 'dsd-title' }, t('title')),
        h('p', { className: 'dsd-sub' }, t('intro')),

        h('div', { className: 'dsd-toolbar' },
          h('button', { type: 'button', className: 'dsd-btn', onClick: refresh, disabled, title: t('refreshHint') },
            busy === 'refresh' ? t('refreshing') : t('refresh')),
          h('span', { className: 'dsd-muted' },
            `${t('summaryPrefix')}${snapshot.total}${t('summaryMid')}${snapshot.visibleCount}${t('summarySuffix')}`),
        ),

        notice
          ? h('div', {
              className: `dsd-notice ${noticeIsError ? 'dsd-error' : 'dsd-success'}`,
              role: 'status',
              'aria-live': 'polite',
            }, notice.text)
          : null,

        lastLoad && lastLoad.ok === false
          ? h('div', { className: 'dsd-warning', role: 'alert' },
              `${t('refreshError')}${lastLoad.error || ''}${source === 'local' || source === 'static' ? ` ${t('fallbackWarning')}` : ''}`)
          : null,

        h('div', { className: 'dsd-actions' },
          h('button', { type: 'button', className: 'dsd-btn', onClick: () => setCheckedIds(new Set(models.map((model) => model.id))), disabled }, t('selectAll')),
          h('button', { type: 'button', className: 'dsd-btn', onClick: () => setCheckedIds(new Set()), disabled }, t('clearAll')),
          h('span', { className: 'dsd-grow' }),
          dirty ? h('span', { className: 'dsd-dirty' }, t('dirty')) : null,
          h('button', { type: 'button', className: 'dsd-btn', onClick: () => saveSelection(false), disabled },
            busy === 'all' ? t('saving') : t('showAll')),
          h('button', { type: 'button', className: 'dsd-btn dsd-btn-primary', onClick: () => saveSelection(true), disabled },
            busy === 'save' ? t('saving') : t('save')),
        ),

        h('p', { className: 'dsd-muted' },
          snapshot.selection.enabled ? t('manualMode') : t('allMode')),

        checkedIds.size === 0
          ? h('p', { className: 'dsd-warning' }, t('emptyHint'))
          : null,

        rows.length > 0
          ? h('ul', { className: 'dsd-list' }, rows)
          : h('p', { className: 'dsd-sub' }, t('noModels')),

        h('p', { className: 'dsd-cap-note' }, t('capabilityNote')),

        h('p', { className: 'dsd-foot' },
          `${t('lastFetched')}${fetchedText || '—'} · ${source === 'gateway' ? t('sourceGateway') : source === 'local' ? t('sourceLocal') : t('sourceStatic')}`),
      )
    }

    function apply(ctx) {
      try {
        ctx.effect(() => ctx.locale.register(NAMESPACE, { zh, en }), 'dsh-dumate-provider-lab: settings locale')
        t = ctx.locale.bind(NAMESPACE)
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'dumate-models',
          order: 42,
          label: () => t('nav'),
        }, DuMateSettingsPage))
      } catch (error) {
        console.error('[dsh-dumate-provider-lab] settings page failed to load:', error)
      }
    }

    return { name: 'dsh-dumate-provider-lab-client', inject: ['slots', 'locale'], apply }
  },
})
