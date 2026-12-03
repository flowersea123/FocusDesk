# FocusDesk 日复盘实验

这个目录研究如何把可追溯的日记录交给 GPT，并比较「最近几条」「全量原文」「先读索引再回查」三种阅读方式。公开包提供虚构工作日、评分规则、阅读包协议、隔离测试和可重跑脚本。

本目录不附个人自然使用归档，也不附未随包审查的历史 `results/`。因此这里不把过往本机结果作为当前分支的评分或性能结论。会员试验需要使用者主动运行，会使用当前已登录 Codex 账号的额度；下面的离线测试不需要账号或模型。

## 一天的资料如何交接

1. `archive.py` 保存使用者主动提供的本地 JSON 原始字节，以 SHA-256 标识版本。并发导入相同文件只保留一份；供阅读的副本失败时保留已归档原件。
2. 默认阅读包仅含类型、时间和匿名关联编号。可按记录选择允许分享的原文字段或补充说明；未选择的文本留在原件中。阅读包可以指回原件的具体位置。
3. `server.py` 只暴露指定文件、指定日期的索引和证据查询。索引可压缩空心跳，也可在限定大小内附完整原文；超限条目保留编号，允许继续回查。
4. 复盘须区分草稿、发送与回执，逐条附实际读取的依据。覆盖空档、只有窗口名或已截短的文本不能还原为完整工作经过，也不能推断工作时长。

这些工具保留的是**实际导出的字节**，不是未被采集的屏幕或对话。原件存储未加密，应选择本机私有目录。持续归档、保留期限与真实使用效果需要另外验证。

## 公开夹具

| 材料 | 用途 |
| --- | --- |
| [四个虚构工作日](fixtures/days.json) · [评分规则](fixtures/rubric.json) | 双语导览单、水样报告、不同场地方案和口述史修订，比较不同阅读方式是否遗漏早段信息。 |
| [虚构播客工作日](fixtures/customer-podcast.json) | 检查改动、最终交付和未完成事项能否按依据区分。 |
| [首轮五天](fixtures/workflow-tools/holdout-first-five.json) · [追加两天](fixtures/workflow-tools/holdout-additional-two.json) · [保留原编号](fixtures/workflow-tools/holdout-retain-existing-number.json) | 冻结的工具建议案例；评分预期与提交模型的材料分开。 |
| [公开工具查询场景](fixtures/public-tool-lookup) | 扫描件比较、编号导入和音频边界等合成问题，检查公开问题不携带虚构私有标记。 |

`scale.py` 在虚构工作日中加入每分钟空心跳，校验压缩索引仍保留实质记录，原文分页能逐条恢复。空心跳分组只说明采样范围，不证明人在持续工作。输入字节、索引字节和模型累计上下文是不同口径，不能直接换算价格、配额或节省时间。

## 离线复跑

从本目录运行，需要 Python 3.9+ 和系统时区资料或 `tzdata`：

```sh
python3 -B -m unittest discover -s . -p 'test_*.py' -v
python3 -B scale.py
python3 -B trial.py prepare /tmp/focusdesk-reader-materials
```

`trial.py prepare` 只使用随仓库提供的虚构材料生成临时阅读包，不连接正式 Hub、邮箱或录制服务。`test_archive.py` 与 `test_packet.py` 检查原始字节保留、选择字段、分页、大小上限、日期隔离和协议边界。

## 可选的会员对照

将 `/path/to/codex` 换成使用者已安装、已登录的 Codex 可执行文件。每次使用独立临时会话和同一份合成工作日，不修改用户配置；索引组的只读服务仅打开本次生成的合成文件。以下命令需要主动使用当前账号额度，公开分支的离线检查不运行这些命令。

```sh
python3 -B member_trial.py --codex /path/to/codex --arm full --out /tmp/focusdesk-member-results
python3 -B member_trial.py --codex /path/to/codex --arm index --out /tmp/focusdesk-member-results
python3 -B member_trial.py --codex /path/to/codex --arm preview --out /tmp/focusdesk-member-results
```

报告保存模型原答、实际读取回执、引用和 CLI 返回的 token 用量。没有服务端读取回执的结果不能作为索引阅读成功的证据。模型评分不能替代人工判断，也不能证明自然使用中真正省时。

## 本地归档与分享范围

```sh
python3 -B archive.py /path/to/review.json /path/to/private-archive
```

若希望分享第一条观察的摘要，先查看原件，再准备自己的选择文件；摘要填写归档输出的 64 位 SHA-256：

```json
{"snapshot_sha256":"<原始文件的摘要>","include_fields":{"/observations/0":["summary"]}}
```

```sh
python3 -B archive.py /path/to/review.json /path/to/private-archive --notes-stdin < /path/to/selection.json
```

只有输出的 `local_review_packet` 用于只读交接。私人完整备份可能包含未选择材料；给 Codex 的 JSON 只包含选中记录；工作台的离线 HTML 总结包含模型结论和实际引用原文，三者的分享范围不同。保存后应由使用者核对。

产品使用的[本地插件与安装说明](../../extensions/codex-review/README.md)独立于[直接 CLI 诊断候选](direct-cli/README.md)。诊断候选未作为可用产品入口发布。当前整日问答的隔离验收见[整日助手](../day-assistant/README.md)。
