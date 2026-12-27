# DuMate 模型连接

面向 **DSH 0.4.0-rc.1** 的本地 Host bundle。它把本机已经登录的百度搭子（DuMate）桌面席位接入 DSH 模型选择器，供应商 ID 为 `dumate`，显示名「百度搭子 DuMate」。

> **非官方插件，与百度及 DeepSeek 无隶属或背书关系。** 它读取本机 DuMate 桌面登录态并请求非公开网关，可能随上游变化失效，也可能受账号或单位使用规则限制。对话内容、工具定义/结果及图片会发送给 DuMate 网关；是否扣现有企业资源点未经验证。

## 从 GitHub 安装

无需 npm 账号。把目录推送到 GitHub 后，用 DSH 的插件命令安装（把用户名与仓库名替换为实际值）：

```sh
dsh plugin --profile desktop add github:Mrneet/dsh-dumate-provider-lab
```

建议在安装地址后加 `#<commit>` 固定版本；也可以直接安装本地目录。安装或更新后重新加载 DSH。当前 `engines.dsh` 精确限定 **0.4.0-rc.1**，其他 DSH 版本尚未验证。

## 接入方式

```
DSH 模型选择器
  -> DumateProviderAdapter（index.js）
  -> DumateClient（lib/client.js）
      1. 读取 ~/Library/Application Support/qianfan-desktop-app/auth.json + .cookie-key（只读）
      2. 按当前席位换取网关令牌（企业：企业工作台 /api/dumate-enterprise/app/v1/user_token；
         个人：console.bce.baidu.com/api/dumate/app/token/get）
      3. GET /gateway/apis/v1/models 获取该席位可用模型
      4. POST /gateway/apis/v1/chat/completions 发起流式请求
      5. 把 OpenAI SSE 转回 DSH 的 StreamChunk（text / reasoning / tool-call / usage / finish）
```

- **企业席位自动识别**：桌面 `auth.json` 的 `activeProviderType` 为 `enterprise` 时，从 `enterpriseApiBaseUrl` 取得租户域名（只接受 `https://*.dumate.cn`）。企业请求带 `X-Dumate-Prd-Source: enterprise`，令牌与个人缓存隔离。
- **凭据只在内存中使用**：不写回 DuMate 的数据目录，不输出到日志，不进入项目文件。重新登录桌面端后会自动读到新登录态。
- **模型目录**：以当前席位网关 `/models` 的结果为准（模型存在不等于一定可调用；某些模型可能需要额外权限），再合并本机 `opencode.json` 的显示名、上下文长度和输出上限。内部路由、OCR、embedding、reranker、生图入口会被过滤。
- **文本、思考与工具**：支持流式文本、`reasoning_content`、OpenAI `tool_calls` 分片及用量数字；工具定义与历史消息会按 OpenAI Chat Completions 格式发送。DSH 收到 401 后会刷新令牌并重试一次。
- **图片输入**：网关声明支持图片的模型会向 DSH 暴露 `image` 输入。适配器通过 DSH 的附件服务读取图片，转成 `data:image/...;base64,...` 的 `image_url` 内容发送给网关；读取失败的图片会让请求明确失败，不会静默丢弃。已实测 `qwen38-flash` 经 DSH 附件服务识别一张红色 PNG。
- **思考档位**：网关 `thinking` 元数据会注册为 DSH 的推理档位（可切换 / 始终思考、`levels`、默认档位）；选中后按模型族发送 `reasoning_effort` 与 `thinking` / `enable_thinking`。只声明可切换但没有 `levels` 的模型提供「关闭 / High」两档；`deepseek-v41-flash` 额外提供 `Max`。实网对比中 `glm-53-flash` 的 high 档产生的 reasoning tokens 高于 low。
- **设置页**：设置 → DuMate 模型 可以手动勾选要显示的模型、刷新可用模型，并查看每个模型的图片/思考/联网等上游声明状态。选择保存在 profile 中且即时生效。
- **没有积分看板或签到**：这一版不使用任何额度接口。是否扣的是企业席位资源点还是通用资源点，本插件没有读取或验证。

## 使用

1. 保留 DSH profile 中已安装的该 bundle；修改源码后重新启用插件或重启对应进程。
2. 打开新会话，在模型选择器里选择「百度搭子 DuMate」以及其中一个模型。搜索模型名即可（如 `DeepSeek` 或 `智能路由`）。
3. 发送消息。选择模型会同时成为新会话默认值，测完可直接选回原模型。

## 模型设置页

打开 **设置 → DuMate 模型**（也可从该插件条目的配置页进入）：

- **显示哪些模型**：逐项勾选并点「保存显示设置」。保存后 DSH 模型选择器只显示所勾选的模型；「显示全部模型」恢复默认。
- **刷新可用模型**：强制重新读取当前席位的网关模型列表。未保存的勾选会被新列表的已保存状态覆盖；刷新失败时会提示原因并显示回退清单。
- **能力状态**：模型行显示图片、思考、联网以及上下文/输出上限。状态来自网关 `/models` 的声明，不代表调用实测。
  - 图片：模型声明支持时会启用 DSH 图片输入；适配器通过附件服务读取图片并传给网关。
  - 思考：可切换 / 始终思考 / 不思考，以及网关声明的档位。声明了档位的模型会在 DSH 模型选择器中显示思考深度选项；选择会传入请求。
  - 联网：网关当前没有声明这类能力，统一显示「未声明」，不作推断。

> 注意：这个接入复用了桌面客户端登录态并请求 DuMate 的网关，不是公开的第三方模型 API。使用前请确保你的账号与单位允许此类调用；上游接口可能变化。本插件不会把成功回复视为企业资源点扣费已经确认。

环境变量（可选）：`DUMATE_USER_DATA_DIR` 覆盖桌面数据目录；`DUMATE_OPENCODE_CONFIG` 覆盖本地模型元数据文件；`DUMATE_DEVICE_ID` 覆盖设备标识。企业租户地址默认从 `auth.json` 读取。

## 数据、权限与风险

- 插件读取本机 DuMate 桌面数据目录里的 `auth.json` 与 `.cookie-key`，在内存中解密当前席位的 Cookie，并发送给 DuMate 的企业工作台或控制台以换取网关令牌。它不修改 DuMate 数据，不把 Cookie 或令牌写入项目文件。
- 对话内容、系统提示词、工具定义与结果、用户附加的图片会发送给 DuMate 网关。模型选择设置作为 DSH 插件配置保存在当前 profile。
- 插件没有调用积分或账单接口；成功回复不等于扣费归属已验证。请遵守适用的服务条款和组织规定。

## 验证

```sh
# 离线测试：不联网、不读真实登录态（需要 DSH Desktop 的运行时变量）
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test test/runtime.test.cjs test/provider.test.mjs

# 可选实网测试：会读取真实企业/个人桌面登录态并消耗少量资源点
DUMATE_LIVE_TEST=1 ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test/live-smoke.mjs

# 可选实网图片测试：使用临时 DSH 附件库和一张红色 PNG，经 qwen38-flash 识别颜色
DUMATE_LIVE_TEST=1 ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test/live-images.mjs
```

离线测试覆盖：企业登录文件解密、令牌换取与请求头、模型目录与能力字段、手动选择过滤、设置控制器与本地路由、图片 `image_url` 转换与失败处理、思考档位元数据与请求字段、文本流式转换、工具调用分片、401 刷新、离线固定回复及卸载清理。实网测试默认使用 `model-text`，发送一条「只回复：连接成功」，`DUMATE_SMOKE_MODEL` 可改模型。图片实网测试会消耗少量额度。

## 发布到 GitHub

项目没有构建步骤，JavaScript 源码就是可安装内容。创建空的 GitHub 仓库后，在本目录执行：

```sh
git init -b main
git add .
git commit -m "Initial release"
git remote add origin https://github.com/Mrneet/dsh-dumate-provider-lab.git
git push -u origin main
```

`.gitignore` 会排除 `refs/` 下的第三方参考源码、`node_modules`、`.DS_Store` 和 `*.tgz`。推送前运行 `pnpm pack` 可确认实际安装包只含运行文件。`package.json` 的 `repository`、`homepage` 和 `bugs` 已指向本仓库。

## 与参考插件的关系

- [dsh-connect-dumate](https://github.com/EricWang1358/dsh-connect-dumate)：提供了 DSH `registerAdapter` 的接入结构与本机 `auth.json` 解密方式。
- [magpie-dumate](https://github.com/R227BOUT/magpie-dumate)：提供了企业席位令牌端点、产品来源头、模型权限语义与桌面请求头的完整说明。

两者均为 MIT 项目；本实现沿用其思路，没有安装或依赖它们。当前只实测了**企业席位**的模型列表和一次文本请求。个人席位代码路径按参考实现编写，尚未实网验证；用量网关之外的计费归属未验证。
