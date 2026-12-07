export type DayModelProvider = 'codex' | 'gemini' | 'anthropic' | 'openai-compatible';

/** Public configuration. The Hub alone reads the credential associated with a connection. */
export interface DayModelProfile {
  id:string;
  provider:DayModelProvider;
  label:string;
  model:string;
  baseUrl:string;
  hasApiKey:boolean;
  /** Opaque local identity for this credential and destination; contains no credential data. */
  conversationScope?:string;
  /** Codex identity availability; unknown identity permits isolated one-shot requests only. */
  memberIdentity?:'verified'|'unverified';
}
export interface DayModelSettings {
  revision:string;
  selected:string;
  profiles:DayModelProfile[];
}

export const DEFAULT_DAY_MODEL_PROFILES:readonly DayModelProfile[] = [
  {id:'codex',provider:'codex',label:'GPT 会员（Codex）',model:'gpt-6-astra',baseUrl:'',hasApiKey:false},
  {id:'gemini',provider:'gemini',label:'Gemini',model:'gemini-3.5-flash-lite',baseUrl:'https://generativelanguage.googleapis.com',hasApiKey:false},
  {id:'anthropic',provider:'anthropic',label:'Claude',model:'claude-sonnet-4-6',baseUrl:'https://api.anthropic.com',hasApiKey:false},
  {id:'openai-compatible',provider:'openai-compatible',label:'OpenAI 兼容 API',model:'gpt-5-mini',baseUrl:'https://api.openai.com/v1',hasApiKey:false},
];

export interface DayConversation {
  version:string;
  draft:string;
  /** A locally saved unanswered question; reopening never resends it automatically. */
  pendingQuestion?:string;
  exchanges:{question:string;answer:import('./day-assistant').DayAnswer}[];
  expanded:string[];
}
