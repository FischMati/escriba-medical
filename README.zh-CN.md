<div align="center"><a href="README.md">English</a><span> · </span><a href="README.fr.md">Français</a><span> · </span><a href="README.de.md">Deutsch</a><span> · </span><a href="README.es.md">Español</a><span> · </span><a href="README.pt-BR.md">Português (Brasil)</a><span> · </span><a href="README.it.md">Italiano</a><span> · </span><a href="README.ja.md">日本語</a><span> · </span><strong>简体中文</strong><span> · </span><a href="README.ar.md">العربية</a><span> · </span><a href="README.tr.md">Türkçe</a><span> · </span><a href="README.vi.md">Tiếng Việt</a><span> · </span><a href="README.ru.md">Русский</a><span> · </span><a href="README.uk.md">Українська</a></div>
<br />

<p align="center"><a href="https://yogurt.so?utm_source=github&utm_medium=readme&utm_campaign=yogurt"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-banner-app-dark.webp"><img src="docs/assets/readme-banner-app-light.webp" width="880" alt="Yogurt。无需机器人入会的 AI 会议笔记。应用中显示一场产品发布筹备会，提问面板已打开。"></picture></a></p>

<div align="center"><strong>Yogurt</strong></div>
<div align="center">保护隐私的 AI 会议笔记，无需机器人加入通话。<br />Granola、Otter 和 Fireflies 的免费开源替代方案。</div>
<br />
<div align="center">
<a href="https://yogurt.so?utm_source=github&utm_medium=readme&utm_campaign=yogurt">官网</a>
<span> · </span>
<a href="https://github.com/FrigadeHQ/yogurt">GitHub</a>
</div>

<div align="center"><sub><i>本文译自<a href="README.md">英文 README</a>。如有出入，以英文版为准。</i></sub></div>

## 简介

Yogurt 录下麦克风和通话中的声音，然后在你的 Mac、Windows 或 Linux 电脑上转写并生成摘要。它能标出 Zoom、Teams 和 Meet 中发言人的姓名，也能综合多场会议的内容回答问题，并注明出处。

## 为什么做 Yogurt

我们聊了什么，应该由我们自己掌握。记好会议笔记，不该依赖第三方服务器，也不该需要账号。因此，我们做了 Yogurt，让录音、转写和总结都在你自己的电脑上完成。它会在下载模型、检查更新以及你选择分享笔记时联网。

## 认识 Yogurt

https://github.com/user-attachments/assets/0d5ea4bd-7c03-4f00-9da4-a591dcf5c482

## 下载

Yogurt 的 [Mac](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-mac-arm64.dmg)、[Windows](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-windows-x64-setup.exe) 和 [Linux](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-linux-x86_64-setup.AppImage) 版均可免费使用。

在 Mac 上，也可以通过 [Homebrew](https://brew.sh) 安装。

```sh
brew install --cask frigadehq/yogurt/yogurt
```

## 主要功能

- **实时转写。** Yogurt 录下通话，边听边将发言转成文字。
- **会议摘要。** Yogurt 将讨论内容和你随手记下的笔记一起整理成摘要。
- **默认保护隐私。** 音频和转写稿保存在你的电脑上，AI 处理也在本机完成。
- **免费开源。** 无需账号即可使用 Yogurt。
- **标注发言人。** 在 Mac、Windows 和 Linux 上，Yogurt 都能标出 Zoom、Teams 和 Meet 中发言人的姓名。
- **多语言。** 如果会议只用一种语言，可以从 99 种语言中选定一种。也可以选择“自动”，按通话双方各自使用的语言转写，有人中途切换语言也能跟上。
- **录音提醒。** 检测到受支持的通话开始时，Yogurt 会询问是否录音。
- **回答附带出处。** Yogurt 能综合多场会议的内容回答问题，并提供出处链接。
- **文件夹与搜索。** 你可以按文件夹查找会议，也可以搜索标题、笔记或转写稿。
- **复制与导出。** 你可以复制笔记或转写稿，也可以将两者都保存为 Markdown。
- **本地 MCP 服务器。** 启用后，电脑上的应用可以读取你的笔记、转写稿、已保存的音频，以及每场会议的日历信息（参会者的姓名和邮箱）。
- **自动停止录音。** 默认情况下，Yogurt 检测到通话结束就会停止录音。如果是通过“新建笔记”手动开始的录音，Yogurt 会先询问是否停止，因为你录的可能不是通话。

## 观看演示

https://github.com/user-attachments/assets/da16b894-beb1-491a-89e1-fd10666dc9b8

## 工作原理

1. **录音。** 开始录制麦克风和通话中的声音，期间可以随手记笔记。
2. **转写。** Yogurt 使用 whisper.cpp，在支持的 Mac 上还会使用 Apple SpeechAnalyzer。
3. **总结与提问。** Yogurt 通过 llama.cpp 在本地运行开放权重模型。

除非你分享笔记，否则会议数据都保存在本地，Yogurt 会联网下载模型和检查更新。

<details><summary>会议、录音、设置和模型保存在哪里？</summary>

- Mac 使用 `~/Library/Application Support/Yogurt`。
- Windows 使用 `%APPDATA%\Yogurt`。
- Linux 默认使用 `~/.config/Yogurt`，如果设置了 `$XDG_CONFIG_HOME`，则使用 `$XDG_CONFIG_HOME/Yogurt`。

</details>

## 常见问题

<details><summary><strong>需要什么配置的电脑？</strong></summary>

<br>

> 搭载 Apple silicon 的 Mac 需要 macOS 14.4 或更高版本，64 位 Windows 电脑需要 Windows 10（版本 2004）或更高版本，64 位 Linux 电脑需要 Ubuntu 22.04 或更高版本。各平台均需至少 8 GB 内存。如果电脑无法实时转写，Yogurt 会在每场会议结束后立即开始转写。在 Windows 和 Linux 上，你可以通过私密日历链接连接日历。

</details>

<details><summary><strong>Yogurt 会加入我的会议吗？</strong></summary>

<br>

> 不会。Yogurt 录制的是麦克风和电脑播放的声音。没有机器人加入通话，请主动告知其他参会者你正在录音。

</details>

<details><summary><strong>录音会保存吗？</strong></summary>

<br>

> 默认会保存音频，你可以在设置中关闭此选项，对之后的会议生效。

</details>

<details><summary><strong>Yogurt 免费吗？</strong></summary>

<br>

> 免费。Yogurt 是采用 MIT 许可证的免费开源软件。无需账号即可使用。

</details>

<details><summary><strong>Yogurt 可以离线使用吗？</strong></summary>

<br>

> 可以。AI 模型只需下载一次，之后就能在你的电脑上离线转写并生成摘要。

</details>

<details><summary><strong>Yogurt 会用我的会议内容训练 AI 吗？Yogurt 的工作人员能看到这些内容吗？</strong></summary>

<br>

> 都不会。录音、转写稿和笔记都保存在你的电脑上，AI 模型也在你的电脑上运行，不会从你的会议中学习。Yogurt 的工作人员无法读取这些内容。唯一可能传到我们这里的是你选择创建的分享链接。该副本会先在你的电脑上加密，密钥绝不会传到我们的服务器。Yogurt 也会联网下载模型、检查更新、读取你添加的日历链接，以及在你连接 Granola 后获取你的 Granola 笔记。

</details>

<details><summary><strong>Yogurt 适合用于保密会议吗？</strong></summary>

<br>

> Yogurt 将你的会议保存在你的电脑上。音频从不上传，转写和生成摘要也都离线完成。除非你为会议创建分享链接，否则会议中的任何内容都不会传到我们这里。因此，它适合客户通话、心理咨询、法律事务和董事会会议等不能将音频发送到云服务的场合。你也可以在**设置**中关闭音频保存功能，Yogurt 的源代码公开，任何人都可以核查它的实际行为。录音前请告知对方，并在法律要求的情况下征得同意。分享链接不适合用于分享患者病历或其他受监管的信息。

</details>

<details><summary><strong>需要多少内存？</strong></summary>

<br>

> 至少 8 GB。初始设置时，Yogurt 会检查电脑配置，选出本机能流畅运行且效果最好的转写模型和笔记模型。如果内存达到 16 GB 或更多，Yogurt 通常能运行更大的笔记模型，生成质量更好的笔记。不需要显卡：没有显卡时，Yogurt 会用处理器运行。

</details>

<details><summary><strong>可以把已有的录音整理成笔记吗？</strong></summary>

<br>

> 可以。点击**上传文件**，添加 MP3、M4A 或 WAV 格式的录音。和实时会议一样，Yogurt 会在你的电脑上转写录音并生成笔记。

</details>

<details><summary><strong>可以针对所有会议一起提问吗？</strong></summary>

<br>

> 可以。使用**提问**功能，你可以针对一场会议、一个文件夹或全部会议提问，例如“我们最后是怎么定价的？”回答会标明出自哪些会议，整个过程都在你的电脑上完成。

</details>

<details><summary><strong>转写准确度和云端转写相比如何？</strong></summary>

<br>

> Yogurt 使用 NVIDIA 的 Parakeet 转写英语和其他 24 种欧洲语言，其余语言使用 Whisper，准确度接近云端转写。如果电脑运行 Parakeet 太慢，Yogurt 会使用较小的 Whisper 模型，转写错误会多一些，尤其是在转写英语以外的语言时。你可以将姓名和词语加入自定义词表，让转写稿采用正确的写法。

</details>

<details><summary><strong>初始设置需要下载多少数据？</strong></summary>

<br>

> 下载量取决于电脑配置。Yogurt 会先配置转写功能，再下载为你的电脑选定的笔记模型。初始设置完成后即可录音，笔记模型下载完成后即可离线生成笔记和提问。

</details>

<details><summary><strong>如何连接我的 AI 助手应用？</strong></summary>

<br>

> 在**设置 → AI 应用**中开启访问权限，复制辅助程序命令，然后在助手应用中用这条命令添加本地 MCP 服务器。访问权限默认关闭。助手应用可以读取会议及其日历信息（日历事件、参会者姓名和邮箱），也能读取笔记和转写稿，但无法修改这些内容。它可能会将读取的内容发送给自己的在线模型。在 Yogurt 中关闭访问权限后，助手应用就无法继续读取。

</details>

<details><summary><strong>其他应用可以通过 MCP 读取我的笔记吗？</strong></summary>

<br>

> 访问权限默认关闭，需要在**设置 → AI 应用**中手动开启。应用对会议（包括日历事件、参会者姓名和邮箱）、笔记和转写稿只有读取权限。Mac 和 Linux 使用位于用户配置目录中的套接字，权限为 `0600`，只有你的用户账号可以打开。Windows 使用命名管道，每次启动时都会生成新的随机名称，该名称仅保存在你的用户配置目录中。访问权限开启后，由于没有按应用分配的令牌，任何以你的账号运行的应用都可以读取这些内容。设置中会列出已连接的应用，名称由各应用自行提供。

</details>

<details><summary><strong>Yogurt 使用哪些 AI 模型？</strong></summary>

<br>

> Yogurt 使用 Parakeet TDT 0.6B v3（NVIDIA，CC BY 4.0）转写它支持的 25 种语言，其余语言使用 Whisper，两者都通过 whisper.cpp 运行。Whisper 使用 large-v3-turbo 还是更小的模型，取决于电脑配置。在支持的 Mac 上，Apple SpeechAnalyzer 提供实时转写，最终保存的转写稿由 Parakeet 或 Whisper 生成。会议结束后，Yogurt 通过 sherpa-onnx 和 ONNX Runtime 运行 TitaNet Large（NVIDIA，CC BY 4.0），根据声音区分通话另一端的不同发言人。生成摘要和回答问题时，Yogurt 会根据硬件配置，从 Gemma 4、gpt-oss 或 Qwen3 系列中选择一个开放权重模型，通过 llama.cpp 在本地运行。应用基于 Electron，无需账号。

</details>

<details><summary><strong>Yogurt 支持哪些语言？</strong></summary>

<br>

> **发言语言**默认仅使用英语。要使用其他语言，可以在**设置 → 录音与笔记 → 语言**中选择**其他语言**，也可以在录音前或录音时，从笔记下方的**英语**菜单中选择。初始选项为**自动**，Yogurt 会自动识别发言语言。如果会议始终使用同一种语言，可以直接从列表中的 99 种语言里选定一种。选定后，Yogurt 就会固定使用该语言转写，避免因误判而把某句话转写成另一种语言。
>
> 在自动模式下，通话双方可以各说各的语言，即使有人在会议中途切换语言，Yogurt 也能跟上。摘要使用会议的主要语言，或你在**设置 → 摘要语言**中选定的语言。使用“提问”时，回答会采用你提问所用的语言。设置中还有 32 种界面语言可选。

</details>

<details><summary><strong>Yogurt 支持哪些通话应用？</strong></summary>

<br>

> Yogurt 会录制麦克风和系统音频，因此可以录制任何应用中的通话。Yogurt 能自动检测 Zoom、Teams 和 Meet 通话。在 Mac 上，如果通话应用显示当前发言人，授予辅助功能权限后，Yogurt 还可以读取发言人的姓名。

</details>

<details><summary><strong>Yogurt 支持说话人分离和说话人识别（speaker diarization / speaker recognition）吗？</strong></summary>

<br>

> 支持，用于线下会议。用一个麦克风录制会议室时，Yogurt 会在会后根据声音区分不同的人（说话人分离），并标记为Speaker 1、Speaker 2 等。通话中，你这边和对方本来就是分开录制的，名字来自 Zoom、Teams 和 Meet；如果通话应用没有显示谁在说话，这一行会显示为“对方”。全部在你的电脑上运行，只需一个约 100 MB 的小模型，会议结束后不会保存任何声音。可以在**设置**中打开或关闭**区分发言人**。

</details>

<details><summary><strong>Yogurt 怎么知道通话开始了？</strong></summary>

<br>

> 它会检查哪些应用正在使用麦克风。对于浏览器中的通话，它还会查看标签页标题，或检查当前时间前后是否有带通话链接的日历事件。检测到通话后，Yogurt 会询问是否录音，只有你确认后才会开始。

</details>

<details><summary><strong>如何连接日历？</strong></summary>

<br>

> 在 Mac 上，请在设置中允许访问日历。Yogurt 会读取电脑上已有的日历，你可以选择显示哪些日历。无需在 Yogurt 中登录日历账号。

</details>

## 支持

- [帮助文档](docs/README.md)
- [Discord](https://yogurt.so/discord)
- [报告问题](https://github.com/FrigadeHQ/yogurt/issues)

## 开发

- [在本地构建和运行](docs/building.md)
- [贡献指南](CONTRIBUTING.md)

---

由 [Frigade](https://frigade.com?utm_source=github&utm_medium=readme&utm_campaign=yogurt) 开发，采用 [MIT 许可证](LICENSE)。