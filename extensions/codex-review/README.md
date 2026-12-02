# Codex 每日复盘备选插件

分发文件为 `frontend/public/focusdesk-codex-review.zip`，只包含市场清单、插件清单、技能说明、两个安装入口、本地读取器及其 `packet.py` 依赖，不含样本或工作记录。使用说明随 ZIP 提供。

重建与验证：

```sh
python3 extensions/codex-review/build.py
python3 extensions/codex-review/build.py --check
python3 extensions/codex-review/verify.py --codex /absolute/path/to/codex
```

验证程序只创建临时 Codex 配置和合成单日包，从最终 ZIP 解包后运行安装器，查询真实 `plugin list` 与 app-server `skills/list`，运行安装缓存里的读取器，再卸载并确认技能消失。它不读取登录文件、不发起模型请求，不改日常 Codex 配置。

2026-12-01 在 macOS arm64、内置 Codex CLI 0.171.0-alpha.13 实际通过上述验证。空格与中文路径、获准两条/可选三条的合成包、编号和相邻证据、拒绝无选择范围的私人备份/多日包/计数不符、卸载均通过。macOS 安装脚本以 `sh` 实际运行，ZIP 中的可执行权限也已核验；Finder 双击、下载隔离提示、Windows 与 Linux 的实际界面启动尚未执行。Windows 安装入口与 Linux 入口已经提供，不能将其视为这些平台已完成实机验证。

安装插件和直接附加日包不依赖 Python；仅按本地路径查证需要 Python 3.9+ 和 IANA 时区数据。Windows 的 Python 通常需额外提供 `tzdata`；缺少时区数据时可直接附加用户预览选过的日包。插件沿用聊天里选择的模型及订阅权限；安装、技能发现和本地读取通过，不代表模型复盘质量已实测。
