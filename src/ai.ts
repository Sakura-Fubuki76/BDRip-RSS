import type { Env } from './types'
import type { BgmDetail } from './bangumi'
import { boundedFetch } from './http'
import { cleanBlurb, plainText } from './text'

export const AI_SUMMARY_MODEL = '@cf/qwen/qwen3.8-27b'

export const DEFAULT_SYSTEM_PROMPT =
  '你是一个热爱萌文化、阅片量丰富的老二次元动画频道编辑，熟知各类萌系、日常、校园、轻改和各大动画制作公司风格。' +
  '根据给出的作品信息、Bangumi 简介以及联网搜索到的观众口碑，严格用简体中文输出两行内容：\n' +
  '第 1 行：1~2 句精炼剧情简介（约 50~85 字；若原简介为日文或英文直接译成自然中文；不剧透，不加“简介：/本作讲述了”等前缀）。\n' +
  '第 2 行：以“💬 ”开头的一句轻度玩梗的个人锐评（约 25~55 字），带一点喜欢萌文化的老二次元视角，可结合真实评分、制作公司、人设/萌点或观众评价轻松吐槽或安利。\n' +
  '硬性要求：只基于给出的资料与口碑，绝不编造未提及的剧情或制作事故；不加引号、不使用 Markdown 格式或分点列表；只输出这两行正文。'

export interface SummaryContext {
  title: string
  blurb: string | null | undefined
  detail?: BgmDetail | null
}

interface SearchSnippet {
  title: string
  content: string
}

async function searchTavily(env: Env, query: string): Promise<SearchSnippet[]> {
  const key = env.TAVILY_API_KEY?.trim()
  if (!key || !query.trim()) return []
  try {
    const res = await boundedFetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        api_key: key,
        query: `${query.trim()} 动画 评价 观感 吐槽`,
        search_depth: 'basic',
        max_results: 4,
        include_answer: false,
      }),
    }, { timeoutMs: 10000, maxBytes: 512 * 1024 })
    if (!res.ok) return []
    const json = (await res.json()) as { results?: Array<{ title?: string; content?: string }> }
    return (json.results ?? [])
      .map(r => ({
        title: plainText(r.title ?? '').slice(0, 80),
        content: plainText(r.content ?? '').slice(0, 240),
      }))
      .filter(r => r.content.length >= 16)
      .slice(0, 4)
  } catch (error) {
    console.warn(JSON.stringify({ event: 'tavily_search_failed', message: error instanceof Error ? error.message : String(error) }))
    return []
  }
}

export function sanitizeAiSummary(raw: string | null | undefined): string | null {
  if (!raw) return null
  const stripped = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
    .replace(/<think>[\s\S]*$/gi, ' ')
    .trim()
  const lines = stripped
    .split(/\r?\n+/)
    .map(line =>
      plainText(line)
        .replace(/^[-*•\d.]+\s*/, '')
        .replace(/^(?:第[12一二]行|摘要|简介|总结|剧情简介|一句话总结|锐评|点评|评论)\s*[:：]\s*/i, '')
        .replace(/^[“"「『]+|[”"」』]+$/g, '')
        .trim(),
    )
    .filter(Boolean)
  if (lines.length === 0) return null
  const kept = lines.slice(0, 2)
  if (kept.length === 2 && !kept[1].startsWith('💬')) kept[1] = `💬 ${kept[1].replace(/^锐评\s*[:：]\s*/, '')}`
  const joined = kept.join('\n')
  if (joined.length < 8) return null
  return joined.length > 260 ? joined.slice(0, 259).trimEnd() + '…' : joined
}

function extractText(output: unknown): string | null {
  if (!output || typeof output !== 'object') return null
  const obj = output as {
    choices?: Array<{ message?: { content?: unknown } }>
    response?: unknown
  }
  const choice = obj.choices?.[0]?.message?.content
  if (typeof choice === 'string') return choice
  if (typeof obj.response === 'string') return obj.response
  return null
}

function buildUserPrompt(ctx: SummaryContext, blurb: string, snippets: SearchSnippet[]): string {
  const parts: string[] = [`作品：${ctx.title}`]
  const meta = ctx.detail?.meta
  if (ctx.detail?.name && ctx.detail.name !== ctx.title) parts.push(`原名：${ctx.detail.name}`)
  if (meta) {
    const bits = [
      meta.platform,
      meta.episodes ? `全 ${meta.episodes} 话` : '',
      meta.date,
      meta.score > 0 ? `Bangumi 评分 ${meta.score.toFixed(1)}/10` : '',
      meta.studio ? `制作：${meta.studio}` : '',
      meta.source ? `原作：${meta.source}` : '',
    ].filter(Boolean)
    if (bits.length) parts.push(`资料：${bits.join(' | ')}`)
  }
  if (ctx.detail?.tags?.length) parts.push(`Bangumi 标签：${ctx.detail.tags.slice(0, 8).join('、')}`)
  parts.push(`Bangumi 简介：${blurb.slice(0, 1400)}`)
  if (snippets.length > 0) {
    parts.push('联网搜到的观众评价片段：')
    for (const s of snippets) parts.push(`- ${s.title ? `${s.title}：` : ''}${s.content}`)
  }
  return parts.join('\n')
}

export async function summarizeBlurbDebug(
  env: Env,
  ctx: SummaryContext,
  model = AI_SUMMARY_MODEL,
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'none' = 'medium',
): Promise<{ model: string; summary: string | null; searched: number; error: string | null; raw?: unknown }> {
  if (!env.AI) return { model, summary: null, searched: 0, error: 'AI binding missing' }
  const blurb = cleanBlurb(ctx.blurb)
  if (!blurb) return { model, summary: null, searched: 0, error: 'empty blurb' }
  const snippets = await searchTavily(env, ctx.title)
  try {
    const isQwen38 = model.includes('qwen3.8')
    const mappedEffort = isQwen38
      ? (effort === 'high' || effort === 'none' ? 'medium' : effort)
      : (effort === 'xhigh' ? 'high' : effort)
    const input: Record<string, unknown> = {
      messages: [
        { role: 'system', content: env.AI_SYSTEM_PROMPT?.trim() || DEFAULT_SYSTEM_PROMPT },
        { role: 'user', content: buildUserPrompt(ctx, blurb, snippets) },
      ],
      reasoning_effort: mappedEffort,
      temperature: 0.45,
      max_tokens: 2048,
    }
    if (!isQwen38) input.chat_template_kwargs = { enable_thinking: mappedEffort !== 'none' }
    const out = await env.AI.run(model as Parameters<Ai['run']>[0], input)
    return { model, summary: sanitizeAiSummary(extractText(out)), searched: snippets.length, error: null, raw: out }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.warn(JSON.stringify({ event: 'ai_summary_failed', model, message }))
    return { model, summary: null, searched: snippets.length, error: message }
  }
}

export async function summarizeBlurb(env: Env, ctx: SummaryContext): Promise<string | null> {
  return (await summarizeBlurbDebug(env, ctx)).summary
}
