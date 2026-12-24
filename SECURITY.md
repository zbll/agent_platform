# 安全策略

简体中文 | [English](SECURITY.en.md)

## 支持版本

| 版本 | 支持状态 |
|---|---|
| 0.2.x | 接受安全报告 |
| 0.1.x | 接受安全报告 |
| < 0.1 | 不再维护 |

## 报告漏洞

**请不要在公开 issue 中披露安全漏洞。**

请通过 GitHub 的私密安全公告报告：

<https://github.com/zbll/agent_platform/security/advisories/new>

报告时请尽量包含：

- 受影响版本与平台；
- 复现步骤或最小 PoC；
- 影响范围（例如：读取任意文件、绕过审批、泄露 API Key）；
- 你期望的修复方向（可选）。

维护者会尽快确认收到并同步处理进展。修复发布前，请勿公开细节。

## 安全边界说明

本项目是**本地优先**的桌面应用，默认只监听 `127.0.0.1`。以下行为属于已知设计：

- API Key 使用本机主密钥做静态加密，无法抵御同时能读取 `secret.key` 与 `config.toml` 的攻击者。
- 桌面壳会为 sidecar 生成随机 WS token；独立运行 core 且未设置 `AGENT_WS_TOKEN` 时不做握手校验，仅适用于本机开发。
- 工具沙箱在工具实现层强制执行，但 `web_fetch` 在 DNS 解析后校验全部地址并逐跳校验重定向，校验与实际请求之间仍存在 DNS rebinding 窗口。
- `shell_run` 以当前用户权限在工作区内执行 shell 命令，无法阻止命令访问工作区外的文件；它靠审批把关（首次执行需确认），子进程环境会剔除键名疑似密钥的变量，但命令本身仍可主动读取 `~/.ssh` 等文件。`permissions.allow` 的前缀匹配不做 shell 解析，写入宽松规则前请确认前缀安全。
- MCP stdio server 以当前用户权限启动，请只添加可信的 server。

## 加固建议

- 不要把 `AGENT_HOST` 设为 `0.0.0.0`；如确需局域网访问，必须同时设置强随机的 `AGENT_WS_TOKEN`。
- 不要把 `~/.agent-platform/secret.key`、`config.toml`、`agent.db` 提交或分享。
- 只启用来源可信的 MCP server。
