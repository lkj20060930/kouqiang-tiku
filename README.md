# 刷题站

纯静态刷题网站，无后端、无数据库、无登录。题库是一个 JSON 文件，做题记录存在浏览器里。
支持 PWA：部署到 HTTPS 后可以「添加到主屏幕」，题目缓存到本地，没网也能刷。

## 本地预览

双击 `start.bat`，浏览器自动打开 <http://localhost:8000>。

> 不要直接双击 `index.html`。浏览器在 `file://` 协议下会拦截读取 JSON，页面会提示「题库加载失败」。

## 局域网：手机在同一 WiFi 下访问

在 `quiz-site` 文件夹的地址栏输入 `cmd` 回车，执行：

```
start.bat lan
```

然后查本机 IP：

```
ipconfig
```

找到「IPv4 地址」，比如 `10.107.142.253`，手机浏览器打开 `http://10.107.142.253:8000`。

注意：

- 电脑必须开着且不睡眠
- 手机和电脑必须在同一个 WiFi
- 很多路由器开了「AP 隔离」，同一 WiFi 下设备互不可见，这种情况只能改用下面的公网部署
- IP 由路由器分配，重启后可能变化

## 部署到 GitHub Pages（推荐，手机随时随地可用）

### 方式一：网页上传，不用命令行

1. 在 GitHub 新建一个仓库，例如 `quiz`，设为 Public
2. 把 `quiz-site` 里的**所有文件和文件夹**拖进仓库上传
   （至少要有：`index.html`、`style.css`、`manifest.json`、`sw.js`、`.nojekyll`、`data/`、`src/`、`icons/`）
3. 仓库 → Settings → Pages → Source 选 `Deploy from a branch`
   → Branch 选 `main`、目录选 `/(root)` → Save
4. 等 1~2 分钟，访问 `https://你的用户名.github.io/quiz/`

### 方式二：命令行推送

仓库已经在本地初始化好了，只需要接上你的远程仓库：

```bash
cd quiz-site
git remote add origin https://github.com/你的用户名/quiz.git
git push -u origin main
```

推送时会弹出浏览器让你登录 GitHub，授权后自动完成。
推完再去仓库的 Settings → Pages 按上面第 3 步开启。

### 部署后

- 手机上打开那个 `github.io` 网址
- **iOS Safari**：分享按钮 → 「添加到主屏幕」
- **Android Chrome**：菜单 → 「安装应用」或「添加到主屏幕」

装到主屏幕后是全屏的，没有地址栏，用起来接近原生 App。

**注意**：`localhost` 上刷的题和 `github.io` 上的记录是两份，不互通（localStorage 按域名隔离）。正式用之前不用纠结本地记录。

## 加题

打开 `data/questions.json`，它是一个数组，每道题一个对象：

```json
{
  "id": "net-11",
  "chapter": "计算机网络",
  "type": "single",
  "difficulty": 2,
  "stem": "题干文字",
  "options": ["选项一", "选项二", "选项三", "选项四"],
  "answer": [2],
  "explain": "解析文字"
}
```

### 字段说明

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 唯一标识，不能重复。建议 `章节缩写-序号` |
| `chapter` | 否 | 章节名。相同名称自动归为一组；不写则归入「未分类」 |
| `type` | 是 | `single` 单选 / `multiple` 多选 / `judge` 判断 |
| `stem` | 是 | 题干 |
| `options` | 单选/多选必填 | 选项数组，2～10 个 |
| `answer` | 是 | 正确答案的**序号数组**，从 **1** 开始 |
| `explain` | 否 | 解析，答完题后展示 |
| `difficulty` | 否 | 1～3，目前只做记录，不影响逻辑 |

### 三种题型

**单选**：`answer` 只放一个数。

```json
{ "type": "single", "options": ["A", "B", "C", "D"], "answer": [2] }
```

**多选**：`answer` 放多个数，判分要求**完全一致**（少选、多选都算错）。

```json
{ "type": "multiple", "options": ["A", "B", "C", "D"], "answer": [1, 3, 4] }
```

**判断题**：可以不写 `options`，页面会自动显示「正确 / 错误」。`answer: [1]` 表示正确，`[2]` 表示错误。

```json
{ "type": "judge", "stem": "这句话是对的。", "answer": [1] }
```

### 注意事项

- JSON 不支持注释和尾随逗号，改完建议用在线 JSON 校验器过一遍
- 题号写错（比如只有 4 个选项却写 `answer: [5]`）时，这道题会被自动跳过，浏览器控制台会给出警告
- 章节按 `chapter` 字段自动分组，不需要另外维护章节列表
- **改了题目之后要重新部署**（`git push` 或网页重新上传），手机端刷新才会拿到新题

## 目录结构

```
quiz-site/
├─ index.html            页面外壳
├─ style.css             样式
├─ manifest.json         PWA 配置（名称、图标、全屏模式）
├─ sw.js                 Service Worker，负责离线缓存
├─ .nojekyll             让 GitHub Pages 跳过 Jekyll 处理
├─ start.bat             本地/局域网启动脚本
├─ data/
│  └─ questions.json     ← 题库，你只需要改这个文件
├─ icons/                应用图标（192/512/180）
├─ tools/
│  └─ make-icon.py       重新生成图标的脚本
└─ src/
   ├─ app.js             界面与答题逻辑
   └─ store.js           本地存储（作答记录 / 进度）
```

## 做题记录存在哪

存在浏览器的 `localStorage`，三个键：

| 键 | 内容 |
|---|---|
| `quiz.attempts.v1` | 全部作答记录（最多保留最近 5000 条） |
| `quiz.pos.v1` | 上次刷到哪一题 |
| `quiz.fav.v1` | 收藏（预留，界面暂未使用） |

换浏览器、清缓存、换设备，记录都会丢。统计页底部有「清空所有做题记录」。

设计上刻意只追加「作答记录」，错题本、正确率、进度全部由记录实时推导。所以答对一道错题后，它会自动从错题本移出。

## 更新题目后没生效？

Service Worker 会缓存文件。正常在线打开时走网络优先，应该能拿到新版本。如果确实没更新：

- 手机上下拉刷新两次
- 或清除该站点的浏览器数据重新打开

## 之后可以加的功能

1. **收藏夹**——`store.js` 里已经写好 `toggleFavorite`，只差界面
2. **模拟考试**——随机抽 N 题、计时交卷
3. **笔记**——每道题写自己的理解
4. **导入器**——从 Excel / Markdown 批量生成 `questions.json`
5. **多端同步**——需要后端和账号系统，是另一个量级的工程
