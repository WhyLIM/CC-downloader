# CC Downloader

从 [虫虫钢琴](https://www.gangqinpu.com) 一键下载五线谱、简谱、MIDI、MusicXML 文件的 Web 工具。

> **仅供学习使用，严禁用于商业用途。**
>
> **滥用产生的一切后果由使用者承担，与本作者无关。**

## 功能

- 输入 gangqinpu.com 曲谱链接，自动抓取并转换
- 支持批量处理多个链接
- 输出格式：
  - **五线谱 PDF** — 通过 Playwright 渲染页面后打印为 A4
  - **简谱 PDF** — 切换简谱模式后同上
  - **MIDI (.mid)** — 从 ccmz 文件解析并写入标准 MIDI Format 1
  - **MusicXML (.musicxml)** — 从同一数据源转换为 MusicXML 4.0
- 下载文件自动过期清理，支持手动清理
- 支持单文件下载和 ZIP 打包下载

## 技术栈

| 组件 | 技术 |
| --- | --- |
| 后端 | Node.js + Express |
| 页面渲染 | Playwright (Chromium headless) |
| HTML 解析 | Cheerio |
| ZIP 处理 | JSZip |
| 前端 | 原生 HTML/CSS/JS |

## 项目结构

```
├── server.js              # Express 服务器，API 路由
├── public/
│   └── index.html         # 前端页面
├── src/
│   ├── index.js           # 主流程：串联抓取 → PDF → ccmz 解析
│   ├── scraper.js         # 抓取页面，提取 iframe src 和标题
│   ├── pdf.js             # Playwright 渲染并生成 PDF
│   ├── ccmz.js            # 下载并解析 ccmz 文件（v1/v2）
│   ├── midi.js            # midi.json → 标准 .mid 文件
│   ├── musicxml.js        # midi.json → MusicXML 4.0
│   └── utils.js           # 工具函数（VLQ 编码、文件名清理等）
└── package.json
```

## 快速开始

### 环境要求

- Node.js ≥ 18
- pnpm ≥ 10（`corepack enable` 后可用，项目已通过 `packageManager` 字段固定版本）
- 系统需安装 Chromium 依赖（Playwright 自动处理）

### 本地运行

```bash
# 克隆仓库
git clone git@github.com:WhyLIM/CC-downloader.git
cd CC-downloader

# 安装依赖
pnpm install

# 安装 Playwright 浏览器
pnpm exec playwright install --with-deps chromium

# 启动服务
pnpm start
```

服务启动后访问 `http://localhost:3000`。

## API

### `POST /api/download`

提交链接并获取文件。

```json
{
  "urls": ["https://www.gangqinpu.com/juantop/12345.htm"],
  "types": ["staff", "jianpu", "midi", "musicxml"],
  "cleanupMinutes": 60
}
```

返回：

```json
{
  "results": [
    {
      "success": true,
      "folder": "曲名",
      "files": [
        { "name": "曲名-五线谱.pdf", "url": "/downloads/曲名/曲名-五线谱.pdf", "size": 123456 }
      ]
    }
  ]
}
```

### `GET /api/download/:folder/zip`

打包下载指定文件夹，支持 `?types=staff,jianpu` 过滤。

### `POST /api/zip-all`

打包下载多个文件夹。

```json
{ "folders": ["曲名A", "曲名B"], "types": ["staff", "musicxml"] }
```

### `POST /api/cleanup`

手动清理所有下载文件。

## 部署

### VPS 部署（推荐）

```bash
# 安装 PM2
pnpm install -g pm2

# 启动
pm2 start server.js --name gangqinpu-downloader
pm2 save
pm2 startup
```

### GitHub Actions 自动部署

项目已包含 `.github/workflows/deploy.yml`，推送到 `main` 分支会自动通过 SSH 部署到 VPS。需在 GitHub 仓库设置以下 Secrets：

| Secret | 说明 |
| --- | --- |
| `VPS_HOST` | 服务器 IP |
| `VPS_USERNAME` | SSH 用户名 |
| `VPS_SSH_KEY` | SSH 私钥 |
| `VPS_PORT` | SSH 端口 |
| `VPS_PROJECT_PATH` | 项目路径 |


