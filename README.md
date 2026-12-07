# FocusDesk

FocusDesk 是一个在自己电脑上运行的任务与专注工作台。用浏览器安排今天的任务、计时和查看完成进度。接上 ESP32-S3 四色电子纸后，抬眼就能看到当前任务、完成数量或固定的项目进度。

![虚构展务日的工作台，显示待办下一步、活动主线与 AI 助手入口](docs/frontend/assets/workspace-day-review.png)

[快速开始](#quick-start) · [连接电子纸](#epaper) · [完整修改记录](#change-history)

## 用 FocusDesk 安排一天

- **排好今天要做的事。** 用中文或英文列出待办，拖动任务行的手柄调整顺序。当天要处理的邮件和作业也可以先放进日历。
- **挑一项开始专注。** 选择计时时长，给复杂任务拆步骤，之后回看进度和相关记录。
- **在桌边看当前进度。** 电子纸显示待办和建议，也能固定项目进度。总览页眉可选「大肥鱼」「大肥鱼2」或「思考小黄」。
- **回看实际做过什么。** 按日期回顾专注时段、阅读位置和已完成的事项。启用本机模型后，还可以整理主动记录的屏幕活动。

## 按当天记录提问

在工作台或每日回顾打开 **AI 助手**，选定日期后可以问「上午做了什么」或继续追问。当天资料按时间、主题、任务和来源组织，回答中的引用可以展开到原始记录。同一聊天里的不同工作可以分别出现在时间轴上，只有窗口标题的时刻单列为线索。

在「AI 助手 → 模型」选择当前 Codex 会员，或添加 Gemini、Claude、OpenAI 兼容 API 与本机服务。发送前能看到服务地址、项目路径和模型。点击发送后，接收者会收到当天整理的资料，其中可能包含其他 AI 软件中已采集的问答，以及本助手在该日期和接收者下最近六轮对话。连接测试只使用虚构资料。

更换密钥、服务地址、模型或已识别的会员账户后，助手会启用独立会话。已绑定的问答、依据和草稿保存在本机，刷新后可以接着问。未确认会员身份时仍可单次提问。长日可分批阅读，每条引用保留原始出处。[接口说明](docs/API_CONTRACT.md)

日历可以直接试读 EML、核对截止日期并安排计划日。从工作台打开的论文阅读器可以记录前台显示的页码。网页、模拟屏、论文阅读器和 macOS 桌面入口使用同一蓝紫色图标。

[整日助手示例](experiments/workspace-design/assistant.png) · [蓝白日历示例](experiments/workspace-design/calendar.png) · [活动主线说明](docs/ACTIVITY_STORYLINES.md) · [虚构工作日的复跑](experiments/day-assistant/README.md)


<a id="quick-start"></a>
## 快速开始

**Mac 安装版**适用于 Apple 芯片和 macOS 14 或更新版本。打开安装磁盘映像，把 FocusDesk 拖到「应用程序」或桌面，双击即可进入工作台。运行时和录屏助手随应用提供。首次启用屏幕记录时，在 macOS 的授权提示中允许 FocusDesk Screen Recorder。关闭工作台窗口后，可从程序坞重新打开。

新用户使用独立的本机资料库。**从旧版升级时，第一次打开安装版请让原工作台继续运行。** 应用会核对当前服务并记住资料库的位置，此后可以直接打开安装版使用原来的数据。Outlook 连接、单封 EML 试读和 AI 模型设置可从工作台打开。

维护者可用 `npm run package:mac` 从指定的 Git 提交构建安装包，使用 `npm run test:mac-app` 验证桌面启动与升级。[macOS 构建参数及验收方法](launcher/macos/README.md)

准备 **Node.js 24.x 和 npm**，在含本 README 的仓库根目录执行以下命令。macOS、Linux 和 Windows 的源码开发入口相同。

```sh
npm --prefix frontend ci
npm run dev
```

打开[工作台（Workspace）](http://127.0.0.1:5173/)。试着添加一条任务，开始专注，然后打开[电子纸模拟屏](http://127.0.0.1:5173/simulator)看任务和计时如何变化。开发入口同时启动网页（5173）和本机 Hub（8787），首次会从示例创建任务文件。Ctrl+C 会关闭这两个进程。基础任务、专注、日历、手动记录和模拟屏均可独立使用。

如已有工作台运行，可启动一个使用独立数据的示例，浏览器访问端口 5174。

```sh
npm run dev -- --port 8790 --ui-port 5174 --data .cache/demo/tasks.json
```

## 工作台可以做什么

| 在哪里 | 可以做什么 |
| --- | --- |
| Today’s Tasks · 今日任务 | 在任务行内新增、改名、插入、删除和撤销，拖动手柄调整顺序，或聚焦手柄后按上下方向键。可勾选完成或重新打开任务。任务可用中文，设备短标题可单独编辑。Shift + Enter 在当前行下方插入。 |
| Up Next · 接下来做什么 | 优先显示正在专注的任务，然后是最近有相关记录的未完成任务，再按截止时间和清单顺序选择。没有待办时可以接着查看刚才的活动。 |
| Focus Timer / Task Details · 专注与项目进度 | 可选 15、25、45、60 分钟或自定义时长，默认 25 分钟。给任务设置步骤、补记具体成果、确认读完的章节，或将项目进度固定到电子纸。 |
| Task Calendar · 任务日历 | 选择日期新建、改名和改期。计划日和截止日分别保存。到计划日后 Hub 会将事项加入今日任务，清单已满时保留在日历中等待位置。 |
| Today’s Activity · 活动时间轴 | 主动开始记录后，按应用、站点和可辨认的对话回看。可选择「仅记录 AI 状态」；按轮查看可用的提问和答复摘录。 |
| AI 助手 | 在工作台或每日回顾选择日期、查看材料、提问或追问，点引用可以回到原文。 |
| Daily Review · 每日回顾 | 按日期查看专注时段、材料、读到的章节及相关对话。待办为空也能生成活动清单；同一份作业多次出现在屏幕上，相同题号只计一次。 |
| Mail · 邮件与待办 | 读取示例邮件或导入 EML，核对截止事项并安排计划日。配置 Outlook 后可后台收取新邮件。 |
| Simulator · 模拟屏 | 与电子纸共用 Hub 的 400 × 300 四色快照。查看今日任务、专注和固定项目，试摆形象、模拟断网并导出 PNG。 |
| Devices · 连接设备 | 查看和复制 Hub 的局域网地址，按页面指引连接 ESP32-S3。 |

<a id="epaper"></a>
## 用电子纸看任务

电子纸总览是 **400 × 300 像素**的四色画面，最多显示四条未完成任务。专注中的任务置顶，列表下方的 `+N more` 显示剩余数量。

![Simulator 导出的 400 × 300 四色任务画面，页眉显示大肥鱼2](docs/frontend/assets/epaper-four-tasks.png)

1. **先看效果。** 打开 Simulator，在「形象预览」里试摆三款形象，也可以切回「设备原画面」和导出 PNG。
2. **连接实物。** 启动局域网 Hub，按设备连接页配置 ESP32-S3 并上传当前固件。使用已配置的 2.4 GHz Wi-Fi 时，可以用 **Save Hub only** 更换 Hub 地址。[设备接入步骤](firmware/focusdesk_device/README.md)
3. **应用形象。** 在 Hub 的电子纸任务预览里选择形象，点击「应用到电子纸」。设备会在后续刷新时显示。关闭「显示外观」后再次应用即可移除形象。

## 启用屏幕识别和对话记录

1. **启动本机图文模型。** 可使用 Qwen3.5-4B Q4_K_M 主权重和同版视觉权重 `mmproj-F16.gguf`。用 llama.cpp 的 `llama-server` 在本机 18187 端口启动。既有 2B 配置也可使用自己的配套视觉权重。[4B 权重目录](https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/tree/main) · [邮件试用的模型配置](experiments/mail-ai/README.md)
2. **点击工作台的「开始记录」。** macOS 14+ 需要系统屏幕录制许可，首次从源码构建助手还需要 Apple Command Line Tools 和相应 SDK。Windows 使用 .NET Framework 桌面组件。Linux 的本机采集需要 X11、XComposite 和可验证的锁屏状态；Wayland 和无桌面环境可使用工作台的其他功能。
3. **接入网页 ChatGPT。** 在活动时间轴的说明里下载扩展，解压后用 Chromium 浏览器的「加载已解压的扩展程序」载入，刷新 ChatGPT 页面。更新已安装的解压扩展时，把新版解压到原目录，在扩展管理页点击「重新加载」，再刷新 ChatGPT。Hub 使用自定义端口时，在扩展选项中填入对应端口。Codex 的可关联轮次使用本机已有的会话记录。

```sh
npm run model -- -m "/path/to/Qwen3.5-4B-Q4_K_M.gguf" --mmproj "/path/to/mmproj-F16.gguf"
```

若本机已在 `.cache/local-model/config.json` 配置 `model`（主权重路径）、`projector`（配套视觉权重路径）和可选的 `executable`（llama-server 路径），以后只需运行 `npm run model`。显式指定其他模型时应同时指定它自己的视觉权重。本机配置和权重不进入仓库或分发包。

自动采集的截图在内存中处理，任务文件旁保存文字观察、题号、阅读位置和可取得的对话摘录。短暂闪过的内容可能漏采。读图只能识别可见内容，点击回顾中的时间点可以核对依据。日常记录、设备私有配置及模型权重请留在本机。

例如，先读《Chapter One.pptx》的数列极限小节，随后在 ChatGPT 询问如何用 ε 和 N 说明收敛。在能取得材料名和对话摘录时，回顾会按顺序列出课件、提问和答复。作业里还能分别查看「有作答记录」和「屏幕显示已完成」的题号。记录时间指屏幕上看到该状态的时刻。

## 邮件、Outlook 与 Canvas

日历里的「从邮件安排」可直接打开一封 EML 或试读示例。工作台自带单封试读，用本机处理正文和图片，点确认才保存到日历。本机模型未启动时仍可阅读原文、核对正文能明确确定的截止时间或手动选日。[在本机试读一封邮件](http://127.0.0.1:8787/mail/preview)

若需要持续处理之后收到的 Outlook 邮件，源码版可在另一个终端启动独立的邮箱连接组件。已有配置时，从主导航「邮件与待办」进入。

```sh
npm --prefix experiments/mail-ai ci
node experiments/mail-ai/trial.mjs
```

可以导入 EML，用邮件正文和随信图片提取行动，再选择计划日。Outlook 增量收件需配置微软公开客户端并由账号持有人授权。Canvas 提供按指定课程读取作业的命令行入口。自动安排使用可与原文核对的截止条件，时间有歧义时会留待确认。[账号设置、权限和命令](experiments/mail-ai/README.md)

## 已构建的网页、局域网与 Windows 安装版

- **本机服务。** 完成一次上述首次启动并退出后，执行 `npm run build`，再执行 `npm start`。此时[工作台](http://127.0.0.1:8787/)和[模拟屏](http://127.0.0.1:8787/simulator)均由 Hub 提供。
- **连接电子纸。** 构建后执行 `npm run lan`，在本机[设备连接页](http://127.0.0.1:8787/connect)查看局域网地址。ESP32 通过 2.4 GHz Wi-Fi 接入与电脑互通的局域网。在设备配网页填入 Hub 地址。设备已有 Wi-Fi 配置时，可用 **Save Hub only** 更换 Hub。局域网设备可读取任务和显示快照，编辑和私有回顾走本机入口。[连接指南](docs/WINDOWS_LAN.md) · [固件与配网](firmware/focusdesk_device/README.md)
- **导出便携目录。** 构建后执行 `npm run package:lan`。默认输出到 `.cache/releases/FocusDesk-LAN`，随包带示例任务，目标电脑需安装 Node.js 24+。再次导出可传 `-- --output <新目录>`。
- **Windows 安装版。** 0.2.1 的 `FocusDesk-Setup.exe` 自带运行环境，适用于支持 x64 程序的 Windows 10/11。从桌面或开始菜单打开工作台，点击「开始记录」后会在本机识别窗口正文。安装包也自带中英文识别资源。验收流程包含安装到空白账户、从已发布的 0.2.0 升级，以及卸载后保留个人记录。[安装与使用](docs/WINDOWS_DESKTOP.md) · [安装包构建](installer/README.md) · [Windows 验收运行](https://github.com/flowersea123/FocusDesk/actions/workflows/windows-release.yml)

## 验证当前源码

在干净的检出目录安装两个子项目的依赖，使用 **Node.js 24.x** 和 **C++17 编译器**执行完整软件回归。macOS 默认使用 clang++，Linux 默认使用 g++，可用环境变量 `CXX` 指定编译器。显示测试首次会下载并按固定 SHA-256 校验 Adafruit GFX 1.13.0，后续使用缓存。Windows 上先准备固定运行时，并将编译好的托盘程序放在 `.cache/m1-native/launcher/FocusDesk.exe`。[Windows 原生验收准备](docs/M1_TEST_REPORT.md)

```sh
npm --prefix frontend ci
npm --prefix experiments/mail-ai ci
npm run verify
```

命令按顺序构建网页，运行 Hub 与契约、前端、HTTP 集成、便携打包、桌面生命周期、迁移、安装器、开发入口、邮件、配网和固件主机渲染测试。真实模型、ESP32-S3 目标编译、Windows 安装升级与实体屏验收另有各自步骤。当前分支请以上述命令的实际输出为准；[2026 年 11 月交接验证](docs/VERIFICATION.md)保留早期平台结果与复验方法，不代表本分支已在所有平台重测。

## 仓库导航

| 目录 | 内容 |
| --- | --- |
| `frontend/` · `backend/` | React 工作台、Node.js Hub、前台采集助手和数据持久化 |
| `contracts/` | 前后端共享的数据类型、电子纸排版、字体和示例 |
| `firmware/` | ESP32-S3 正式固件、配网、显示驱动和独立实验 |
| `extensions/` · `experiments/mail-ai/` | ChatGPT 扩展源码、邮件服务、Canvas 客户端和合成评测样例 |
| `launcher/` · `installer/` · `scripts/` | Windows 启动器、安装包、开发、构建与校验脚本 |
| `tests/` · `docs/` · `revise` | 跨模块测试、使用与协议文档、逐次修改和实测记录 |

源码开发数据默认在 `backend/data/`，Git 只跟踪示例。Windows 安装版的数据位于 `%LOCALAPPDATA%\FocusDesk`。Outlook 使用单独的本地应用数据目录。[接口与存储契约](docs/API_CONTRACT.md) · [模拟屏开发说明](docs/MAC_DEVELOPMENT.md) · [早期 Windows 交接记录](docs/HANDOFF.md)

固件按 GPL-3.0-only 发布。字体及其他第三方资源的许可随源代码提供。项目自有桌面应用代码的统一发行许可尚待维护者确定。[固件许可](firmware/LICENSE) · [第三方说明](firmware/THIRD_PARTY_NOTICES.md) · [显示字体许可](contracts/DISPLAY_FONT_LICENSE.txt)

<a id="change-history"></a>

## 修改记录与验证边界

具体行为变化和各平台的实测范围见根目录 [revise](revise)。新蓝白界面及整日助手的公开示例位于 [experiments/workspace-design](experiments/workspace-design) 和 [experiments/day-assistant](experiments/day-assistant)。
