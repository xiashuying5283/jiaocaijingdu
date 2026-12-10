# 教材精读 1.6.5 网站部署

这是带登录和独立书库的网站版。与 Windows 免安装版分别打包。首次部署使用新书库，不包含开发者的密钥、账号或教材。

发布包保留完整源码目录：`src/client` 是界面文件，`src/shared` 包含共享逻辑与 `rules`，`src/server` 是后台；`assets` 和 `deploy` 保留在根目录。不要把 `src` 内文件移到根目录。Docker 的网站入口为 `src/server/web-server.mjs`；根目录 `server.mjs` 保留为本地应用的兼容入口。

## 准备

- Linux x86_64 / ARM64，已安装 Docker Engine 与 Docker Compose 插件（`docker compose`，V2 或更新版本）；不支持旧版 Python `docker-compose` 1.x。
- 一个已解析到服务器的域名；开放 TCP 80、443（UDP 443 可选）。仅公开 Caddy，资料服务和资源协调器没有公网端口。
- 可用的模型 API 密钥。默认 DeepSeek，密钥只填在服务器 `.env`，浏览器不会收到。

## 启动

如果服务器上已有 Nginx、宝塔或其他网站占用 80/443，使用[已有 Nginx 部署方式](NGINX.md)，不要停止现有站点，也不要直接启动下面的 Caddy 模式。

在解压目录执行：

```sh
cp deploy/.env.example .env
chmod 600 .env
# 用编辑器修改域名、管理员初始密码、AI 密钥。
docker compose up -d --build
docker compose logs --tail=50 app
```

访问 `.env` 中配置的 HTTPS 地址。Caddy 自动申请并续期证书。首次启动按环境变量创建管理员；以后修改 `.env` 中的初始密码不会重置既有账号。管理员在“设置 → 账号与安全 → 成员账号”创建、停用账号或重置密码。没有公开注册入口。每个人在“设置 → 账号与安全”修改自己的密码或退出登录。

第一次构建需要下载 Node 依赖、Chromium 和字体，耗时取决于服务器网络。Docker 会为服务器平台安装原生 Canvas 模块；不要把 Windows 的 node_modules 上传到 Linux。

## 资源设置

4 核 / 4 GB 初始配置：全站最多 2 个模型请求、1 个 PDF/OCR 或 PDF 导出计算任务；后台核查同时最多使用 1 个模型名额。每个用户的资料服务独立进程、独立 SQLite，空闲会回收，后台任务继续运行。默认同时保留最多 4 个用户服务；超过时回收空闲服务，全部忙时提示稍后再试。

这些参数都在 `.env`，升级服务器后可以增加 `TEXTBOOK_AI_CONCURRENCY`、`TEXTBOOK_PDF_CONCURRENCY`、`TEXTBOOK_MAX_USER_WORKERS` 和容器内存/CPU。4 GB 时不建议同时提高多个重型任务并发。PDF 导入子进程默认 JS 堆 768 MB、RSS 守护 1536 MB；守护会保留已识别页，容器内存是全站的最终边界。

默认不限制每日 AI 次数和每人空间。需要时才设置 `TEXTBOOK_DAILY_AI_CALLS`、`TEXTBOOK_USER_STORAGE_MB`、`TEXTBOOK_TOTAL_STORAGE_MB`。原文件默认最多 512 MB；增大时同时修改 `.env` 和 `deploy/Caddyfile` 的 `max_size`。3 Mbps 带宽下，512 MB 理论上传时间约 23 分钟；大文件上传慢属于带宽限制。页面脚本压缩传输并支持缓存，正文与问答保持流式输出，反向代理不缓冲流。

磁盘只有 40 GB，请关注资料、Docker 镜像和备份实际占用；日志已轮转。OCR 模型首次使用需要联网下载到各用户书库的 ocr-cache，服务器应能访问模型下载源和 AI 服务。扫描本处理速度取决于页面数量及图片分辨率，不能保证任意大文件都适合小服务器。

## 存储与备份

Docker 卷 `textbook-data` 保存账号数据库、`server-key.bin`、每用户加密书库、原文件和任务检查点。**必须把整个卷一起备份，丢失 server-key.bin 将无法解密书库。** 不要把 Windows DPAPI 加密的旧书库直接复制进网站卷；当前网站作为新部署，旧教材可重新导入。

少量用户可短暂停机备份，确保 SQLite 数据一致：

```sh
docker compose stop app
docker compose run --rm --no-deps --user root --entrypoint sh app -c 'tar czf /data/library-backup.tar.gz --exclude=library-backup.tar.gz -C /data .'
docker compose cp app:/data/library-backup.tar.gz ./library-backup.tar.gz
docker compose start app
```

把备份下载到另一台电脑，确认文件有效后移走服务器内的临时备份。备份含密码哈希和解密密钥，需按私密文件保管。恢复时先停止 app，再恢复整个数据卷，不合并不同服务器的账号和密钥。

## 常用维护

```sh
docker compose logs --tail=100 app
docker stats --no-stream
df -h
docker compose restart app
```

正式环境不要设置 `TEXTBOOK_ALLOW_HTTP=1`，也不要单独暴露内部用户服务。HTTP 选项只用于本机自动化测试。应用版本固定为 1.6.5；操作系统、容器基础镜像和浏览器的安全更新仍需维护。

密码散列参数参考 [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)。默认采用 scrypt（N=32768,r=8,p=3），会话令牌仅保存哈希，Cookie 使用 HttpOnly、Secure 与 SameSite=Strict；修改密码或停用账号会撤销旧会话。
