# FocusDesk 每日复盘

1. 将整个解压后的文件夹放在你准备长期保留的位置。在 Mac 上双击 **Install on Mac.command**，系统会在终端中显示安装结果；若下载安全提示阻止打开，可在系统允许的情况下右键选择「打开」，或从终端执行 `sh` 后拖入这个文件再按回车。Windows 用户已装支持插件的 Codex CLI 时可双击 **Install on Windows.cmd**。Linux 用户可在这个文件夹执行 `sh 'Install on Mac.command'`。安装器会为 Codex 添加本文件夹作为插件来源并安装本地插件。无需手改配置，不需要邮箱密码或 API key；正式复盘需要你已有的 Codex 登录和模型权限。
2. 在 FocusDesk 的「每日回顾」选择日期，打开「用 GPT 回顾这一天」，核对并勾选愿意交给模型的内容，导出 **FocusDesk-Codex-日期.json**。原始备份留在自己设备上。
3. 在 Codex 新聊天中选择 **FocusDesk 每日复盘** 并附上导出的复盘包，或给出该文件的完整路径。例如「请用这个复盘包找出今天推进了什么，以及我下次可以尝试的一项改进」。若新聊天尚未显示该插件，重新打开桌面客户端后到插件目录选择 FocusDesk 来源。

日包附件会随这次对话交给你在聊天中选择的 Codex 模型。插件仅提供复盘方法与一个本地按编号查证的脚本，不后台读取记录。安装和直接附上日包无需 Python；按本地路径查证需要 Python 3.9+ 和可用的 IANA 时区库（Windows 的 Python 可能需额外安装 tzdata）。不具备该环境时可使用附件。

如果还想找工具，可以在工作台打开“可试的工具”，核对公开搜索词，点“用 Codex 查工具并带回本页”，在打开的新对话确认发送。回到原复盘即可看到建议、条件和来源，也可把试法放进计划。也可以自己新开对话，例如输入“用 FocusDesk 查找可以在本地比较两版可编辑文稿正文的工具，并给出官方出处”。公开查找无需附上当天的活动。

如需移除，可在 Codex 插件目录卸载 FocusDesk 每日复盘。用命令行时可执行 `codex plugin remove focusdesk-review@focusdesk-local`，再执行 `codex plugin marketplace remove focusdesk-local` 解除该来源。
