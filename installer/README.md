# Windows 安装包构建

使用现有 Inno Setup 6.7.4、固定官方 Node.js 24.16.0 Windows x64 和原生 Win32 托盘启动器。目标电脑无需安装 Node/npm；每用户安装，不注册服务、开机启动或防火墙规则。安装条件为 Windows 10 及以上、可执行 x64 程序的系统。`x64compatible` 允许 Windows 11 ARM 的 x64 仿真，但不代表已通过 ARM 或干净 Windows 10 真机验收。[Inno 架构定义](https://jrsoftware.org/inno-setup/documentation/topic_archidentifiers.htm)、[固定 Node 版本支持表](https://github.com/nodejs/node/blob/v24.16.0/BUILDING.md)。

## Windows 原生构建

开发机需 Node 24+、MinGW g++ 和项目的锁定依赖。下列操作只准备开发机的依赖，不是安装目标电脑的操作：

```powershell
npm --prefix frontend ci
npm --prefix experiments/mail-ai ci
npm --prefix frontend run build
node scripts/fetch-runtime.mjs --with-inno
node scripts/build-installer.mjs --compiler "C:\Program Files\mingw64\bin\g++.exe"
```

默认输出 `.cache/m1-dist/FocusDesk-Setup.exe` 和相邻 `.manifest.json`。每次在 `.cache/m1-builds/` 新建 staging；manifest 记录应用版本、构建工具和 Node 来源与哈希、是否包含 Outlook、完整 payload 文件清单和最终安装包哈希。根 `package.json` 决定发行版版本，稳定 `AppId=FocusDesk.Desktop` 用于升级。输出已存在时只允许替换 `.cache` 内的发行文件。

Node zip 先核对官方 `SHASUMS256.txt`，再验证 zip、`node.exe` 和 `LICENSE` 的固定哈希，仅提取后二者。Windows 上实际运行版本/架构检查。macOS/Linux 可用 `unzip` 准备同一套经哈希核验的 Windows 文件，返回 `executionVerified:false`；这不能替代 Windows 执行检查。Inno 工具以官方 `/PORTABLE=1` 解到项目缓存，复核固定编译器哈希；不安装到全局。来源和锁值见 `installer/runtime-lock.json`。缺失依赖、原生包架构错误、哈希不符或构建失败时直接终止。

## 安装内容

```text
launcher/FocusDesk.exe
runtime/node.exe
runtime/LICENSE
licenses/*
backend/server.ts
backend/src/*
backend/public/*
backend/optional-outlook/*
contracts/*.ts
frontend/dist/*
scripts/desktop-host.mjs
scripts/desktop-environment.mjs
scripts/desktop-logs.mjs
scripts/desktop-paths.mjs
scripts/import-client.mjs
docs/WINDOWS_DESKTOP.md
package.json
```

内置 EML 阅读器随 `backend/src/generated/mail-preview.mjs` 分发，不需要邮箱账号或 Outlook 组件。完整构建额外使用 `experiments/mail-ai/package-component.mjs` 打包 Outlook 的真实 MSAL、邮件解析依赖和单独的 `@napi-rs/keyring-win32-x64-msvc` 原生二进制。其版本必须匹配 mail 的 lock 文件，原生包必须是 Windows x64 PE。组件仅含固定八个分发文件，包含第三方许可和目标平台记录；通过 Windows Credential Manager 使用操作系统保护的凭据。不会把当前开发机的 Darwin 原生包或整个 `node_modules` 复制进发行包。`--mail-dependencies PATH` 可指定已准备的锁定依赖目录；`--without-outlook` 是明确的缩减开发包，仍保留 EML 阅读器。

一般源码扫描排除个人数据、config、`.env`、密钥、邮件、模型权重、开发缓存、测试和原生二进制，以及 Swift/plist/.app 资源。`foreground-mac` 中供各平台复用的 TypeScript 文档解析器仍保留。Windows 前台录制组件的运行条件和限制由对应功能检查报告，不把源码打包等同于真机录制验收。

`stagePayload({projectRoot,destination,runtime:{executable,license},launcher,version,mailDependencies})` 可在其他系统对同一份已构建 UI、Windows Node 和启动器组装相同 payload。默认调用目标为 `win32/x64` 的 Outlook builder；也可显式注入 `outlookBuilder(options)`，其结果仍会检查文件白名单、目标记录和 PE 架构。Inno 最终编译和启动器执行结果单独记录。

## 数据和升级

应用目录为 `%LOCALAPPDATA%\Programs\FocusDesk`；任务及所有旁文件、日历、设置、日志、备份和 Outlook 状态在独立 `%LOCALAPPDATA%\FocusDesk`。首次启动仅在文件不存在时创建空任务和端口配置，不导入开发者的个人任务。升级/卸载先通过已有启动器请求安全退出并等待成功，失败时中止；不删除外置用户数据。升级仅重置应用目录内旧的可选 Outlook 组件，避免缩减包继续使用旧组件；不触及外置登录记录。

推理默认关闭，不继承开发者的 `FOCUSDESK_*` 模型或邮箱环境配置。用户可在数据目录 `config/local-model.json` 显式配置 `{"endpoint":"http://127.0.0.1:PORT","model":"MODEL"}`，仅接受无凭据、无路径的本机 HTTP origin。已有 Hub host/port 配置和应用内模型连接设置按原路径保留。不会自动下载、启动模型或连接账号。

## 验证

```powershell
node --test tests/installer/runtime.test.mjs tests/installer/build.test.mjs tests/desktop/environment.test.mjs tests/desktop/host.test.mjs
node --test experiments/mail-ai/tests/package-component.test.mjs experiments/mail-ai/tests/packaged-outlook.test.mjs
```

真实安装生命周期验证由 Windows 和对应本地工具执行：

```powershell
$env:FOCUSDESK_RUN_INSTALLER_E2E='1'
node --test tests/installer/lifecycle.test.mjs
Remove-Item Env:FOCUSDESK_RUN_INSTALLER_E2E
```

该测试使用独立测试 AppId、临时安装目录、`--user-data-dir` 和随机端口，测试启动、升级、卸载和数据保留，不操作默认个人目录。仅同时提供隔离数据目录时允许 `--test-app-version X.Y.Z`；测试版不得作为正式发行包。构建/模拟、Windows 兼容环境运行及真实 Windows 桌面验证分别报告，不互相替代。当前安装包未代码签名。
