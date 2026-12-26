export interface Env extends Pick<RuntimeBindings, 'DB'> {
  AI?: Ai;
  TAVILY_API_KEY?: string;
  AI_SYSTEM_PROMPT?: string;
  ADMIN_TOKEN?: string;
  PUSH_ENABLED?: string;
  PUSH_CHAT_ID?: string;
  PUSH_THREAD_ID?: string;
  TG_TOKEN?: string;

  TG_PROXY?: string;

  TELEGRAPH_TOKEN?: string;

  TELEGRAPH_AUTHOR?: string;

  PAGE_BASE?: string;
}
