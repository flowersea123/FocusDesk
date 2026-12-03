/** These public terms and sources can be shown without transferring any activity text. */
export const toolSearchTerms = {
  'batch-file-names': '批量重命名文件 预览修改 只改指定部分',
  'compare-document-versions': '比较两版可编辑文档 正文增删 修改',
  'collect-citations': '论文书目信息 浏览器保存 自动生成参考文献',
  other: '',
} as const;

export type ToolCategory = keyof typeof toolSearchTerms;
export type ToolPlatform = 'mac' | 'windows' | 'linux' | 'unknown';
export type FileNameOperation = 'add-prefix' | 'pad-existing-number';

// Build the suggested public question from fixed vocabulary. Daily notes, names,
// quotes and filenames can never become search terms through this field.
const materials = {
  'scanned-pdf':'扫描 PDF', 'editable-text':'可编辑文稿', 'image-files':'图片',
  csv:'CSV 表格', spreadsheet:'电子表格', audio:'音频', video:'视频', subtitles:'字幕', files:'文件名',
};
const operations = {
  'compare-visual':'比较图面并标出差异', 'compare-text':'比较正文修改', 'import-columns':'按列导入',
  'identify-original':'找回原始标识', 'extract-text':'提取文字', transcribe:'转成文字',
  'align-time':'对齐时间', 'match-rows':'按可靠标识匹配行', 'find-duplicates':'查找重复项',
};
const conditions = {
  'leading-zeros':'保留原编号前导零和不同长度', 'numeric-columns':'其他数值列仍可计算',
  'missing-source':'现有数据已丢失原值', 'no-row-key':'没有可靠的逐行对应关系',
  'local-only':'文件须留在本机', offline:'需要离线使用', 'maintain-layout':'保留版式',
  'keep-timing':'保留时间戳', macos:'macOS', windows:'Windows', linux:'Linux', 'has-calc':'已有 LibreOffice Calc',
};
export const publicToolFacets = {...materials,...operations,...conditions};
export type ToolFacet = keyof typeof publicToolFacets;

export function parseToolFacets(value:unknown):ToolFacet[]|undefined {
  if (!Array.isArray(value) || value.length < 2 || value.length > 7 ||
      !value.every((item):item is ToolFacet => typeof item === 'string' && Object.hasOwn(publicToolFacets,item))) return;
  if (!value.some(item=>Object.hasOwn(materials,item)) || !value.some(item=>Object.hasOwn(operations,item))) return;
  return [...new Set(value)];
}

export function publicToolTerms(category: ToolCategory, operation?: FileNameOperation, facets?:readonly ToolFacet[]): string {
  if (category === 'other') return (parseToolFacets(facets) ?? []).map(key=>publicToolFacets[key]).join('，');
  if (category === 'batch-file-names') {
    if (operation === 'add-prefix') return '批量重命名 文件名前添加文字 保留原名';
    if (operation === 'pad-existing-number') return '批量文件名 保留已有编号 给序号补前导零 预览';
  }
  return toolSearchTerms[category];
}

interface ToolOption {
  name: string;
  action: string;
  setup: string;
  trial: readonly [string, string];
  publisher: string;
  url: string;
  checkedOn: string;
  limitation?: string;
}

const checkedOn = '2026-12-01';
const renameTrial = ['复制两份名字不同的文件，给副本加同一个批次前缀。', '检查原名和扩展名都还在，而且能一眼认出这批文件。'] as const;
const renameLimit = '使用前需要知道正确的批次。';

const rename: Record<Exclude<ToolPlatform, 'unknown'>, ToolOption> = {
  mac: {
    name: '访达的批量重新命名', action: '选中同批文件，点“重新命名”，选择“添加文本”，放在原名称之前。',
    setup: 'Mac 自带访达，直接使用。', trial: renameTrial, limitation: renameLimit,
    publisher: 'Apple', url: 'https://support.apple.com/zh-cn/guide/mac-help/mchlp1144/mac', checkedOn,
  },
  windows: {
    name: 'PowerToys PowerRename', action: '多选文件后打开 PowerRename。仅改文件名，勾选正则表达式，查找 ^，替换为批次前缀。先看预览再应用。',
    setup: 'Windows 需要安装 PowerToys 并启用 PowerRename。', trial: renameTrial, limitation: renameLimit,
    publisher: 'Microsoft', url: 'https://learn.microsoft.com/en-us/windows/powertoys/powerrename', checkedOn,
  },
  linux: {
    name: 'Thunar 批量重命名', action: '在 Thunar 中选至少两份文件，按 F2，在插入字符选项里把前缀放到名称开头，核对预览。',
    setup: '适用于使用 Thunar 文件管理器的 Linux 桌面。', trial: renameTrial, limitation: renameLimit,
    publisher: 'Xfce', url: 'https://docs.xfce.org/xfce/thunar/bulk-renamer/start', checkedOn,
  },
};

const writer: ToolOption = {
  name: 'LibreOffice Writer 文档比较', action: '用 Writer 打开新版副本，从“文件 → 比较文档”选旧版，逐处查看正文的增加和删除。',
  setup: '需要两份可编辑的文字文稿，以及 LibreOffice Writer。', limitation: '脚注、页眉、框架和字段仍需单独核对。',
  trial: ['复制一页草稿，在新版正文改一个日期、删一句话。', '比较两份副本，看能否一次找出这两处。'],
  publisher: 'LibreOffice', url: 'https://help.libreoffice.org/latest/en-US/text/shared/guide/redlining_doccompare.html', checkedOn,
};

const padNumber: ToolOption = {
  name: 'Advanced Renamer 的编号补零', action: '在 Renumber 中选文件名里代表序号的那组数字。选 Relative，差值设为 0，再选 Manual，按清单设置最少位数。',
  setup: '需安装 Advanced Renamer。个人偶尔使用可免费，经常使用或商用需核对许可。',
  trial: ['选含缺号、位数不同的文件副本，例如编号 1、7、12。先从清单确认需要几位。', '预览并逐项对照清单，确认每个原编号及其他字段都保留，且目标文件名没有重名。'],
  limitation: '文件名有多组数字时先确认序号的位置。这个试法保留原编号。',
  publisher: 'Advanced Renamer', url: 'https://www.advancedrenamer.com/user_guide/howto_renumber', checkedOn,
};

const zotero: ToolOption = {
  name: 'Zotero 和浏览器 Connector', action: '在论文出版商的页面用 Connector 保存书目信息，写作时从文献库插入引文并生成书目。',
  setup: '需要 Zotero 桌面版和浏览器扩展。Word 或 Writer 里可使用配套插件。', limitation: '只取得 PDF 时可能缺少书目信息，导入后要校对作者和年份。',
  trial: ['从出版商页面保存两篇论文，优先对照原文检查上次漏填或抄错的字段。', '在一份空白文稿插入这两条引文，生成书目，数一数还需手改几项。'],
  publisher: 'Zotero', url: 'https://www.zotero.org/support/adding_items_to_zotero', checkedOn,
};

export function recommendedTool(category: ToolCategory, platform: ToolPlatform, operation?: FileNameOperation): ToolOption | null {
  switch (category) {
    case 'batch-file-names':
      if (platform === 'unknown' || !operation) return null;
      if (operation === 'add-prefix') return rename[platform];
      return platform === 'linux' ? { ...padNumber, setup: padNumber.setup + ' Linux 版目前为测试版。' } : padNumber;
    case 'compare-document-versions': return writer;
    case 'collect-citations': return zotero;
    case 'other': return null;
  }
}

/** Only the public question shown in the editor goes into the new chat. */
export function publicToolChatUrl(terms: string): string {
  const question = terms.trim();
  if (!question) return '';
  const prompt = '请只根据下面的公开问题上网查工具。打开能证实功能的官方页面，给一个合适方案、采用条件、两步试法和来源链接。无法核实时说明。仅用公开网页，无需本地文件或活动记录。\n\n' + question;
  return 'codex://new?' + new URLSearchParams({ prompt });
}
