# GenomeWallpaper

这是一个真实序列驱动的DNA动态壁纸。分为Windows独立便携版与Wallpaper Engine版本，两者共同适配共享科学核心和图形实现。Wallpaper Engine版本在Wallpaper Engine创意工坊名为《GenomeWallpaper · DNA双螺旋与基因序列》

当前是 Windows 独立便携预览版；源码与下载程序分别提供。

![GenomeWallpaper preview](docs/images/preview.png)

## 当前版本

支持本地GenBank/GBFF、FASTA和匹配的FASTA+GFF3导入，展示真实碱基、注释和计算结果。文件未声明单/双链时明确标注计算补链。

## 下载和使用

可运行程序请到本仓库的 Releases 页面查找预览附件；请下载便携版ZIP附件，完整解压后运行start-wallpaper.cmd。start-controller.cmd只打开控制窗口。GitHub的Source code(zip)是源码，不是可运行软件。独立便携版不需要安装WE、Node或SDK。

## 开发

源码位于apps/web、apps/windows和packages/core。依赖版本由pnpm-lock.yaml、global.json和native-dependencies.json固定。开发环境使用Node.js22.6或更高、pnpm和固定.NET SDK；普通使用者无需配置它们。源码上传本身不需要执行构建。

## AI辅助开发与贡献

项目使用AI辅助实现、调试和文档编写。见AI_USAGE.md与CONTRIBUTING.md。

## 许可

项目自身依法可授权的内容采用 **GenomeWallpaper No-Sale Source License 1.1**（LicenseRef-GenomeWallpaper-No-Sale-1.1）。允许使用、修改、免费分发及企业内部使用；禁止售卖软件或修改版，要求保留版权、完整 LICENSE、NOTICE 和第三方声明。独立收费支持或不出售软件副本/使用许可的服务没有被全面禁止。正式条款见 LICENSE，中文行为示例见 docs/licensing/LICENSE.zh-CN.md。

第 3A 条不向 Anthropic 及其规定的关联方和代理人授予使用权，包括抓取、训练和评测。不得明知供其自身使用而专门提供项目内容。普通用户仍可为自己的合规目的选择开发工具。
