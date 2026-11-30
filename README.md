# QScode

![QScode banner](docs/banner.jpg)

**本地小参数模型聚合工作台。** 把 Ollama 本地模型和各类 OpenAI 兼容 API 收进同一个界面，支持对话、带工具的文件工作区、模型下载，以及可以长时间自主运行的「永动」Agent。

![platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0f766e)
![node](https://img.shields.io/badge/node-%E2%89%A518-2dd4bf)
![ollama](https://img.shields.io/badge/ollama-0.5%2B-14b8a6)
![offline](https://img.shields.io/badge/offline-first-0ea5e9)

数据、模型和会话全部留在本机，不经过任何中转服务。

## 功能

- **模型广场 / 仓库 / 下载任务**：按厂商筛选和搜索模型，一键下载、查看进度、管理本地仓库。
- **对话**：本地模型与云端 API 统一会话，支持联网搜索、深度思考、多会话管理。
- **工作**：给模型开一个文件工作区，开启「能力」后由模型自己规划步骤、调用工具，执行时间线可回看。
- **永动 Agent**：给定一个长期目标，Agent 自动执行「计划 → 调用工具 → 观察 → 复盘」循环，状态落盘、可暂停续跑。
- **API 接入**：管理多个 OpenAI 兼容供应商（Base URL / Key / 模型列表），Key 只保存在本机。

## 界面

| 模型广场 | 对话 |
| --- | --- |
| ![模型广场](docs/screen-plaza.png) | ![对话](docs/screen-chat.png) |

**工作模式**：左侧会话、中间对话、右侧工作区与工具开关。

![工作](docs/screen-work.png)

## 快速开始

### 方式一：便携版（推荐，无需安装任何环境）

1. 到 [Releases](https://github.com/Qs277/QScode/releases) 下载 `QScode-win64.zip`；
2. 解压到任意目录（路径不要有空格也可以，但建议纯英文路径）；
3. 双击 `启动.bat`。

包里已内置 Node 运行时和 Ollama，首启动会自动拉起 Ollama（`127.0.0.1:11530`）并打开界面。

> 模型不随包提供。打开后到「模型广场」下载一个（例如 `qwen3:4b`，约 2.5 GB），或在「API 接入」里填云端供应商。
>
> 便携包内置 CPU / CUDA 12 / Vulkan 运行库；AMD ROCm 与 CUDA 13 未打包，需要时可从 [Ollama 官方发布页](https://github.com/ollama/ollama/releases) 下载后放进 `ollama\lib\ollama\`。

### 方式二：源码启动（自动补齐运行时）

需要 Windows 10/11 和 PowerShell 5.1+，不要求预装 Node 或 Ollama。

```bat
git clone https://github.com/Qs277/QScode.git
cd QScode
启动.bat
```

`启动.bat` 检测到缺少 `runtime\node.exe` 或 `ollama\ollama.exe` 时，会调用 `scripts\bootstrap.ps1` 从 nodejs.org 与 GitHub Releases 下载并解压（约 1 GB，仅首次）。

### 方式三：已有 Ollama

```bat
set OLLAMA_BASE=http://127.0.0.1:11434
node web\server.js
```

默认端口 `8787`，用 `PORT` 环境变量修改；`启动.bat` 使用 `11520`。浏览器打开对应地址即可。

## 目录结构

```
web/
  server.js        本地服务、模型代理、工具与 API 路由
  hub.html         单文件界面
  autonomy.js      「永动」Agent 运行时（计划 / 执行 / 落盘）
scripts/
  bootstrap.ps1    下载 Node 运行时与 Ollama（首次运行 / 打包共用）
  build-portable.ps1  组装 dist\QScode-win64.zip
启动.bat            便携启动器（缺运行时会自动下载）
启动.vbs            无窗口启动
```

## 打包便携版

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-portable.ps1
```

产物为 `dist\QScode-win64.zip`，内容与 Releases 中的一致。构建完成后到 GitHub 仓库的 Releases 页面新建版本并上传该 zip 即可。

## 配置与数据

| 路径 | 说明 |
| --- | --- |
| `providers.json` | API 供应商配置，**可能包含 Key**，已在 `.gitignore` 中排除 |
| `models/` | 本地 Ollama 模型 |
| `ollama/`、`runtime/` | 便携运行时，不入库 |
| `autonomy/` | 永动任务记录、事件流与沙箱目录 |
| `profile/`、`workspace/` | 浏览器配置与工作区文件 |

`providers.json`、`workspace_dir.txt`、日志和临时文件都不会被提交。

## 安全说明

- 服务只监听 `127.0.0.1`，不对局域网开放。
- 「工作」与「永动」模式具备文件读写和命令执行能力，请只在可信环境使用，并按需设置预算与权限边界。
- 云端调用直接由本机发往你填写的 Base URL，不经过 QScode 的中转。

## 常见问题

**启动后没有模型？** 模型不随包分发，去「模型广场」下载，或在「API 接入」配置云端模型。

**11530 端口被占用？** 说明已有 Ollama 在跑，`启动.bat` 会直接复用；也可以改用方式三并指定 `OLLAMA_BASE`。

**下载中断？** 重新双击 `启动.bat` 或执行 `powershell -ExecutionPolicy Bypass -File scripts\bootstrap.ps1`，已完成的文件会跳过。
