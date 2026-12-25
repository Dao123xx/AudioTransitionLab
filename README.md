# 丝滑一下 · 音频转场实验室 (AudioTransitionLab)

**像给画面加出入场动画与转场一样，一键给 BGM / 音效加 100 种专业出场、入场与剪辑点无缝衔接。**

基于抖音、小红书、B站高点赞量音频剪辑教程（98 万赞级“音乐自然断尾/邪修衔接”）拆解提炼，全部采用 **48kHz 32-bit Float DSP 实时算法**（零第三方 npm 依赖，0 Token 运行）：

- **50 个出场收尾预设 (Out)**：电影感混响断尾、黑胶刹车骤停、TapeFi 同款刹车+混响、潜入水下闷音、口播让位柔退、节奏回声消散、三连卡点、电话挂断、耳鸣失聪、声场左右甩出等。
- **25 个入场开篇预设 (In)**：电影倒放吸气（Reverse Reverb Swell）、破水而出、推门走入派对、高通落低音炸场、黑胶启动加速、收音机调频接通、像素解码开机等。
- **25 个双轨衔接转场 (Transition A → B)**：等功率丝滑叠化、DJ 低通/高通桥接、混响雾气冲刷（跨曲风急救）、混响尾音+倒放吸气、气浪抽吸+低频冲击掩蔽、黑胶急刹切新歌等。
- **渐进式 PM 级交互**：默认首屏只展示「🔥 热门精选 Top 8」，支持按剪辑场景胶囊筛选、中文情绪搜索、收藏夹置顶与 A/B 实时对比试听。
- **Agent 原生**：内置 CLI 与标准 MCP Server（`audiolab mcp`），可直接接入各类视频剪辑 Agent。

## 本地运行
```bash
git clone https://github.com/Dao123xx/AudioTransitionLab.git
cd AudioTransitionLab
node bin/audiolab.mjs ui
```

## 云端部署（Docker / Railway）
内置 `Dockerfile`（`node:22-slim` + `ffmpeg`），云端模式（`AUDIOLAB_CLOUD=1`）自带合成演示双轨音频，打开公网链接即可零上传试听全部 100 种效果。
