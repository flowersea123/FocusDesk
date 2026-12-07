import {isReviewInterfaceSurface,reviewInterfaceSignals} from '../../contracts/review-echo.ts';
import { isPrivateVisibleText, visibleTopicText } from '../../contracts/visible-topic.ts';
import { visibleMathRelation } from './visible-math.ts';
import { isMaterialEdgeCrop, isNativeConversationApp } from '../../contracts/foreground-recorder.ts';
export { isMaterialEdgeCrop } from '../../contracts/foreground-recorder.ts';
import { isBrowserChromeLabel, paperBrowser } from './arxiv-paper.ts';
import type { WindowText } from './foreground-mac/document-reader.ts';
import { visibleDocumentFromText } from './foreground-mac/visible-document.ts';
import {validCropGeometry} from './foreground-recorder.ts';
import type { CropGeometry, VisibleDocument } from './foreground-recorder.ts';
import { hasBodyQuote, type ObservationTask } from './reading-attribution.ts';
import { matchVisibleLesson, visibleCourseTopics, supportsStudySubject } from './study-material.ts';

/** OCR uses only bytes of the already clipped image, never the window or desktop. */
export async function readVisibleCrop(image: string, signal: AbortSignal, app?: string, sourceScope?:'visible-desktop'): Promise<{lines:string[]; document?:VisibleDocument; layout?:WindowText; rawLayout?:WindowText; privacyBlocked?:true}> {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return {lines:[]};
  const {recognizeWindowText} = await import('./foreground-mac/document-reader.ts');
  const [text,strict]=sourceScope==='visible-desktop'
    ? await Promise.all([recognizeWindowText(image,signal,'visible-crop'),recognizeWindowText(image,signal,'window')])
    : [await recognizeWindowText(image,signal,'visible-crop')];
  signal.throwIfAborted();
  if(sourceScope==='visible-desktop') {
    // The stricter full-line read supplies text; the broader existing read is
    // only an independent transcription/provenance and privacy veto. Neither
    // path asks for a document identity, application, author, or model summary.
    if(!text||!strict)return {lines:[]};
    const layout=unclippedText(strict);
    return {lines:cropTextLines(layout),layout,rawLayout:text,
      ...(hasPrivateMaterialText(text)||hasPrivateMaterialText(strict)?{privacyBlocked:true as const}:{})};
  }
  return text ? cropFromText(text,app) : {lines:[]};
}

export function cropTextLines(layout:WindowText) {
  return [...new Set(layout.boxes.map(box => box.text.trim()).filter(
    line => line.length >= 2 && line.length <= 180 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(line)))];
}

export function cropFromText(text:WindowText,app?:string) {
  const layout = unclippedText(text);
  return {lines:cropTextLines(layout),layout,rawLayout:text,document:visibleDocumentFromText(layout,app),
    ...(hasPrivateMaterialText(text) ? {privacyBlocked:true as const} : {})};
}

/** An exposed column may not show the chat header, speaker or chapter number.
 * Keep the actual visible phrases, including when two tasks share the subject. */
export function croppedLesson(lines: string[], tasks: readonly ObservationTask[], targetId?: string) {
  const pending = tasks.filter(task => task.status !== 'done');
  const usable = lines.filter(line => !isPrivateVisibleText(line));
  const owner = matchVisibleLesson(pending,usable,targetId);
  const candidates = owner ? [owner] : pending;
  const related = usable.filter(line => !pending.some(t => t.title === line) &&
    candidates.some(task => supportsStudySubject(task,[line])));
  if (related.length < 2 || !related.some(line => hasBodyQuote(line))) return;
  const topics = visibleCourseTopics(related);
  const title = topics.length >= 2 ? topics.join('、') : related[0];
  const summary = topics.length >= 2 ? '查看学习内容：' + title + '。' :
    '屏幕可见学习内容：「' + related[0] + '」「' + related[1] + '」';
  return {taskId:owner?.id ?? null, summary,
    activityEvidence:{kind:'reading' as const,readingSource:'visible-topic' as const,title},nextStep:'',progress:null,completedParts:[]};
}

export function appearsInCrop(quote: unknown, lines: string[]): quote is string {
  if (typeof quote !== 'string' || quote.trim().length < 4) return false;
  const key = (s:string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  const text = key(quote);
  return text.length >= 4 && lines.some(line => key(line).includes(text));
}

type Box = WindowText['boxes'][number];

function unclippedText(text:WindowText):WindowText {
  // Vision can read a partial word at the crop edge without reporting an ellipsis.
  const boxes = text.boxes.filter(b => {
    const margin = Math.max(2,Math.min(6,b.height/4));
    return !b.interfaceOnly && b.width !== undefined && b.width > 0 && b.x > margin && b.x + b.width < text.width - margin &&
      b.y-b.height/2 > margin && b.y+b.height/2 < text.height-margin;
  });
  return {...text,boxes:boxes.sort((a,b)=>a.y-b.y || a.x-b.x)};
}

const headingText = (text:string) => text.normalize('NFKC').toLowerCase().trim().replace(/[：:]$/u,'').replace(/\s+/gu,' ').trim();
const clippedLabel = /…|\.{3}|^(?:get|grab|pick|choose|buy|book|try|start|select)\s+(?:a|an|the)$/iu;
const utilityLink = /^(?:隐私(?:权)?政策|使用条款|服务条款|privacy policy|terms of (?:use|service))$/iu;

function bodyBelowHeading(heading:Box,layout:WindowText) {
  const {boxes,width,height} = layout;
  // Rows of controls, adjacent tabs and result cards cannot name a body column.
  const peers = boxes.filter(box => box !== heading && Math.abs(box.y-heading.y) < Math.min(box.height,heading.height)*.5);
  if (peers.length >= 2 || (utilityLink.test(heading.text.trim()) && peers.some(box=>utilityLink.test(box.text.trim())))) return [];
  return boxes.filter(box => {
    const down = box.y-heading.y;
    return down > heading.height*.6 && down < Math.min(240,Math.max(height*.16,heading.height*5)) &&
      Math.abs(box.x-heading.x) <= Math.max(heading.height*1.5,width*.10) &&
      box.height <= heading.height*1.12 && !isPrivateVisibleText(box.text) &&
      !boxes.some(other => other.y > heading.y+heading.height && other.y < box.y-box.height*.55 &&
        other.height > heading.height*1.25 && Math.abs(other.x-box.x) < width*.1);
  });
}

const interfaceText = /^(?:settings|preferences|tools|sign in|log in|account|update|advanced|cancel|confirm|continue|back|next|close|menu|加载中|设置|高级|登录|账号|账户|更新|搜索|确定|取消|下一步|返回|关闭|菜单|收藏夹|地址栏)[\s:：.!。…]*$|^(?:click here to|sign in to|press (?:enter|esc) to|点击(?:此处|这里)(?:登录|继续)|按回车(?:以|来)?搜索)/iu;
const menuStrip = /^(?:(?:file|edit|view|selection|history|bookmarks|window|tools|help|go|run|terminal|文件|编辑|显示|视图|历史记录|书签|窗口|工具|帮助|前往|运行|终端)[\s|·,，]*){2,}$/iu;

function interfaceLabel(text:string) {
  return interfaceText.test(text) || menuStrip.test(text) || isBrowserChromeLabel(text);
}

const assistantSpeaker = /^(?:(?:ChatGPT|Codex|Claude|Gemini)\s*(?:said|replied|说|回复)|Assistant\s*[:：]|助手\s*[:：])\s*[:：]?$/iu;
const chatBoundary = /^(?:you said|user\s*[:：]|你说|您说|用户\s*[:：]|ask anything|询问任何问题|发送消息)\s*[:：]?$/iu;

const fileSourceText = (text:string) => /[.\-]\s*(?:pdf|docx?|pptx?|xlsx?|png|jpe?g|webp|txt)\b|^\s*(?:PDF|DOCX?|PPTX?|XLSX?|PNG|JPE?G|WEBP|TXT)\s*$/iu.test(text);
const historySourceHeading = /^(?:(?:(?:your|my|recent|previous|archived)\s+(?:chats?|conversations?|tabs?|files?|materials?))|recently (?:opened|closed)(?:\s+(?:tabs?|files?))?|(?:chat|conversation) history|history|search results(?: for .*)?|file explorer|files|attachments|related (?:materials|files)|recent (?:chats|conversations)|yesterday|today|last week|earlier|我的(?:对话|聊天|文件)|最近(?:对话|聊天|文件|打开的标签页)|历史记录|浏览历史|会话历史|聊天记录|最近使用|搜索结果|文件(?:资源)?管理器|文件浏览器|资源管理器|附件|附加文件|相关(?:资料|材料|文件)|昨天|今天|上周)$/iu;
const userTurnHeading = /^(?:you(?: said)?|user(?: message| prompt)?|(?:your|my)(?: previous)? (?:message|prompt|request)|previous user message|human|用户(?:消息|提问|问题|提示词?)?|你说|您说|你的(?:消息|提问|问题|提示词?)|您的(?:消息|提问|问题|提示词?)|我的(?:消息|提问|问题|提示词?))[\s:：]*$/iu;
const draftHeading = /^(?:draft(?: (?:message|prompt|request))?|(?:unsent|not sent)(?: (?:draft|message|prompt))?|(?:edit|editing|compose|composing)(?: (?:the|your|a))?(?: (?:message|prompt|request))?|message input|草稿|未发送(?:的)?(?:消息|内容)?|编辑(?:提示词?|消息|内容|问题|提问)|修改(?:提示词?|消息|问题|提问)|正在(?:编辑|输入)|消息输入框)[\s:：]*$/iu;

const inputFieldHeading = /^(?:message input|message(?: (?:gemini|chatgpt|claude))?|ask (?:anything|gemini|chatgpt)|type (?:a |your )?message|输入(?:消息|内容|提示词)|请输入(?:消息|内容|提示词)|在此输入(?:消息|内容|提示词)|询问任何问题)[\s:：]*$/iu;

function fileSourceBox(box:Box,identity:WindowText) {
  return fileSourceText(box.text) || fileSourceText(box.parentText ?? '') || identity.boxes.some(parent=>
    !parent.interior && fileSourceText(parent.text) && Math.abs(parent.y-box.y)<Math.max(parent.height,box.height)*.65 &&
    (Math.min(parent.x+(parent.width ?? 0),box.x+(box.width ?? 0))>Math.max(parent.x,box.x) ||
      (parent.x+(parent.width ?? 0)<=box.x && box.x-parent.x-(parent.width ?? 0)<identity.width*.15)));
}

const tabSurfaceSearch = /^(?:search(?:\s+(?:in|open))?\s+(?:tabs?|windows?)|tab search|搜索(?:打开的)?(?:标签页?|选项卡|窗口)|(?:标签页?|选项卡)搜索)[\s:：]*$/iu;
const tabSurfaceAction = /^(?:(?:press enter to\s+)?(?:switch|go|return|activate|focus)(?:\s+to)?(?:\s+(?:a|the|this))?\s+(?:tab|window)|(?:切换|转到|前往)(?:到)?(?:此|这个)?(?:标签页?|选项卡|窗口))[\s:：]*$/iu;

function competingPreviewTop(identity:WindowText) {
  const {boxes,width,height}=identity;
  const readable=(box:Box)=>(box.text.match(/\p{Script=Han}/gu) ?? []).length>=4 ||
    (box.text.match(/[A-Za-z]{2,}/gu) ?? []).length>=2;
  const anchors=boxes.filter(box=>box.y>height*.18 && box.y<height*.75 && readable(box) &&
    (box.width ?? 0)>width*.12 && (box.width ?? 0)<width*.48);
  for (const left of anchors) for (const right of anchors) {
    if (right.x-left.x-(left.width ?? 0)<width*.06 ||
      Math.abs(right.y-left.y)>Math.max(left.height,right.height)*.6) continue;
    const column=(anchor:Box)=>boxes.filter(box=>box.y>anchor.y+anchor.height && box.y<height*.85 &&
      Math.min(box.x+(box.width ?? 0),anchor.x+(anchor.width ?? 0))-Math.max(box.x,anchor.x)>
        Math.min(box.width ?? 0,anchor.width ?? 0)*.45 && /[\p{L}\p{N}]/u.test(box.text));
    const a=column(left),b=column(right);
    if (a.some(row=>b.some(other=>Math.abs(row.y-other.y)<Math.max(row.height,other.height)*.65 &&
      /\p{L}/u.test(row.text) && /\p{L}/u.test(other.text)))) {
      return Math.min(left.y-left.height*.75,right.y-right.height*.75);
    }
  }
}

/** UI provenance is applied before every chat reader. A user/edit region ends
 * only at a separately visible assistant turn; a navigation column stays excluded. */
function permittedConversationLayout(layout:WindowText,identity:WindowText=layout) {
  const {width,height}=layout;
  const markers=identity.boxes.filter(box=>historySourceHeading.test(box.text.trim()) ||
    userTurnHeading.test(box.text.trim()) || draftHeading.test(box.text.trim()) || inputFieldHeading.test(box.text.trim()));
  const tabOverlay=identity.boxes.some(box=>tabSurfaceSearch.test(box.text.trim())) &&
    identity.boxes.some(box=>tabSurfaceAction.test(box.text.trim()));
  const regions=markers.map(marker=>{
    const navigation=historySourceHeading.test(marker.text.trim());
    const left=Math.max(0,marker.x-width*(navigation ? .035 : .08));
    const peers=identity.boxes.filter(box=>box.y>=marker.y && Math.abs(box.x-marker.x)<width*.08 &&
      (box.width ?? 0)<width*.46);
    const right=navigation ? Math.min(width,Math.max(marker.x+(marker.width ?? 0),...peers.map(box=>box.x+(box.width ?? 0)))+width*.05) : width;
    const next=!navigation && !draftHeading.test(marker.text.trim()) && !inputFieldHeading.test(marker.text.trim()) && identity.boxes.filter(box=>box.y>marker.y && assistantSpeaker.test(box.text) &&
      box.x>=left).toSorted((a,b)=>a.y-b.y)[0];
    return {left,right,top:marker.y-marker.height*.75,bottom:next ? next.y-next.height*.6 : height};
  });
  const blocked=(box:Box)=>regions.some(region=>box.y>=region.top && box.y<region.bottom &&
    Math.min(box.x+(box.width ?? 0),region.right)-Math.max(box.x,region.left)>
      Math.min(box.width ?? 0,region.right-region.left)*.35);
  const previewTop=competingPreviewTop({...identity,boxes:identity.boxes.filter(box=>!blocked(box))});
  if (tabOverlay) regions.push({left:0,right:width,top:0,bottom:height});
  if (previewTop!==undefined) regions.push({left:0,right:width,top:previewTop,bottom:height});
  const boxes=layout.boxes.filter(box=>!fileSourceBox(box,identity) && !blocked(box));
  return {layout:{...layout,boxes},restricted:regions.length>0 || boxes.length!==layout.boxes.length};
}

/** Chat history entries are also text arranged in columns. Only a speaker-marked
 * reply with its own heading and prose can establish what was visible in a cropped chat. */
export function croppedChatReply(layout?:WindowText) {
  if (!layout) return;
  layout=permittedConversationLayout(layout).layout;
  const {boxes,width} = layout;
  const speaker = boxes.findLast(box=>assistantSpeaker.test(box.text));
  if (!speaker) return;
  const alongside = (box:Box)=>Math.abs(box.x-speaker.x) <= Math.max(speaker.height*2,width*.055);
  const end = boxes.find(box=>box.y > speaker.y && chatBoundary.test(box.text));
  const content = boxes.filter(box=>box.y > speaker.y && (!end || box.y < end.y) && alongside(box));
  const heading = content[0];
  if (!heading || heading.y-speaker.y > Math.max(85,speaker.height*5) ||
      clippedLabel.test(heading.text) || sentenceEnd.test(heading.text) || interfaceLabel(heading.text) || isPrivateVisibleText(heading.text)) return;
  const title = visibleTopicText(heading.text);
  if (!title) return;
  const prose = [...new Set(bodyBelowHeading(heading,{...layout,boxes:content})
    .filter(box=>hasBodyQuote(box.text) && box.height*1.12 <= heading.height).map(box=>box.text.trim()))];
  if (prose.length < 2 || !prose.some(line=>/[.!?。！？][”’」』）)]?$/u.test(line))) return;
  return {topic:title,excerpt:prose.slice(0,2).join(' · ').slice(0,320)};
}

/** Neutral sightings from complete, substantive content in the captured pixels.
 * These layouts do not establish a speaker, authorship, user action or task owner. */
export interface CroppedMaterial {topic:string; visibleLines:string[]; layout:'chat-body'|'structured-material'|'article-body'|'conversation-material'; topicFromBody?:true;screenCue?:string}

const messageControl = /^(?:ask(?: anything| gemini| chatgpt)?|message(?: gemini| chatgpt| claude)?|send(?: message)?|type (?:a |your )?message|reply|new chat|recent(?: chats| conversations)?|history|搜索对话|新对话|最近|历史记录|询问.*|问问\s*(?:Gemini|ChatGPT|Claude)|发送消息|输入.*|给.{1,12}发消息)[ .…:：]*$/iu;
const privateSurface = /\b(?:incognito|inprivate|private browsing)\b|无痕|無痕|隐私浏览|隱私瀏覽|私密瀏覽/iu;
function publicAddressBox(box:Box,layout:WindowText) {
  if (box.y>layout.height*.18) return false;
  const text=box.text.trim().replace(/^(?:[-—–·]+|[°○◯])\s*/u,'');
  if (!/^(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#]\S*)?$/iu.test(text)) return false;
  try {
    const address=new URL(/^https?:\/\//iu.test(text)?text:'https://'+text);
    if (address.username || address.password || [...address.searchParams.keys()].some(key=>
      /token|password|secret|credential|auth|session|signature|api.?key|(?:^|_)key$|(?:^|_)code$|email|user(?:name|id)?|account/iu.test(key))) return false;
    const path=decodeURIComponent(address.pathname+address.search+address.hash);
    return !isPrivateVisibleText(path) && !/(?:token|password|secret|auth|session|signature|api.?key)[=:]/iu.test(path);
  } catch {return false;}
}

function credentialForm(layout:WindowText) {
  // Multiple short, standalone credential labels in one input column attest a
  // form even before any value is typed. A sentence explaining those terms is
  // not a field label; never require secrets to be visible before abstaining.
  const secret=/^(?:(?:(?:account|current|new|confirm|repeat|your|one[- ]time)\s+)?(?:password|passcode|pin)|(?:recovery|backup|security|verification|one[- ]time|authentication|sms|text message|2fa|mfa)\s+(?:code|passcode|key)|(?:api|access|secret)\s+(?:key|token)|(?:账户|账号|当前|新|确认|重复|登录)?密码|(?:短信|手机|邮件|邮箱|动态|一次性|身份)?验证码|恢复码|备用码|安全码|访问密钥|接口密钥)$/iu;
  const identity=/^(?:user\s*name|email(?: address)?|(?:mobile|phone)(?: number)?|account(?: name)?|login(?: id)?|用户名|邮箱|电子邮件|手机(?:号码)?|电话号码|账户|账号)$/iu;
  const label=(box:Box)=>{
    const text=box.text.trim().replace(/[：:]$/u,'').trim();
    if (text.length>42 || box.interior || (!secret.test(text) && !identity.test(text))) return;
    return {box,text,secret:secret.test(text)};
  };
  const fields=layout.boxes.flatMap(box=>{const field=label(box);return field ? [field] : [];});
  return fields.some((first,i)=>fields.slice(i+1).some(second=>{
    const a=first.box,b=second.box,gap=Math.abs(a.y-b.y);
    const top=Math.min(a.y,b.y),bottom=Math.max(a.y,b.y);
    const formHeading=layout.boxes.some(box=>box.y<top && top-box.y<layout.height*.35 &&
      /^(?:(?:verify|confirm) (?:your )?identity|identity verification|sign in|log in|authenticate|account recovery|restore access|unlock(?: account)?|验证身份|身份验证|登录|登入|找回(?:账号|账户|密码)|恢复访问)$/iu.test(box.text.trim()));
    const submission=layout.boxes.some(box=>box.y>bottom && box.y-bottom<layout.height*.30 &&
      /^(?:continue|verify|submit|confirm|sign in|log in|unlock|recover|authenticate|next|确认|继续|提交|登录|登入|下一步|验证|恢复)$/iu.test(box.text.trim()));
    const stacked=Math.abs(a.x-b.x)<layout.width*.08 && gap>Math.max(a.height,b.height)*1.1 && gap<layout.height*.35;
    const grid=formHeading && submission && gap<Math.max(a.height,b.height)*1.5 &&
      Math.abs(a.x-b.x)<layout.width*.65;
    return (first.secret || second.secret) && first.text!==second.text &&
      a.height>0 && b.height>0 && Math.max(a.height,b.height)<Math.min(a.height,b.height)*1.7 &&
      (stacked || grid) &&
      (a.width ?? layout.width)<layout.width*.55 && (b.width ?? layout.width)<layout.width*.55;
  }));
}

export const hasPrivateMaterialText = (layout?:WindowText) => !!layout && (credentialForm(layout) || layout.boxes.some(box=>{
  let decoded=box.text;try {decoded=decodeURIComponent(decoded);} catch { /* Keep the visible original. */ }
  const secretAddress=/(?:https?:\/\/|\b[a-z0-9-]+\.[a-z]{2,}\/)/iu.test(decoded) &&
    /[?&#](?:[^=&#]*(?:token|password|secret|credential|auth|session|signature|api.?key)|key|code|email|user(?:name|id)?|account)=|https?:\/\/[^/\s]*@/iu.test(decoded);
  return privateSurface.test(box.text+' '+(box.parentText ?? '')) || secretAddress ||
    ((isPrivateVisibleText(box.text) || isPrivateVisibleText(box.parentText ?? '')) && !publicAddressBox(box,layout));
}));

const evidenceTextKey = (text:string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const sentenceEnd = /[.!。！][”’」』）)]?$/u;

// These are interface roles, not subject words: an exact collection heading
// with separate entries, or a personal account notice paired with its action.
// An article discussing histories, menus or capacity is not itself that UI.
const collectionRole = /^(?:(?:reading|browsing|viewing|watch(?:ing)?|download|search|activity|visit)\s+history|(?:recently\s+(?:opened|viewed|read)|recent|saved|open|all|your|my)\s+(?:documents?|articles?|pages?|readings?|videos?|items?|files?)|阅读历史|观看历史|浏览记录|最近(?:阅读|打开|查看)(?:的)?(?:文章|文档|文件|页面)?|收藏(?:的)?(?:文章|文档|页面|文件))$/iu;
const accountState = /\b(?:your|account|subscription|trial|license|billing|payment|session)\b.*\b(?:usage|allowance|quota|limit|remaining|approaching|expir(?:e[sd]?|ing)|required|full|exceeded|suspended|locked)\b|(?:您的|你的|账号|账户|套餐|订阅|试用|账单|用量).*(?:剩余|限额|额度|接近|超出|到期|已满|已锁定|需要验证)/iu;
const accountAction = /^(?:please\s+)?(?:upgrade|renew|subscribe|sign in|log in|verify|activate|manage|change|update|choose|select|add|buy|purchase|retry)\b.*\b(?:your|account|plan|subscription|payment|billing|settings|access|storage|credits)\b|^(?:请)?(?:升级|续订|续费|登录|登入|订阅|验证|激活|管理|更改|选择|购买).*(?:账户|账号|套餐|订阅|付款|账单|设置|权限|存储|额度)/iu;
const serviceState = /\b(?:files?|documents?|backup|sync|connection|network|device|uploads?|downloads?)\b.*\b(?:waiting|pending|failed|unavailable|offline|interrupted|paused|disconnected)\b|(?:文件|文档|备份|同步|网络|连接|设备|上传|下载).*(?:等待|失败|暂停|不可用|离线|中断|未完成|待处理|断开)/iu;
const serviceAction = /^(?:(?:please|to continue|to proceed)[,\s]+)?(?:check|retry|reconnect|restart|resume|enable|open|review)\b.*\b(?:network|connection|settings|device|backup|sync|upload|download)\b|^(?:如需[^，。]{1,16}[，,]\s*)?(?:请)?(?:先)?(?:检查|重试|连接|重新连接|重启|恢复|打开|启用|查看).*(?:网络|连接|设置|设备|备份|同步|上传|下载)/iu;

export function blockedMaterialSurface(input?:WindowText,rawLayout?:WindowText):boolean {
  if (!input) return false;
  const layout=unclippedText(input),{boxes,width,height}=layout;
  const identity=rawLayout ?? input;
  for (const heading of boxes) {
    if (heading.interior || heading.y<height*.08 || heading.y>height*.60 || sentenceEnd.test(heading.text)) continue;
    const rows=boxes.filter(box=>box!==heading && !box.interior && box.y>heading.y+heading.height*.6 &&
      box.y<height*.88 && Math.abs(box.x-heading.x)<width*.10 && sentenceEnd.test(box.text) &&
      !fileSourceBox(box,identity) && !isPrivateVisibleText(box.text));
    if (rows.length<2 || heading.height<Math.min(...rows.map(box=>box.height))*1.12) continue;
    const collection=collectionRole.test(heading.text.trim()) && rows.every((box,i)=>
      i===0 || box.y-rows[i-1].y>Math.max(box.height,rows[i-1].height)*1.6);
    const state=(box:Box)=>accountState.test(box.text) || serviceState.test(box.text);
    const action=(box:Box)=>accountAction.test(box.text) || serviceAction.test(box.text);
    const notice=rows.some(state) && rows.some(action) && rows.every(box=>state(box) || action(box));
    if (collection || notice) return true;
  }
  return false;
}

const contentLine = (box:Box) => hasBodyQuote(box.text,180) && !isPrivateVisibleText(box.text) &&
  !interfaceLabel(box.text) && !messageControl.test(box.text) && !assistantSpeaker.test(box.text) && !chatBoundary.test(box.text) &&
  !clippedLabel.test(box.text) && !/^(?:[>“"「『]|https?:|[\w.-]+\.(?:png|jpe?g|webp|svg|pdf)(?:$|\s))/iu.test(box.text);

/** A scrolled conversation can lose every speaker label. Require a coherent
 * main-pane paragraph run, not the density of the sidebar or input composer. */
export function croppedChatMaterial(input?:WindowText,crop?:CropGeometry):CroppedMaterial|undefined {
  if (!input || hasPrivateMaterialText(input)) return;
  if (isMaterialEdgeCrop(crop)) return;
  const layout = permittedConversationLayout(unclippedText(input),input).layout, {boxes,width,height} = layout;
  if (boxes.some(box=>chineseSection.test(headingText(box.text)) || englishSection.test(headingText(box.text)))) return;
  const historyMarkers=boxes.filter(box=>historySourceHeading.test(box.text.trim()));
  const historyRight=Math.max(0,...historyMarkers.map(box=>box.x+(box.width ?? 0)));
  const body = boxes.filter(box=>contentLine(box) && box.x >= width*(crop ? .015 : .06) &&
    (!historyMarkers.length || box.x>historyRight+width*.045) &&
    (!crop || (crop.x+box.x/width*crop.width>=crop.windowWidth*.22 &&
      crop.y+box.y/height*crop.height<crop.windowHeight*.86)) && box.x+(box.width ?? 0) < width*.96 &&
    (box.width ?? 0) >= Math.min(240,width*.34) && box.y > height*.07 && box.y < height*.78);
  const groups:Box[][] = [];
  for (const box of body) {
    const prior = groups.at(-1), last = prior?.at(-1);
    const connected = last && Math.abs(box.x-last.x) < width*.045 &&
      box.height >= last.height*.72 && box.height <= last.height*1.38 &&
      box.y-last.y > Math.min(box.height,last.height)*.55 && box.y-last.y < Math.max(48,last.height*3) &&
      !boxes.some(other=>other.y>last.y && other.y<box.y &&
        Math.abs(other.x-box.x)<width*.12 && (chatBoundary.test(other.text) || assistantSpeaker.test(other.text) || messageControl.test(other.text)));
    if (connected) prior!.push(box); else groups.push([box]);
  }
  const headingsFor = (first:Box) => boxes.filter(box=>box.y < first.y && first.y-box.y < Math.max(80,first.height*4) &&
    Math.abs(box.x-first.x)<width*.045 && box.height >= first.height*1.15 &&
    !interfaceLabel(box.text) && !messageControl.test(box.text) && !isPrivateVisibleText(box.text) &&
    !assistantSpeaker.test(box.text) && !chatBoundary.test(box.text) && !clippedLabel.test(box.text) && !sentenceEnd.test(box.text));
  const runs = groups.filter(group=>group.length >= 2 && group[0].y < height*.60 &&
    new Set(group.map(box=>headingText(box.text))).size === group.length && group.filter(box=>sentenceEnd.test(box.text)).length >= 2 &&
    group.reduce((n,box)=>n+box.text.length,0) >= 80 && (group.length >= 4 || headingsFor(group[0]).length === 1));
  // Two separate columns or turns are ambiguous even if each contains prose.
  if (runs.length !== 1) return;
  const run = runs[0], first = run[0];
  const boundary = boxes.find(box=>box.y > first.y && box.y < run.at(-1)!.y &&
    Math.abs(box.x-first.x)<width*.12 && (chatBoundary.test(box.text) || assistantSpeaker.test(box.text) || messageControl.test(box.text)));
  if (boundary) return;
  if (boxes.some(box=>messageControl.test(box.text) && Math.abs(box.x-first.x)<width*.12 &&
    box.y>first.y-first.height*3 && box.y<run.at(-1)!.y+Math.max(75,first.height*4))) return;
  const headings = headingsFor(first);
  const leadingTitle = !sentenceEnd.test(first.text) && first.text.length<=96 && run.length>=4 &&
    run.slice(1).filter(box=>sentenceEnd.test(box.text)).length>=2;
  if (!crop && first.x<width*.24 && !leadingTitle && (headings.length !== 1 || run.length < 3)) return;
  // A body row is evidence, never a document title merely because it is first.
  const topic = headings.length === 1 ? visibleTopicText(headings[0].text) : '';
  if (headings.length === 1 && !topic) return;
  const visibleLines = run.slice(0,4).map(box=>box.text.trim())
    .filter(line=>line.length<=160 && (!topic || evidenceTextKey(line)!==evidenceTextKey(topic)));
  if (visibleLines.length < 2) return;
  return {topic:topic ?? '',visibleLines,layout:'chat-body',...(!topic ? {topicFromBody:true as const} : {})};
}

const structuredApp = /^(?:Antigravity(?: IDE)?|Visual Studio Code|Code|Cursor|Preview|预览|預覽|Adobe Acrobat(?: Reader)?(?: DC)?|Skim|PDF Expert|Okular|Evince|Document Viewer)(?:\.exe)?$/iu;

export const supportsStructuredMaterialApp = (app?:string) => structuredApp.test(app ?? '');

/** Diagram text requires a repeated title/caption structure with independently
 * visible branch labels beside it. Lists, trees and one isolated label are insufficient. */
export function croppedStructuredMaterial(input?:WindowText,app?:string,crop?:CropGeometry):CroppedMaterial|undefined {
  if (!input || !structuredApp.test(app ?? '') || hasPrivateMaterialText(input) || isMaterialEdgeCrop(crop)) return;
  const {boxes,width,height} = unclippedText(input);
  const imageName = /^[\p{L}\p{N}][\p{L}\p{N} _().（）’'–—-]{2,130}\.(?:png|jpe?g|webp|svg)$/iu;
  const label = (box:Box) => box.text.length>=8 && box.text.length<=160 && !isPrivateVisibleText(box.text) &&
    !interfaceLabel(box.text) && !messageControl.test(box.text) && !clippedLabel.test(box.text) &&
    !imageName.test(box.text) && !/^(?:[>“"「『]|\S+\.(?:ts|js|py|json|md|txt)(?:$|\s))/iu.test(box.text) &&
    (/\p{Script=Han}{4}/u.test(box.text) || (box.text.match(/\p{L}+/gu) ?? []).length>=3);
  const nodes = boxes.filter(box=>label(box) && box.x>width*.015 && box.x+(box.width ?? 0)<width*.985 &&
    box.y>height*.08 && box.y<height*.94 && (box.width ?? 0)>width*.07);
  // Each leaf has its own caption directly below it, in its own column.
  const pairs = nodes.flatMap(title=>{
    const caption=nodes.find(box=>box!==title && box.y-title.y>title.height*.65 &&
      box.y-title.y<Math.max(title.height*2.4,height*.028) && Math.abs(box.x-title.x)<width*.025 &&
      (box.width ?? 0)>=width*.12 && contentLine(box));
    return caption ? [{title,caption}] : [];
  });
  const groups:typeof pairs[]=[];
  for (const pair of pairs) {
    const group=groups.find(group=>Math.abs(group[0].title.x-pair.title.x)<width*.035);
    if (group) group.push(pair); else groups.push([pair]);
  }
  const supported=groups.filter(group=>group.length>=2 &&
    new Set(group.flatMap(pair=>[headingText(pair.title.text),headingText(pair.caption.text)])).size>=4 &&
    Math.max(...group.map(pair=>pair.caption.y))-Math.min(...group.map(pair=>pair.title.y))>height*.17).flatMap(group=>{
      const left=group[0].title.x, right=Math.max(...group.map(pair=>pair.caption.x+(pair.caption.width ?? 0)));
      const top=Math.min(...group.map(pair=>pair.title.y)), bottom=Math.max(...group.map(pair=>pair.caption.y));
      const branch=nodes.filter(box=>box.y>=top && box.y<=bottom &&
        ((box.x>right+width*.025 && box.x-right<width*.32) ||
          (box.x+(box.width ?? 0)<left-width*.025 && left-box.x-(box.width ?? 0)<width*.32)));
      return branch.length>=2 && Math.max(...branch.map(box=>box.y))-Math.min(...branch.map(box=>box.y))>height*.09
        ? [{group,branch}] : [];
    });
  if (!supported.length) return;
  const chosen=supported[0];
  if (boxes.some(box=>box.y>height*.08 && box.x>width*.20 &&
    (assistantSpeaker.test(box.text) || chatBoundary.test(box.text) || messageControl.test(box.text)))) return;
  const preferred=chosen.branch.toSorted((a,b)=>b.height-a.height || a.y-b.y)[0];
  // Tabs and attachment names can remain visible after another item is opened.
  // Only the corroborated canvas hierarchy supplies this neutral topic.
  const topic=visibleTopicText(preferred.text);
  const left=chosen.group[0].title.x, top=chosen.group[0].title.y, bottom=chosen.group.at(-1)!.caption.y;
  const named=nodes.filter(box=>Math.abs(box.x-left)<width*.035 && box.y>=top && box.y<=bottom &&
    /[A-Z][A-Za-z]{2,}/u.test(box.text) && !chosen.group.some(pair=>pair.caption===box));
  // Keep a sample of actual labels as well as a caption; no text is reconstructed.
  const namedPhrase=named.toSorted((a,b)=>{
    const words=(box:Box)=>Math.max(0,...[...box.text.matchAll(/(?:[A-Z][a-z]+(?:[ -]+|$)){2,}/gu)].map(m=>m[0].trim().split(/[ -]+/u).length));
    return words(b)-words(a) || a.y-b.y;
  })[0];
  const entityScore=(box:Box)=>Math.max(0,...[...box.text.matchAll(/\b(?:[A-Z]{2,}[a-z]{2,}|[A-Z][a-z]+(?:[A-Z][a-z]+)+)\b/gu)]
    .map(match=>(match[0].match(/^[A-Z]+/u)?.[0].length ?? 0)));
  const compoundName=named.filter(box=>box!==namedPhrase && box!==chosen.group[0].title)
    .toSorted((a,b)=>entityScore(b)-entityScore(a) || Math.abs(b.y-top)-Math.abs(a.y-top))[0];
  const retained=[chosen.group[0].title,chosen.group[0].caption,...(namedPhrase ? [namedPhrase] : []),...(compoundName ? [compoundName] : [])]
    .filter((box,i,all)=>all.findIndex(other=>evidenceTextKey(other.text)===evidenceTextKey(box.text))===i)
    .toSorted((a,b)=>a.y-b.y || a.x-b.x);
  const visibleLines=retained.map(box=>box.text).filter(line=>evidenceTextKey(line)!==evidenceTextKey(topic)).slice(0,4);
  if (!topic || visibleLines.length<2) return;
  return {topic,visibleLines,layout:'structured-material'};
}

const chineseSection = /^(?:(?:润色|修改|调整|整理|翻译)(?:后)?的?)?(?:中文|汉语)(?:原文|译文|翻译|润色稿|版(?:本)?|草稿|文稿)?$|^chinese(?: (?:original|version|draft|translation))?$/iu;
const englishSection = /^(?:(?:润色|修改|调整|整理|翻译)(?:后)?的?)?(?:英文|英语)(?:原文|译文|翻译|润色稿|版(?:本)?|草稿|文稿)?$|^english(?: (?:original|version|draft|translation))?$/iu;

/** Two complete language sections can identify displayed work without a speaker label.
 * They provide no evidence about who wrote it or whether a reply was sent. */
export function croppedBilingualDraft(layout?:WindowText) {
  if (!layout) return;
  layout=permittedConversationLayout(layout).layout;
  const headings = layout.boxes.filter(box=>chineseSection.test(headingText(box.text)) || englishSection.test(headingText(box.text)));
  if (headings.length !== 2) return;
  const [first,second] = headings;
  if (chineseSection.test(headingText(first.text)) === chineseSection.test(headingText(second.text)) ||
      Math.abs(first.x-second.x) > Math.max(first.height*1.5,layout.width*.04) ||
      layout.boxes.some(box=>box.y>first.y && box.y<second.y && (assistantSpeaker.test(box.text) || chatBoundary.test(box.text)))) return;
  const nextTurn = layout.boxes.find(box=>box.y > second.y && (assistantSpeaker.test(box.text) || chatBoundary.test(box.text)));
  for (const heading of headings) {
    const chinese = chineseSection.test(headingText(heading.text));
    const until = heading === first ? second.y : nextTurn?.y ?? Infinity;
    const body = bodyBelowHeading(heading,layout).filter(box=>box.y < until &&
      (box.width ?? 0) >= Math.min(190,layout.width*.22) && hasBodyQuote(box.text) &&
      (chinese ? (box.text.match(/\p{Script=Han}/gu)?.length ?? 0) >= 8 :
        !/\p{Script=Han}/u.test(box.text) && (box.text.match(/[A-Za-z]+/gu)?.length ?? 0) >= 5));
    if (new Set(body.map(box=>box.text.trim())).size < 2 || !body.some(box=>/[.!?。！？]/u.test(box.text))) return;
  }
  return {title:'中英对照文稿',summary:'查看中英对照文稿，屏幕显示「' + first.text.trim() + '」和「' + second.text.trim() + '」两段正文。'};
}

/** A model may propose what to look for. Only an independently recognized part of this very crop can support it. */
export function corroboratedCropTopic(result:{taskLabel?:string; workLine?:string; bodyQuote?:string; surfaceKind?:string}, lines:string[], layout?:WindowText) {
  const heading = result.taskLabel?.trim();
  if (!heading || clippedLabel.test(heading) || isPrivateVisibleText(heading) || interfaceLabel(heading)) return;
  const key = headingText(heading);
  const headingRow = lines.findIndex(line=>headingText(line) === key);
  if (headingRow < 0) return;
  const quotes = [...new Set([result.workLine,result.bodyQuote].filter((line):line is string =>
    typeof line === 'string' && line.trim().length >= 4 && !interfaceLabel(line)))];
  const bodies = layout ? layout.boxes.filter(box=>headingText(box.text) === key)
    .map(box=>bodyBelowHeading(box,layout).map(body=>body.text.trim())) : [lines.slice(headingRow+1)];
  // A tab can repeat the actual page title. Only its occurrence above the quoted body can qualify.
  const supported = bodies.filter(lines=>quotes.some(quote=>appearsInCrop(quote,lines)));
  if (supported.length !== 1) return;
  const body = supported[0];
  if (utilityLink.test(heading) && (!layout || body.filter(line=>hasBodyQuote(line)).length < 2 ||
    !body.some(line=>hasBodyQuote(line) && /[.!?。！？]$/u.test(line)))) return;
  if (quotes.some(isPrivateVisibleText)) return;
  // Read the corroborating lines in the order they appeared. With a generic heading, a later
  // fragment such as “document issued for entry…” can otherwise displace “Vietnamese visa”.
  const ordered = [...new Set(body.flatMap(line => quotes.filter(quote=>headingText(quote) !== key && appearsInCrop(quote,[line]))))];
  if (!ordered.length) return;
  const reading = ['reading','paper','explanation'].includes(result.surfaceKind ?? '');
  const hasBody = ordered.some(quote=>hasBodyQuote(quote));
  if (!reading && !['other','work','code'].includes(result.surfaceKind ?? '')) return;
  if (!hasBody && (!reading || visibleTopicText(heading))) return;
  const excerpt = ordered.join(' · ').slice(0,320);
  const title = visibleTopicText(heading,excerpt);
  if (!title || interfaceLabel(title)) return;
  return {title,excerpt,canMatchLearning:reading && !!visibleTopicText(heading) && hasBody};
}


/** Retain a public article's actual body only when two independent OCR sentences
 * corroborate the proposed extraction in one document column. */
export function croppedArticleMaterial(result:{taskLabel?:string;workLine?:string;bodyQuote?:string;surfaceKind?:string},
  lines:string[],input?:WindowText,app?:string,crop?:CropGeometry):CroppedMaterial|undefined {
  if (!input || !paperBrowser(app) || !['paper','reading'].includes(result.surfaceKind ?? '') ||
      isMaterialEdgeCrop(crop) || hasPrivateMaterialText(input)) return;
  const layout=unclippedText(input),{boxes,width,height}=layout;
  const excluded=/^(?:search results(?: for .*)?|about [\d,.]+ results|sign in(?: to .*)?|log in(?: to .*)?|login|create an account|account settings|搜索结果(?:[：:].*)?|登录|注册|账户设置)[ .…:：]*$/iu;
  if (boxes.some(box=>excluded.test(box.text) || messageControl.test(box.text) || assistantSpeaker.test(box.text) || chatBoundary.test(box.text))) return;
  const seen=corroboratedCropTopic(result,lines,layout);
  if (!seen || !visibleTopicText(result.taskLabel ?? '')) return;
  const headings=boxes.filter(box=>headingText(box.text)===headingText(result.taskLabel ?? '') &&
    box.y>height*.08 && box.y<height*.60 && box.x>width*.06 && box.x<width*.75);
  const candidates=headings.flatMap(heading=>{
    const body=bodyBelowHeading(heading,layout).filter(box=>contentLine(box) && box.text.length<=160 && sentenceEnd.test(box.text) &&
      (box.width ?? 0)>=Math.min(240,width*.30) && heading.height>=box.height*1.25 &&
      [result.workLine,result.bodyQuote].some(quote=>appearsInCrop(quote,[box.text])));
    const unique=body.filter((box,i,all)=>all.findIndex(other=>evidenceTextKey(other.text)===evidenceTextKey(box.text))===i);
    if (unique.length<2 || unique.reduce((sum,box)=>sum+box.text.length,0)<80 ||
        ![result.workLine,result.bodyQuote].every(quote=>appearsInCrop(quote,unique.map(box=>box.text))) ||
        evidenceTextKey(result.workLine ?? '')===evidenceTextKey(result.bodyQuote ?? '')) return [];
    const last=unique.at(-1)!;
    if (boxes.some(box=>box!==heading && box.y>heading.y && box.y<last.y && box.height>=heading.height*.9 &&
      Math.abs(box.x-heading.x)<width*.20)) return [];
    return [{topic:seen.title,visibleLines:unique.slice(0,4).map(box=>box.text),layout:'article-body' as const}];
  });
  return candidates.length===1 ? candidates[0] : undefined;
}


/** A neutral sighting needs no application identity or model-written title.
 * Require one prominent heading and two independent, complete sentences from
 * the same exposed body column. This attests pixels, never a document owner,
 * authorship, completion, or a user action. */
export function croppedPublicProse(input?:WindowText,crop?:CropGeometry,rawLayout?:WindowText):CroppedMaterial|undefined {
  if (!input || isMaterialEdgeCrop(crop) || hasPrivateMaterialText(input) || hasPrivateMaterialText(rawLayout) ||
      blockedMaterialSurface(input,rawLayout)) return;
  const identity=rawLayout ?? input;
  // A list/composer may contain perfectly readable prose. Its provenance wins
  // over typography; do not promote those rows into a material or work goal.
  if (identity.boxes.some(box=>historySourceHeading.test(box.text.trim()) || draftHeading.test(box.text.trim()) ||
      userTurnHeading.test(box.text.trim()) || tabSurfaceSearch.test(box.text.trim()) || tabSurfaceAction.test(box.text.trim()) ||
      messageControl.test(box.text.trim()) || menuStrip.test(box.text.trim()))) return;
  const layout=unclippedText(input),{boxes,width,height}=layout;
  if (competingPreviewTop(layout)!==undefined) return;
  const sentence=(box:Box)=>box.text.length<=160 && sentenceEnd.test(box.text) &&
    (hasBodyQuote(box.text,160) || (box.text.match(/\p{Script=Han}/gu) ?? []).length>=8) &&
    !isPrivateVisibleText(box.text) && !interfaceLabel(box.text) && !clippedLabel.test(box.text) &&
    !fileSourceBox(box,identity) && !/^(?:[>“"「『]|https?:)/iu.test(box.text);
  const candidates=boxes.flatMap(heading=>{
    const topic=visibleTopicText(heading.text);
    // A readable column can begin close to a large viewport's left edge.
    // Require typographic padding rather than a percentage of the whole
    // window; clipping, column coherence and source provenance remain checked.
    const padding=Math.max(8,Math.min(24,heading.height*.5));
    if (heading.interior || !topic || topic.length>96 || clippedLabel.test(topic) || sentenceEnd.test(heading.text) ||
        interfaceLabel(heading.text) || assistantSpeaker.test(heading.text) || fileSourceBox(heading,identity) ||
        heading.y<height*.12 || heading.y>height*.60 || heading.x<padding || heading.x>width*.65) return [];
    const body=boxes.filter(box=>!box.interior && box.y>heading.y+heading.height*.6 &&
      box.y<height*.88 && box.y-heading.y<height*.50 && sentence(box) &&
      (box.width ?? 0)>=width*.20 && box.x+(box.width ?? 0)<width*.97 &&
      Math.abs(box.x-heading.x)<width*.08 &&
      !boxes.some(other=>other!==heading && !other.interior && other.y>heading.y+heading.height && other.y<box.y &&
        other.height>heading.height*1.12 && Math.abs(other.x-heading.x)<width*.10));
    if (body.length<2 || new Set(body.map(box=>evidenceTextKey(box.text))).size!==body.length ||
        heading.height<Math.min(...body.map(box=>box.height))*1.12) return [];
    const first=body[0],last=body.at(-1)!;
    // A second card/project title between the quoted rows is a new item, not
    // evidence that those rows describe one material.
    if (boxes.some(box=>!body.includes(box) && box!==heading && box.y>first.y && box.y<last.y &&
        /\p{L}/u.test(box.text) && Math.abs(box.x-first.x)<width*.10)) return [];
    return [{topic,visibleLines:body.slice(0,4).map(box=>box.text.trim()),layout:'article-body' as const}];
  });
  return candidates.length===1 ? candidates[0] : undefined;
}

/** A separately attested document column may coexist with the review. Its
 * heading and both source passages must lie outside the review chrome span;
 * quoted titles inside review cards are not a second document surface. */
export function independentReviewMaterial(layout:WindowText|undefined,document:VisibleDocument|undefined) {
  if(!layout||!document?.passages||document.passages.length<2||hasPrivateMaterialText(layout))return;
  const markers=layout.boxes.filter(box=>reviewInterfaceSignals(box.text).size);
  if(!isReviewInterfaceSurface(markers.map(box=>box.text)))return;
  const left=Math.min(...markers.map(box=>box.x)),right=Math.max(...markers.map(box=>box.x+(box.width??0)));
  const titles=layout.boxes.filter(box=>box.text.trim()===document.title);
  if(titles.length!==1)return;
  const title=titles[0],onRight=title.x>right+layout.width*.025,onLeft=title.x+(title.width??0)<left-layout.width*.025;
  if(!onRight&&!onLeft)return;
  const column={...layout,boxes:layout.boxes.filter(box=>onRight?box.x>right:box.x+(box.width??0)<left)};
  const material=croppedPublicProse(column,undefined,column);
  if(!material||material.topic!==document.title||!document.passages.every(p=>material.visibleLines.includes(p)))return;
  return material;
}

/** Mixed visible surfaces have no application/author identity. Admit only a
 * central material paragraph already proved by the ordinary layout/privacy
 * gates, with whole sentences agreed by both full-image OCR reads. */
export function visibleDesktopMaterial(input?:WindowText,crop?:CropGeometry,rawLayout?:WindowText):string[]|undefined {
  if(!input||!rawLayout||isReviewInterfaceSurface(rawLayout.boxes.map(box=>box.text))||!validCropGeometry(crop)||hasPrivateMaterialText(input)||hasPrivateMaterialText(rawLayout)||
      input.width!==rawLayout.width||input.height!==rawLayout.height||blockedMaterialSurface(input,rawLayout))return;
  const protectedRole=/^(?:protected content|content protected|screen locked|secure input|受保护(?:的)?(?:内容|窗口)|屏幕已?锁定|安全输入|身份验证)$/iu;
  if(rawLayout.boxes.some(box=>historySourceHeading.test(box.text.trim())||draftHeading.test(box.text.trim())||
      userTurnHeading.test(box.text.trim())||inputFieldHeading.test(box.text.trim())||messageControl.test(box.text.trim())||
      tabSurfaceSearch.test(box.text.trim())||tabSurfaceAction.test(box.text.trim())||interfaceLabel(box.text.trim())||
      protectedRole.test(box.text.trim())))return;
  const material=croppedPublicProse(input,crop,rawLayout)??croppedChatMaterial(input,crop);
  if(!material)return;
  const lines=material.visibleLines.filter(line=>sentenceEnd.test(line)&&!/[\p{Cc}\p{Zl}\p{Zp}]/u.test(line)&&
    ((line.match(/\p{Script=Han}/gu)??[]).length>=10||(line.match(/[A-Za-z]{2,}/gu)??[]).length>=6));
  if(lines.length<2||lines.length>4||new Set(lines.map(evidenceTextKey)).size!==lines.length)return;
  for(const line of lines) {
    const matches=input.boxes.filter(box=>box.text.trim()===line&&!box.interior&&!box.interfaceOnly);
    if(matches.length!==1)return;
    const box=matches[0],width=box.width??0,margin=Math.max(3,box.height*.3);
    const left=crop.x+box.x/input.width*crop.width,right=crop.x+(box.x+width)/input.width*crop.width;
    const top=crop.y+(box.y-box.height/2)/input.height*crop.height,bottom=crop.y+(box.y+box.height/2)/input.height*crop.height;
    if(![box.x,box.y,width,box.height].every(Number.isFinite)||box.height<10||width<=0||
        box.x<=margin||box.x+width>=input.width-margin||box.y-box.height/2<=margin||box.y+box.height/2>=input.height-margin||
        left<crop.windowWidth*.18||right>crop.windowWidth*.96||right-left<crop.windowWidth*.22||
        top<crop.windowHeight*.10||bottom>crop.windowHeight*.86)return;
    if(!rawLayout.boxes.some(other=>!other.interior&&!other.interfaceOnly&&other.text.trim()===line&&
        Math.abs(other.x-box.x)<=margin&&Math.abs(other.y-box.y)<=margin&&
        Math.abs((other.width??0)-width)<=Math.max(8,width*.03)&&Math.abs(other.height-box.height)<=margin))return;
  }
  return lines;
}

/** Browser conversation identity is a same-frame UI fact, never inferred from a
 * course name, attachment, user prompt or mathematical term. */
function conversationBody(input?:WindowText,app?:string,crop?:CropGeometry,rawLayout?:WindowText):{safe:WindowText;identity:WindowText;restricted:boolean}|undefined {
  const native=isNativeConversationApp(app);
  if (!input || (!native && !paperBrowser(app)) || isMaterialEdgeCrop(crop) || hasPrivateMaterialText(input) || hasPrivateMaterialText(rawLayout)) return;
  const {width,height}=input;
  const identity=rawLayout ?? input;
  const brand=/^(?:Google\s+)?(Gemini|ChatGPT|Claude|Copilot)(?:\s+(?:Neon|Advanced|Pro|Flash|Plus|Team|Sonnet|Opus|Haiku|[\d.]+|[v⌄∨▼])(?:\s+.*)?)?$/iu;
  const brandText=(text:string)=>text.trim().replace(/^[<‹〈←く]\s*/u,'');
  const header=identity.boxes.find(box=>box.y<height*.20 && brand.test(brandText(box.text)));
  if (!header && !native) return;
  const provider=header ? brand.exec(brandText(header.text))![1].toLowerCase() : (app ?? '').toLowerCase();
  const composer=identity.boxes.find(box=>box.y>height*.68 && messageControl.test(box.text.trim()) &&
    new RegExp(provider,'iu').test(box.text));
  const hosts:Record<string,string[]>={gemini:['gemini.google.com'],chatgpt:['chatgpt.com','chat.openai.com'],
    claude:['claude.ai'],copilot:['copilot.microsoft.com']};
  const address=identity.boxes.find(box=>publicAddressBox(box,identity) && hosts[provider]?.some(host=>
    new RegExp('^(?:[-—–·]+\\s*)?(?:https?://)?'+host.replace(/\./gu,'\\.')+'(?:[/?#]|$)','iu').test(box.text.trim())));
  if (!native && !composer && !address) return;
  const cutoff=composer ? composer.y-Math.max(height*.18,composer.height*5) : height*.78;
  const safe=unclippedText({...input,boxes:input.boxes.filter(box=>box!==header && box!==address && box!==composer &&
    box.y>(header ? header.y+header.height : 0) && box.y<cutoff)});
  const filtered=permittedConversationLayout(safe,identity);
  return {safe:filtered.layout,identity,restricted:filtered.restricted};
}

export function guardedConversationContent(input?:WindowText,app?:string,crop?:CropGeometry,rawLayout?:WindowText) {
  const body=conversationBody(input,app,crop,rawLayout);
  return body ? {layout:body.safe,restricted:body.restricted} : undefined;
}

/** Readable formula quotations need their own source column and nearby prose.
 * Never assemble OCR fragments into a formula or infer its missing right side.
 * This path precedes prose-only readers so introductory rows cannot displace
 * the independently readable relation that they introduce. */
export function croppedConversationMathMaterial(input?:WindowText,app?:string,crop?:CropGeometry,rawLayout?:WindowText):CroppedMaterial|undefined {
  const authorized=conversationBody(input,app,crop,rawLayout);
  if (!authorized || blockedMaterialSurface(input,rawLayout)) return;
  const {safe,identity}=authorized,{width,height}=safe;
  if (safe.boxes.some(box=>chineseSection.test(headingText(box.text)) || englishSection.test(headingText(box.text)))) return;
  const boxes=safe.boxes.filter(box=>!box.interior && box.y>height*.12 && box.y<height*.76 &&
    box.x>width*.06 && box.x+(box.width ?? 0)<width*.96 && !fileSourceBox(box,identity) &&
    !isPrivateVisibleText(box.text) && !interfaceLabel(box.text) && !messageControl.test(box.text) &&
    !assistantSpeaker.test(box.text) && !chatBoundary.test(box.text));
  const trusted=(box:Box)=>!!(crop && crop.x+box.x/width*crop.width>=crop.windowWidth*.22 &&
    crop.y+(box.y+box.height/2)/height*crop.height<crop.windowHeight*.76) ||
    safe.boxes.some(marker=>assistantSpeaker.test(marker.text) && box.y>marker.y+marker.height*.5 && Math.abs(box.x-marker.x)<width*.10) ||
    identity.boxes.some(marker=>inputFieldHeading.test(marker.text) && marker.y>height*.68 &&
      box.y+box.height/2<marker.y-height*.12 && Math.abs(box.x-marker.x)<width*.10);
  const codeSurface=/^(?:```|(?:copy|run|edit)\s+code|复制代码|运行代码|python|javascript|typescript|bash|shell|sql|c\+\+|rust)(?:\s|$)/iu;
  const formulas=boxes.filter(box=>trusted(box) && visibleMathRelation(box.text)!==undefined &&
    !identity.boxes.some(marker=>codeSurface.test(marker.text.trim()) && marker.y<box.y &&
      box.y-marker.y<height*.30 && Math.abs(marker.x-box.x)<width*.15));
  if (!formulas.length) return;
  const prose=boxes.filter(box=>trusted(box) && box.text.length<=160 && !clippedLabel.test(box.text) && !visibleMathRelation(box.text) &&
    ((box.text.match(/\p{Script=Han}/gu) ?? []).length>=8 || (box.text.match(/[A-Za-z]{2,}/gu) ?? []).length>=5));
  const candidates=formulas.flatMap(formula=>{
    const contexts=prose.filter(box=>Math.abs(box.y-formula.y)<height*.26 &&
      (Math.abs(box.x-formula.x)<width*.10 ||
        Math.min(box.x+(box.width ?? 0),formula.x+(formula.width ?? 0))-Math.max(box.x,formula.x)>
          Math.min(box.width ?? 0,formula.width ?? 0)*.5));
    return contexts.length ? [{formula,contexts}] : [];
  });
  if (!candidates.length) return;
  const first=candidates[0].formula;
  // Two competing columns do not form one readable material.
  if (candidates.some(({formula})=>Math.abs(formula.x-first.x)>width*.12)) return;
  const selectedFormulas=candidates.slice(0,2).map(row=>row.formula);
  const contexts=[...new Set(candidates.slice(0,2).flatMap(row=>row.contexts))]
    .sort((a,b)=>Math.min(...selectedFormulas.map(f=>Math.abs(f.y-a.y)))-Math.min(...selectedFormulas.map(f=>Math.abs(f.y-b.y))))
    .slice(0,4-selectedFormulas.length);
  const visibleLines=[...contexts,...selectedFormulas].sort((a,b)=>a.y-b.y || a.x-b.x).map(box=>box.text.trim());
  if (new Set(visibleLines.map(evidenceTextKey)).size!==visibleLines.length) return;
  const cue=visibleMathRelation(first.text)!;
  return {topic:'',topicFromBody:true,layout:'conversation-material',visibleLines,...(cue.length<=48 ? {screenCue:cue} : {})};
}

export function croppedWebConversationMaterial(input?:WindowText,app?:string,crop?:CropGeometry,rawLayout?:WindowText):CroppedMaterial|undefined {
  const authorized=conversationBody(input,app,crop,rawLayout);
  if (!authorized) return;
  const {safe,identity}=authorized,{width,height}=safe;
  if (safe.boxes.some(box=>chineseSection.test(headingText(box.text)) || englishSection.test(headingText(box.text)))) return;
  const independent=weakConversationSentences(input,app,crop,rawLayout);
  const repeated=independent && recurringConversationTopic(independent);
  if (repeated) return {topic:repeated,topicFromBody:true,visibleLines:independent!,layout:'conversation-material'};
  const prose=croppedChatMaterial(safe,crop);
  if (prose) return prose;
  // Complete visible prose and mutually confirmed interior clauses can support
  // the same material. Keep each clause's original row identity when filtering.
  const clauses=safe.boxes.filter(box=>(box.interior || (contentLine(box) && sentenceEnd.test(box.text))) &&
    box.text.length>=8 && box.text.length<=160 && !fileSourceBox(box,identity) &&
    !isPrivateVisibleText(box.text) && !interfaceLabel(box.text) && !messageControl.test(box.text) &&
    box.x>width*.08 && box.x+(box.width ?? 0)<width-4);
  if (clauses.length>=3 && clauses.reduce((sum,box)=>sum+(box.text.match(/\p{Script=Han}/gu) ?? []).length,0)>=28 &&
      clauses.at(-1)!.y-clauses[0].y>height*.15 &&
      new Set(clauses.map(box=>evidenceTextKey(box.text))).size>=3) {
    const visibleLines=clauses.filter((box,i,all)=>all.findIndex(other=>evidenceTextKey(other.text)===evidenceTextKey(box.text))===i).slice(0,4).map(box=>box.text);
    return {topic:'',visibleLines,layout:'conversation-material',topicFromBody:true};
  }
  // Formula/proof layouts use indented premises and widely spaced fractions;
  // sentence punctuation and uniform English paragraph geometry do not apply.
  const boxes=safe.boxes;
  const body=boxes.filter(box=>box.text.length>=12 && box.text.length<=160 && !fileSourceBox(box,identity) && !isPrivateVisibleText(box.text) &&
    !interfaceLabel(box.text) && !messageControl.test(box.text) && !clippedLabel.test(box.text) &&
    !/\.(?:pdf|pptx?|docx?|png|jpe?g|txt)$/iu.test(box.text) && box.x>width*.08 &&
    box.x+(box.width ?? 0)<width-2 && (box.width ?? 0)>width*.25 &&
    ((box.text.match(/\p{Script=Han}/gu) ?? []).length>=6 ||
      ((box.text.match(/\p{Script=Han}/gu) ?? []).length>=4 && /[=∑∫√≤≥∈±]/u.test(box.text)) ||
      (box.text.match(/\p{L}{2,}/gu) ?? []).length>=5));
  if (body.length<3 || body.reduce((sum,box)=>sum+box.text.length,0)<45) return;
  const proof=/\b(?:theorem|lemma|definition|proof|corollary|proposition|derivation)\b|定理|引理|定义|证明|推导|命题|推论/iu;
  const expressions=boxes.filter(box=>/\p{L}|\p{N}/u.test(box.text) && /[=∑∫√≤≥∈±−/]|\w\s*-\s*\w/u.test(box.text));
  if (body.filter(box=>proof.test(box.text)).length<2 || expressions.length<2) return;
  const first=body[0],last=body.at(-1)!;
  if (last.y-first.y<height*.15 || body.some(box=>Math.min(box.x+(box.width ?? 0),first.x+(first.width ?? 0))-Math.max(box.x,first.x)<width*.15)) return;
  const visibleLines=body.map(box=>box.text.trim()).filter((line,i,all)=>
    all.findIndex(other=>evidenceTextKey(other)===evidenceTextKey(line))===i).slice(0,4);
  if (visibleLines.length<2) return;
  return {topic:'',visibleLines,layout:'conversation-material',topicFromBody:true};
}


/** Coalesce independently readable facts in a verified conversation body. Formal
 * notation is retained as visible text, never evaluated or completed. */
export function coalescedConversationMaterial(input?:WindowText,app?:string,crop?:CropGeometry,rawLayout?:WindowText,
  proposals?:unknown):CroppedMaterial|undefined {
  const authorized=conversationBody(input,app,crop,rawLayout);
  if (!authorized) return;
  const {safe,identity}=authorized,{width,height}=safe;
  if (safe.boxes.some(box=>chineseSection.test(headingText(box.text)) || englishSection.test(headingText(box.text)))) return;
  const boxes=safe.boxes.filter(box=>box.text.length>=4 && box.text.length<=240 && !fileSourceBox(box,identity) &&
    !interfaceLabel(box.text) && !messageControl.test(box.text) && !assistantSpeaker.test(box.text) && !chatBoundary.test(box.text) && !isPrivateVisibleText(box.text) &&
    box.x>width*.06 && box.x+(box.width ?? 0)<width-3);
  const proposed=Array.isArray(proposals)?proposals.flatMap(value=>typeof value==='string' ? value.split(/\r?\n|\s+·\s+|[;；。]/u) : [])
    .map(value=>value.trim()).filter(value=>value.length>=4 && value.length<=96 && !isPrivateVisibleText(value)):undefined;
  const selected=boxes.flatMap((box,source)=>proposed ? proposed.flatMap(quote=>{
    const index=box.text.indexOf(quote);
    return index>=0 ? [{...box,text:box.text.slice(index,index+quote.length),source}] : [];
  }) : box.text.length<=160 ? [{...box,source}] : []);
  const unique=selected.filter((box,i,all)=>all.findIndex(other=>evidenceTextKey(other.text)===evidenceTextKey(box.text))===i);
  const prose=(box:Box)=>(box.text.match(/\p{Script=Han}/gu) ?? []).length>=4 ||
    ((box.text.match(/[A-Za-z]{2,}/gu) ?? []).length>=2 && (box.text.match(/[A-Za-z]/gu) ?? []).length>=8);
  const notation=(box:Box)=>/[=∑∫√≤≥∈±−/]/u.test(box.text) &&
    (box.text.match(/[\p{L}\p{N}]/gu) ?? []).length>=3;
  const numeric=(box:Box)=>/^[\d.,+−%()\[\] :/\-]+$/u.test(box.text) && /\d/u.test(box.text);
  const strongProse=(box:Box)=>(box.text.match(/\p{Script=Han}/gu) ?? []).length>=8 ||
    (box.text.match(/[A-Za-z]{2,}/gu) ?? []).length>=4;
  const contexts=unique.filter(prose);
  const groups=contexts.flatMap(anchor=>{
    const column=unique.filter(box=>Math.min(box.x+(box.width ?? 0),anchor.x+(anchor.width ?? 0))-Math.max(box.x,anchor.x)>
      Math.min(box.width ?? 0,anchor.width ?? 0)*.35 || Math.abs(box.x-anchor.x)<width*.06);
    const context=column.filter(prose),formal=column.filter(notation),numbers=column.filter(numeric);
    const strong=context.filter(strongProse);
    const semanticBody=(context.length>=3 && strong.length>=2) || (formal.length>=1 && strong.length>=1);
    const grid=numbers.length>=3 && Math.max(...numbers.map(box=>box.x))-Math.min(...numbers.map(box=>box.x))>width*.08 &&
      Math.max(...numbers.map(box=>box.y))-Math.min(...numbers.map(box=>box.y))>height*.025;
    if (column.length<3 || context.length<2 || new Set(column.map(box=>box.source)).size<3 ||
      (formal.length<2 && !grid && !semanticBody && context.filter(box=>sentenceEnd.test(box.text)).length<2) ||
      column.reduce((sum,box)=>sum+evidenceTextKey(box.text).length,0)<28 ||
      Math.max(...column.map(box=>box.y))-Math.min(...column.map(box=>box.y))<height*.10) return [];
    return [{column,context}];
  });
  const groupsUnique=groups.filter((group,i,all)=>all.findIndex(other=>
    other.column.map(box=>box.source).join(',')===group.column.map(box=>box.source).join(','))===i);
  if (!groupsUnique.length) return;
  const first=groupsUnique[0];
  if (groupsUnique.some(group=>group.context.filter(box=>first.context.some(other=>other.source===box.source)).length<2)) return;
  const sources=new Set(groupsUnique.flatMap(group=>group.column.map(box=>box.source)));
  const column=unique.filter(box=>sources.has(box.source));
  const visibleLines=column.slice(0,4).map(box=>box.text);
  if (visibleLines.length<2) return;
  return {topic:'',visibleLines,layout:'conversation-material',topicFromBody:true};
}


/** Topic words must recur independently, not merely be two copied words from
 * unrelated rows. These exclusions are grammatical/page roles, never subjects. */
export function concreteConversationPhrase(text:string) {
  const phrase=text.trim();
  return phrase.length>=2 && phrase.length<=48 && /\p{L}/u.test(phrase) &&
    !/[.!?。！？;；\r\n=<>`{}]/u.test(phrase) && !isPrivateVisibleText(phrase) &&
    !/^(?:(?:the|this|that)\s+)?(?:results?|methods?|observations?|information|explanations?|examples?|evidence|analysis|systems?|process(?:es)?|conditions?|sections?|materials?|content|paragraphs?|questions?|answers?|replies|reply|screens?|frames?|areas?|regions?|locations?|positions?|可见内容|正文|片段|结果|方法|信息|说明|分析|材料|问题|回答|内容|区域|位置)$/iu.test(phrase) &&
    ((phrase.match(/\p{Script=Han}/gu) ?? []).length>=2 || (phrase.match(/[A-Za-z]{3,}/gu) ?? []).length>=2 || /^[A-Za-z]{7,}$/u.test(phrase) || /^[A-Z][A-Z0-9]{2,7}$/u.test(phrase));
}

export function topicPhraseInLine(phrase:string,source:string) {
  const text=phrase.normalize('NFKC').toLowerCase(),line=source.normalize('NFKC').toLowerCase(),index=line.indexOf(text);
  const boundaries=new Set([0,line.length,...[...new Intl.Segmenter('zh',{granularity:'word'}).segment(line)].flatMap(part=>[part.index,part.index+part.segment.length])]);
  return index>=0 && boundaries.has(index) && boundaries.has(index+text.length) && !(/[a-z0-9]/u.test(text[0]) && /[a-z0-9]/u.test(line[index-1] ?? '')) &&
    !(/[a-z0-9]/u.test(text.at(-1)!) && /[a-z0-9]/u.test(line[index+text.length] ?? ''));
}

/** An offline label is possible when exactly one concrete phrase is repeated
 * in independent complete sentences. Competing objects stay unnamed until a
 * supported local proposal resolves them; no sentence is reused as a title. */
export function recurringConversationTopic(lines:readonly string[]) {
  const complete=lines.filter(line=>sentenceEnd.test(line));
  if (complete.length<2) return;
  const candidates=new Map<string,string>();
  const add=(text:string)=>{
    const phrase=text.trim();
    if (!concreteConversationPhrase(phrase) || complete.filter(line=>topicPhraseInLine(phrase,line)).length<2 ||
        lines.some(line=>evidenceTextKey(line)===evidenceTextKey(phrase))) return;
    candidates.set(phrase.normalize('NFKC').toLowerCase(),phrase);
  };
  const functionWord=/^(?:a|an|the|this|that|these|those|it|its|is|are|was|were|can|could|will|would|may|might|of|to|for|with|from|before|after|and|or|as|at|by|in|on|through|when|which|while)$/iu;
  for (const line of complete) {
    const words=[...line.matchAll(/[A-Za-z]+(?:[-'][A-Za-z]+)*/gu)];
    for (let start=0;start<words.length;start++) for (let count=2;count<=5 && start+count<=words.length;count++) {
      const end=start+count-1;
      if (functionWord.test(words[start][0]) || functionWord.test(words[end][0])) continue;
      const phrase=line.slice(words[start].index!,words[end].index!+words[end][0].length);
      if (/^[A-Za-z '-]+$/u.test(phrase)) add(phrase);
    }
    for (const run of line.matchAll(/\p{Script=Han}{4,}/gu)) {
      for (let start=0;start<run[0].length;start++) for (let length=4;length<=Math.min(20,run[0].length-start);length++) {
        let phrase=run[0].slice(start,start+length);
        const predicate=/(?:描述|表示|指的是|可以|能够|需要|用于|通过|随着|会|随|是|在)/u.exec(phrase);
        if (predicate) {if(predicate.index<4) continue;phrase=phrase.slice(0,predicate.index);}
        if (/^(?:这个|这种|这些|我们|由于|所以|因此|其中|如果|但是|然后)|[的地得及和与或]$/u.test(phrase)) continue;
        add(phrase);
      }
    }
  }
  const choices=[...candidates.values()].filter(text=>![...candidates.values()].some(other=>other!==text &&
    other.normalize('NFKC').toLowerCase().includes(text.normalize('NFKC').toLowerCase())));
  return choices.length===1 ? choices[0] : undefined;
}

/** A short activity label may organize attested text; it cannot create evidence.
 * Every content phrase is copied from an explicitly cited row, with English
 * word boundaries. The saved source rows remain separate from the label. */
export function supportedConversationTopic(value:unknown,lines:readonly string[]) {
  if (!value || typeof value!=='object') return;
  const result=value as {parts?:unknown; evidence?:unknown};
  if (!Array.isArray(result.parts) || result.parts.length<1 || result.parts.length>3 ||
      !Array.isArray(result.evidence) || result.evidence.length<2 || result.evidence.length>4 ||
      new Set(result.evidence).size!==result.evidence.length ||
      !result.evidence.every(index=>Number.isInteger(index) && index>=1 && index<=lines.length)) return;
  const phrases:string[]=[];
  for (const part of result.parts) {
    if (!part || typeof part!=='object' || typeof part.text!=='string' || !Number.isInteger(part.row) ||
        !result.evidence.includes(part.row)) return;
    const text=part.text.trim(),line=lines[part.row-1];
    if (text!==part.text || text.length<2 || text.length>48 || !/\p{L}/u.test(text) ||
        /[.!?。！？;；\r\n=<>`{}]/u.test(text) || isPrivateVisibleText(text) ||
        (text.match(/[A-Za-z]+/gu) ?? []).length>7 ||
        ((text.match(/\p{Script=Han}/gu) ?? []).length>0 && text.length>24)) return;
    const index=line.indexOf(text);
    if (index<0 || (/[A-Za-z0-9]/u.test(text[0]) && index>0 && /[A-Za-z0-9]/u.test(line[index-1])) ||
        (/[A-Za-z0-9]/u.test(text.at(-1)!) && /[A-Za-z0-9]/u.test(line[index+text.length] ?? ''))) return;
    if (!concreteConversationPhrase(text) || result.evidence.filter(index=>topicPhraseInLine(text,lines[index-1])).length<2) return;
    if (!phrases.some(prior=>evidenceTextKey(prior)===evidenceTextKey(text))) phrases.push(text);
  }
  const topic=phrases.join(' · ');
  return topic.length<=80 && visibleTopicText(topic) &&
    lines.every(line=>evidenceTextKey(line)!==evidenceTextKey(topic)) ? topic : undefined;
}

/** A screen-local cue is weaker than a recurring subject. It labels only an
 * already permitted excerpt and never supplies evidence for work attribution.
 * Preserve a complete literal object, not an invented summary or a clipped
 * predicate. Source/privacy/layout filtering must precede this function. */
export function supportedScreenObject(value:unknown,lines:readonly string[]) {
  if (!value || typeof value!=='object') return;
  const item=value as {text?:unknown;row?:unknown;use?:unknown};
  if (item.use!=='subject-matter' || typeof item.text!=='string' || !Number.isInteger(item.row) ||
      Number(item.row)<1 || Number(item.row)>lines.length) return;
  const text=item.text,line=lines[Number(item.row)-1];
  const tail=line.slice(line.indexOf(text)+text.length).trim();
  // A one-character scientific/object name can be meaningful when the same
  // original row explicitly defines or describes it. Length is not specificity.
  const definedShort=/^\p{Script=Han}$/u.test(text) && /^(?:是|表示|描述|衡量|随|在|与|的|会|可|能)/u.test(tail);
  if (text!==text.trim() || text.length>36 || (!concreteConversationPhrase(text) && !definedShort) ||
      !topicPhraseInLine(text,line) || !visibleTopicText(text) || interfaceLabel(text) ||
      /(?:式子|表达式|公式|方法|结果|结论|段落|步骤|内容|标题|题名)$|\b(?:formula|equation|expression|method|result|conclusion|paragraph|step|content|title)s?$/iu.test(text) ||
      /[,:：，、()（）\[\]【】/\\+*^$]|\d/u.test(text) ||
      /^(?:这个|这种|这些|我们|由于|所以|因此|其中|如果|但是|然后)|(?:是|需要|必须|应当|能够|可以|无法|不能|没有|已经|正在|显著|高于|低于|之前|之后|所在)|[的地得及和与或]$/u.test(text) ||
      /\b(?:is|are|was|were|has|have|can|could|will|would|should|must|cannot|not|before|after|than)\b/iu.test(text) ||
      evidenceTextKey(text)===evidenceTextKey(line)) return;
  // Incidental example names and a request to invent/recover a title do not
  // turn into the subject even if a model labels their grammatical role wrong.
  if (/^(?:作为|用作|当作).{0,12}(?:示例|例子|占位)|^(?:as|for) (?:an? )?(?:[a-z-]+ )?(?:example|placeholder|sample name)\b/iu.test(tail) ||
      /(?:无法|不能|没有).{0,12}(?:确认|还原|核实|核对|标题|题名)|\b(?:cannot|can't|unable to)\b.{0,30}\b(?:verify|restore|reconstruct|identify|title)\b/iu.test(line)) return;
  const rest=line.replace(text,'');
  if ((rest.match(/\p{Script=Han}/gu) ?? []).length<4 && (rest.match(/[A-Za-z]{2,}/gu) ?? []).length<3) return;
  return text;
}


/** A weak frame may contribute only independently quotable, fully bounded
 * sentences from one authenticated conversation pane. It cannot use headings,
 * inferred interior fragments, formulas, cards or the density of a large crop. */
export function weakConversationSentences(input?:WindowText,app?:string,crop?:CropGeometry,rawLayout?:WindowText) {
  return conversationSentences(input,app,crop,rawLayout,true);
}

/** These are only bounded pixel quotations, not proof of a main content pane.
 * Retaining them never establishes a task, topic, document or reader action. */
export function visibleConversationExcerpts(input?:WindowText,app?:string,crop?:CropGeometry,rawLayout?:WindowText) {
  const lines=conversationSentences(input,app,crop,rawLayout,false),authorized=conversationBody(input,app,crop,rawLayout);
  if (!lines || !authorized) return;
  const {safe,identity}=authorized,boxes=safe.boxes.filter(box=>lines.includes(box.text.trim()));
  // Absence of an input label is not proof that text is outside an input.
  // A mapped upper-window ROI or a separately visible read-only turn/composer
  // boundary is required before even a neutral quotation can be retained.
  const mapped=crop && boxes.every(box=>crop.x+box.x/safe.width*crop.width>=crop.windowWidth*.22 &&
    crop.y+(box.y+box.height/2)/safe.height*crop.height<crop.windowHeight*.76);
  const reply=safe.boxes.some(marker=>assistantSpeaker.test(marker.text) && boxes.every(box=>box.y>marker.y+marker.height*.5 &&
    Math.abs(box.x-marker.x)<safe.width*.10));
  const composer=identity.boxes.some(marker=>inputFieldHeading.test(marker.text) && marker.y>safe.height*.68 &&
    boxes.every(box=>box.y+box.height/2<marker.y-safe.height*.12 && Math.abs(box.x-marker.x)<safe.width*.10));
  return mapped || reply || composer ? lines : undefined;
}

/** A paragraph wraps across OCR rows; each row need not end a sentence. Keep
 * original rows as weak quotations only, never concatenate them into a claim
 * or infer a subject. A verified main-pane origin and one compact text column
 * are required even when the displayed typography looks like prose. */
export function visibleConversationParagraph(input?:WindowText,app?:string,crop?:CropGeometry,rawLayout?:WindowText) {
  const authorized=conversationBody(input,app,crop,rawLayout);
  if (!authorized || blockedMaterialSurface(input,rawLayout)) return;
  const {safe,identity}=authorized,{width,height}=safe;
  if (safe.boxes.some(box=>chineseSection.test(headingText(box.text)) || englishSection.test(headingText(box.text)))) return;
  const trusted=(box:Box)=>!!(crop && crop.x+box.x/width*crop.width>=crop.windowWidth*.22 &&
    crop.y+(box.y+box.height/2)/height*crop.height<crop.windowHeight*.76) ||
    safe.boxes.some(marker=>assistantSpeaker.test(marker.text) && box.y>marker.y+marker.height*.5 && Math.abs(box.x-marker.x)<width*.10) ||
    identity.boxes.some(marker=>inputFieldHeading.test(marker.text) && marker.y>height*.68 &&
      box.y+box.height/2<marker.y-height*.12 && Math.abs(box.x-marker.x)<width*.10);
  const rows=safe.boxes.filter(box=>!box.interior && contentLine(box) && box.text.length<=160 && trusted(box) &&
    !fileSourceBox(box,identity) && (box.width ?? 0)>=Math.min(240,width*.28) &&
    box.y>height*.12 && box.y<height*.76 && box.x>width*.06 && box.x+(box.width ?? 0)<width*.96);
  if (rows.length<2 || rows.length>4 || new Set(rows.map(box=>evidenceTextKey(box.text))).size!==rows.length) return;
  const first=rows[0];
  if (rows.some((box,index)=>Math.abs(box.x-first.x)>width*.035 || box.height<first.height*.75 || box.height>first.height*1.35 ||
    (index>0 && (box.y-rows[index-1].y<Math.min(box.height,rows[index-1].height)*.7 ||
      box.y-rows[index-1].y>Math.max(box.height,rows[index-1].height)*2.6)))) return;
  const top=first.y-first.height,bottom=rows.at(-1)!.y+rows.at(-1)!.height;
  if (safe.boxes.some(box=>!rows.includes(box) && box.y>top && box.y<bottom &&
      /\p{L}/u.test(box.text) && (Math.abs(box.x-first.x)>width*.10 ||
        assistantSpeaker.test(box.text) || chatBoundary.test(box.text) || messageControl.test(box.text)))) return;
  const joined=rows.map(box=>box.text).join(' ');
  if ((joined.match(/\p{Script=Han}/gu) ?? []).length<28 && (joined.match(/[A-Za-z]{2,}/gu) ?? []).length<16) return;
  return rows.map(box=>box.text.trim());
}

function conversationSentences(input:WindowText|undefined,app:string|undefined,crop:CropGeometry|undefined,rawLayout:WindowText|undefined,mainOnly:boolean) {
  const authorized=conversationBody(input,app,crop,rawLayout);
  if (!authorized || blockedMaterialSurface(input,rawLayout)) return;
  const {safe,identity}=authorized,{width,height}=safe;
  if (safe.boxes.some(box=>chineseSection.test(headingText(box.text)) || englishSection.test(headingText(box.text)))) return;
  const candidates=safe.boxes.filter(box=>!box.interior && contentLine(box) && sentenceEnd.test(box.text) &&
    box.text.length<=160 && !fileSourceBox(box,identity) &&
    ((box.text.match(/\p{Script=Han}/gu) ?? []).length>=10 || (box.text.match(/[A-Za-z]{2,}/gu) ?? []).length>=6) &&
    (box.width ?? 0)>=Math.min(240,width*.34) && box.x+(box.width ?? 0)<width*.96 &&
    box.y>height*.12 && box.y<height*.76 &&
    (!mainOnly || (crop ? crop.x+box.x/width*crop.width>=crop.windowWidth*.22 : box.x>=width*.18)));
  const rows=candidates.filter((box,i,all)=>all.findIndex(other=>evidenceTextKey(other.text)===evidenceTextKey(box.text))===i);
  if (rows.length<1 || rows.length>(mainOnly ? 2 : 4)) return;
  const first=rows[0];
  if (rows.some(box=>Math.abs(box.x-first.x)>width*.05 || box.height<first.height*.75 || box.height>first.height*1.3)) return;
  return rows.map(box=>box.text.trim());
}
