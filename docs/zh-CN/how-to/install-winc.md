# 安装 Winc 插件

Winc 支持使用一个 Winc **代码插件**。插件进程是一个独立可执行程序，经 stdin/stdout 接收 Winc 的编辑器事件，并同时持有 Pi 连接的本地 WebSocket 服务器。它写入与其他集成相同的 lock file，因此 Pi 不需要任何 Winc 专用配置。

## 前置条件

- 已安装 [`pi`](https://github.com/earendil-works/pi-coding-agent) CLI。
- 已安装 Pi 包：`pi install npm:pi-x-ide`。
- Winc 0.4.0 或更新版本。
- 一份 Winc 插件包：可以直接从 Git 地址 `https://github.com/balaenis/pi-x-ide.git` 安装，或使用下面构建的平台 ZIP。

插件运行时不需要 Node.js。只有从本仓库构建 ZIP 时才需要 Node.js、Bun 和 mise。

## 从 Git 地址安装

Winc 可以克隆本仓库，找到 `plugins/winc`，并下载适用于当前系统和架构的独立可执行程序。

1. 在 Winc 中打开 **Settings → Plugins → Add Plugin → 从 Git 地址安装**。
2. 输入：

   ```text
   https://github.com/balaenis/pi-x-ide.git
   ```

3. Winc 克隆默认分支，并用 `plugins/winc/plugin.json` 中的 SHA-256 校验下载的二进制压缩包。
4. 启用 **Pi × IDE** 并批准权限。

从 Git 安装会从 `winc-binaries` 发布下载二进制归档。该发布及其资产由发布工作流创建。在它存在之前，Winc 的 **添加插件**安装（Git、目录或 ZIP）无法下载二进制。发布前本地开发时，请先构建插件，再用 **加载开发插件** 加载 `plugins/winc`，或把该目录连同 `.winc-bin` 目录复制到 Winc 的插件目录。

## 构建插件 ZIP

在本仓库中运行：

```bash
mise run package:winc-plugin
```

命令把 `src/winc/main.ts` 编译成独立可执行程序，在 `dist/winc-binaries/` 下写出供 `main.binaries` 使用的按内容寻址的二进制归档，并写出一个自包含的插件 ZIP：

```
dist/winc-plugin/pi-x-ide-winc-<platform>-<arch>.zip
```

同时把当前宿主机的可执行程序放入 `plugins/winc/.winc-bin/pi-x-ide-winc`（Windows 上为 `.exe`）。要构建全部受支持目标，运行 `mise run package:winc-plugin:all`。受支持的目标为 `macos-arm64`、`macos-x64`、`linux-arm64`、`linux-x64`、`windows-arm64`、`windows-x64`。构建全部目标时还会更新 `plugins/winc/plugin.json` 中 `main.binaries` 的归档地址、SHA-256 和大小；改变二进制内容的代码改动应与更新后的清单一起提交。

## 从 ZIP 压缩包安装

1. 启动 Winc。如果没有 **Settings → Plugins**，先在 **Settings → Modules** 中启用 **Plugins**。
2. 打开 **Settings → Plugins**，选择 **添加插件 → 选择 ZIP 压缩包**。
3. 选择适用于本机的插件 ZIP，例如 `pi-x-ide-winc-windows-x64.zip`。由于清单声明了 `main.binaries`，Winc 会在安装期间从 `winc-binaries` 发布下载匹配的二进制归档。
4. 启用 **Pi × IDE** 并批准权限：启动插件自带的程序，以及读取当前工作区内的文件。

开发插件时，运行 `mise run package:winc-plugin` 后也可以用 **加载开发插件** 原地加载 `plugins/winc`（此时其 `.winc-bin` 目录已有可执行程序）。

启用插件不会立即启动进程。窗口中有文本文档打开时，进程才会启动。

## 验证连接

1. 在 Winc 中打开一个本地项目目录。
2. 打开文件并选中一段文字。
3. 在同一项目目录的终端中启动 Pi：

   ```bash
   pi
   ```

4. Pi widget 应显示文件和范围：

   ```
   ⧉ ⇡ foo.ts#L10-L20
   ```

如果 widget 不出现，见[排查连接问题](troubleshoot-connection.md)。Winc 会把插件启动错误写入插件输出记录：在命令面板运行 **Pi × IDE: 查看输出**。

## 附加选区

在 Winc 中选中文字后，可以：

- 在 Winc 编辑区按 `Ctrl+Alt+K`（macOS：`Cmd+Option+K`），或
- 在编辑区右键选择 **将选区附加到 Pi**，或
- 切到 Pi TUI 按 `Ctrl+Alt+K`。

Pi 把 `@relative/path#Lx-Ly` 插入输入框，并缓存选中文字供下一条消息使用。没有选中文字时也可以附加：Pi 插入 `@relative/path`，只发送文件级上下文。

当前没有已保存的工作区文件时，插件会显示一条 Winc 提示，要求先打开这样的文件。

## 追踪方式

插件清单声明 `main.documents: ["*"]`，所以 Winc 在文本文档打开时启动插件进程，并发送文档快照和增量修改。进程还发送 `winc/watchSelection`，接收 `winc/selectionChanged` 事件以跟踪光标和选区。

Winc 位置从 1 起计数，列按 Unicode 标量计。插件把它们转换为 Pi 的 0 基行号和 UTF-16 character 偏移，从已跟踪的文档中截取选区文字，并通过本地 WebSocket 向 Pi 广播 `selection_changed`、`selection_cleared` 或 `at_mentioned`。缓存文档版本与选区事件不符时，或者触发附加时，插件用 `winc/getEditor` 请求最新快照。

打开本地工作区目录期间，插件写入 `~/.pi/pi-x-ide/lock/winc-<pid>-<port>.lock`。收到 `winc/exit` 或 stdin 关闭时删除 lock，并每 15 分钟刷新一次。

## 限制

- **按平台打包。** 每个插件 ZIP 和二进制归档只包含适用于一种系统和架构的可执行程序。从 Git 安装时会自动选择匹配的归档；使用 ZIP 时请选择与运行 Winc 的机器匹配的一份。更新时请安装新的 ZIP 或从 Git 重新安装。
- **仅支持本地工作区。** SSH 等远程工作区没有本地 `path`，插件不为它们写入 lock file。`path: null` 的远程条目（包括附加的远程目录）会被忽略。
- **工作区范围。** Winc 只允许插件访问已打开工作区内的文件。工作区外的活跃文件不会产生选区快照。
- **大文档。** Winc 向插件提供最大 16 MiB 的编辑器文本。更大的文件无法取得选区文字；如果活跃路径已知，Pi 仍可显示当前文件，范围为空。
- **不支持诊断 Quick Fix。** 此集成中 Winc 不向代码插件暴露语言服务器诊断。
- **不支持自动安装。** Winc 没有相当于 `code --install-extension` 的命令。请手动安装或加载插件 ZIP 或目录。
