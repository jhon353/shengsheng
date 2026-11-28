# 声声 (ShengSheng) · 私人本地 AI 练歌房

> 面向个人录唱与中文歌曲深度优化的本地 K 歌 Web 应用 —— 搜歌即自动提取伴奏、匹配并精准对拍歌词，戴上耳机开唱，唱完实时调音并导出高清翻唱作品。

![License: MIT](https://img.shields.io/badge/License-MIT-teal.svg)
![Python 3.11-3.12](https://img.shields.io/badge/Python-3.11%20%7C%203.12-blue.svg)
![React 18](https://img.shields.io/badge/React-18-61dafb.svg)
![FastAPI](https://img.shields.io/badge/FastAPI-Backend-009688.svg)

---

## 核心特性

- **搜歌直达官方完整 MV（支持中文简繁与半截歌名联想）**
  - 输入歌名或歌手实时弹出曲库联想，没打全也能自动补全；
  - 优先筛选 YouTube 官方频道完整 MV，过滤低质剪辑与残缺宣传片，低于 90% 歌名匹配率自动拦截；
  - 也支持直接粘贴 B站 / YouTube 链接，或拖拽上传本地 `MP3 / WAV / M4A / FLAC / MP4` 文件。
- **本地 AI 人声与伴奏分离 + 缓存秒开**
  - 内置 `Demucs` 自动拆出纯净伴奏与原唱双轨（Apple Silicon 自动开启 MPS GPU 加速，NVIDIA 显卡支持 CUDA）；
  - 处理完永久缓存到本地硬盘，下次点同一首歌直接秒开，无需重复等待。
- **词句级精准歌词对齐（不怕 MV 剧情前奏与哼唱）**
  - 自动提纯 MV 标题，简繁并行检索同步歌词，覆盖大量港台华语曲库；
  - 使用 `faster-whisper` 对分离人声做词句文本锚点对齐，跳过 MV 开头对白与前奏哼唱，将歌词精确钉在真正唱出词句的那一拍；
  - 也支持一键语音听写生成**逐字卡拉 OK 扫过**歌词，以及随时手动微调对拍或编辑 `.lrc`。
- **沉浸式练歌舞台**
  - 原比例 MV 画面同步播放（可随时开关），搭配前奏与长间奏 `3 · 2 · 1` 进唱倒数提示；
  - Web Audio 双轨精确同步，支持 **伴奏 / 导唱 / 原唱** 无缝切换；
  - 浏览器录制无损 PCM 干声（规避网页实时耳返延迟坑，带实时麦克风电平表）。
- **实时调音台 & 智能裁剪导出**
  - 唱完立刻进入调音台，支持 Web Audio 实时试听：**人声对拍偏移（-350ms ~ +350ms）**、人声/伴奏音量平衡、4 种声音空间混响（原声 / 录音棚 / KTV / 音乐厅）；
  - 导出时默认**只保留实际演唱片段**并在结束处自动做 2 秒平滑淡出（也可选择保留完整原长伴奏），输出 320kbps MP3 保存至「作品」。

---

## 工作流架构

```mermaid
flowchart LR
    A["搜歌 / 贴链接 / 本地文件"] --> B["音源与 MV 获取 (yt-dlp)"]
    B --> C["AI 双轨分离 (Demucs)"]
    C --> D["歌词匹配 + 词句文本对齐 (LRCLIB / Whisper)"]
    D --> E["Web Audio 双轨练唱 + 无损干声录制"]
    E --> F["浏览器实时试听对拍 & 混响"]
    F --> G["FFmpeg 混音裁剪导出 320k MP3"]
```

---

## 快速开始

### 环境要求

- **Python 3.11 或 3.12**（通过 [`uv`](https://docs.astral.sh/uv/) 自动管理，无需手动折腾环境）
- **Node.js 18+**（自带 `npm`）
- **无需手动安装 FFmpeg**：后端通过 `imageio-ffmpeg` 自动提供独立二进制（若系统已安装 `ffmpeg` 会优先使用系统版本）

### 一键启动

```bash
git clone https://github.com/jhon353/shengsheng.git
cd shengsheng
chmod +x start.sh
./start.sh
```

首次运行 `start.sh` 会自动创建 Python 虚拟环境并安装前后端依赖。启动完成后打开浏览器访问：

- **练歌页面**：`http://localhost:5173`
- **局域网访问**：启动脚本会自动打印本机局域网地址，同一 Wi-Fi 下手机/iPad 也能打开浏览（注意：非 `localhost` 访问浏览器麦克风需配置 HTTPS）。

> **首次拆伴奏提示**：第一次导入新歌时，后端会自动下载 `htdemucs`（约 80MB）和 `faster-whisper-base` 模型并缓存在本机，后续使用无需重复下载。

---

## 目录结构

```text
shengsheng/
├── start.sh                      # 一键安装依赖并启动前后端
├── backend/
│   ├── pyproject.toml            # Python 依赖清单（uv 管理）
│   ├── main.py                   # FastAPI 接口入口
│   ├── config.py                 # 路径配置与 FFmpeg 自动解析
│   ├── models.py                 # 数据模型定义
│   └── services/
│       ├── search.py             # 歌名联想、官方 MV 质量排序与 >=90% 匹配校验
│       ├── downloader.py         # 链接拉取、MV 保留与标题提纯
│       ├── separator.py          # Demucs 人声/伴奏分离（支持 MPS / CUDA / CPU）
│       ├── lyrics.py             # 简繁歌词检索、Whisper 词句文本对齐与逐字听写
│       ├── mixer.py              # FFmpeg 人声对拍、压缩混响与演唱片段自动淡出裁剪
│       └── pipeline.py           # 异步任务队列、本地元数据管理与内置示范曲
└── frontend/
    └── src/
        ├── App.tsx               # 主应用与导航
        ├── audio/                # Web Audio 双轨同步引擎、PCM 录音器、实时混音预览
        └── components/           # 搜歌推荐、练歌舞台、调音台、歌词管理、作品列表
```

---

## 可选环境变量

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `KTV_DEMUCS_MODEL` | `htdemucs` | 人声分离模型名称（如 `htdemucs`、`htdemucs_ft`） |
| `KTV_WHISPER_MODEL` | `small` | 点击「语音听写逐字歌词」时使用的 Whisper 模型大小（`base` / `small` / `medium`） |

---

## 使用建议

- **录唱时请佩戴耳机**：防止伴奏从扬声器漏进麦克风，保证后期调音清晰干净。
- **人声略慢半拍？**：浏览器录音普遍存在 50~150ms 固有延迟，在「调音台」把「人声对拍」滑块微调至 `-80ms` 左右即可严丝合缝。
- **只唱了副歌片段？**：导出时保持勾选「只保留演唱片段」，成品会自动裁去大段空伴奏并在结尾平滑淡出。

---

## 免责声明 (Disclaimer)

- 本项目为**纯本地运行的开源工具**，仓库本身不包含、不内置、也不对外提供任何受版权保护的音频、视频或歌词文件。
- 请仅将本项目用于**个人学习、技术研究与本地非商业娱乐**。使用本项目处理任何音视频资源时，请严格遵守您所在地区的版权法律法规及第三方平台的服务条款。
- 请勿将本项目直接部署为公开网站对外提供版权音视频抓取或分发服务。

---

## 致谢与协议

本项目基于以下优秀开源项目构建：[Demucs](https://github.com/facebookresearch/demucs)、[faster-whisper](https://github.com/SYSTRAN/faster-whisper)、[yt-dlp](https://github.com/yt-dlp/yt-dlp)、[FFmpeg](https://ffmpeg.org/)、[FastAPI](https://fastapi.tiangolo.com/)、[React](https://react.dev/)、[LRCLIB](https://lrclib.net/)。

本项目采用 [MIT License](LICENSE) 开源。
