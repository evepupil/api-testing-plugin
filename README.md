# API Capture Inspector (WXT + MV3)

一个基于 WXT 的 Chromium 扩展，用于按标签页捕获接口请求，并在页面右下角悬浮面板中查看请求详情。

## 已实现功能

- 按当前标签页开始/停止捕获
- 悬浮按钮显示捕获状态与请求数量
- 面板展示请求列表（方法、URL、状态码、耗时）
- 详情查看：
  - 请求头
  - 请求体
  - 返回头
  - 返回体
- 请求勾选与全选
- 按需导出 JSON（支持勾选请求头/请求体/返回头/返回体，默认勾选请求头、请求体、返回体）
- 关键词搜索（URL/方法/状态）
- 清空当前标签页捕获数据

## 技术栈

- WXT
- Manifest V3
- `chrome.debugger` + CDP `Network` 事件
- TypeScript

## 本地开发

```bash
npm install
npm run dev
```

## 构建

```bash
npm run build
```

产物位于 `.output` 目录。

## 安装到浏览器（开发者模式）

1. 运行 `npm run build`
2. 打开 Chrome/Edge 扩展管理页
3. 启用「开发者模式」
4. 选择「加载已解压的扩展程序」
5. 选择 `.output/chrome-mv3` 目录

## 当前限制

- 响应体在部分场景可能不可用（如流式、特殊协议等）
- 大体积 body 会被截断存储
- 仅适配 Chromium 内核（Chrome/Edge）
