# Fishy · 棋鱼（Android）

把原来跑在 Termux 里的棋鱼（python 后端 + 网页前端）打包成正经 Android 应用：
界面还是那套网页棋盘，后端从 Python 换成了 Kotlin，Stockfish 直接编进 APK。
开箱即用，不装 Termux、不装引擎、不连网。

开发：猫羽bot

## 它怎么跑起来的

```
MainActivity ──WebView──> http://127.0.0.1:<随机端口>/
                              │
                              ├─ assets/www/   前端静态资源（和 Termux 版同一份）
                              └─ /api/*        手写的迷你 HTTP 服务
                                     │
                                     └─ Engine ──UCI 管道──> libstockfish.so
```

- 前端不用改：仍然是 `fetch('/api/analyze')` 那一套，同源加载，没有跨域问题
- HTTP 服务只 bind `127.0.0.1`，随机端口，一个连接一个线程，不做 keep-alive
- Stockfish 编译时取名 `libstockfish.so` 放进 `jniLibs`，安装后落在 `nativeLibraryDir`：
  Android 10 以后只有这里能直接执行二进制（应用可写目录是 W^X 的）
- 引擎和 HTTP 服务挂在 `Application` 上，转屏、切后台回来都不会重启引擎
- 短语还是存在 `filesDir/phrases.json`，格式跟 Termux 版一模一样

## 目录

```
fishy-android/
├── app/src/main/
│   ├── assets/www/              前端（index.html / style.css / app.js / vendor/chess.mjs）
│   ├── java/io/maoyu/fishy/
│   │   ├── FishyApp.kt          Application：起引擎、起服务
│   │   ├── MainActivity.kt      WebView 壳
│   │   ├── HttpServer.kt        迷你 HTTP + 路由 + 静态资源
│   │   ├── Engine.kt            UCI 子进程封装（分析 / 走子）
│   │   └── PhrasesStore.kt      短语落盘
│   └── res/                     主题、自适应图标、网络安全配置
├── scripts/build-stockfish.sh   交叉编译 Stockfish（arm64）
└── .github/workflows/build.yml  推上去就出 APK
```

## 自己编

需要 JDK 17、Android SDK（platform 35）、NDK、Python 不需要。

```bash
# 1. 先编引擎，产物放到 app/src/main/jniLibs/arm64-v8a/libstockfish.so
bash scripts/build-stockfish.sh

# 2. 再出 APK
./gradlew :app:assembleDebug
# app/build/outputs/apk/debug/app-debug.apk
```

`jniLibs` 里的二进制是编出来的，不进仓库；第一次跑会自动下载 Stockfish 源码和 NNUE 网络。

## 关于引擎

- Stockfish 17.1，`ARCH=armv8`，全量 NNUE 嵌入二进制，体积大但不用额外文件
- 只打包 `arm64-v8a`：现在能装这应用的基本都是 64 位 ARM，32 位机器没必要为它把体积翻倍
- 分析线程固定 2 个、Hash 64MB，和 Termux 版保持一致，跨设备评估结果更接近

## 和 Termux 版的差异

- 短语存在应用私有目录，卸载应用会跟着没（Termux 版在 `~/chess-fish/data` 下）
- 没有 `HOST=0.0.0.0` 局域网访问能力，这是故意的
- 其余交互、接口、评价算法都一样

## 许可

本项目以 GPL-3.0 发布（打包了 GPLv3 的 Stockfish，只能跟着它走 GPLv3）。
Stockfish 版权归其作者所有。
