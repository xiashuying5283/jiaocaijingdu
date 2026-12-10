# 教材精读

教材、论文的导入、知识点讲解、批注和主题研究。支持 Windows 免安装应用与带登录的网站部署；当前版本 1.6.5。

## 代码目录

```text
src/
  client/       网页、样式、阅读界面与浏览器交互
  server/       HTTP 服务、登录、AI 接入、存储与后台任务
  shared/       前后端共用的教材处理、公式与讲解规则
assets/         图片等静态资源
desktop/        Windows WebView2 应用外壳
deploy/         Dockerfile、Caddy 和服务器配置示例
scripts/        打包、图标和源码回退工具
tests/          自动化测试与测试夹具
compose.yaml    网站容器编排
server.mjs      本地应用的兼容启动入口
```

`node_modules`、`.env`、书库数据、`tmp` 和 `output` 属于本机运行或生成的文件，不提交到仓库。真实密钥只保存在各自环境的配置中。

## Ubuntu 网站部署

服务器已运行 Nginx 或其他网站时，先按[已有 Nginx 部署说明](deploy/NGINX.md)接入，避免占用现有的 80/443 端口。

服务器安装 Docker Engine 与 Compose 插件后：

```bash
git clone https://github.com/xiashuying5283/jiaocaijingdu.git
cd jiaocaijingdu
cp deploy/.env.example .env
chmod 600 .env
```

编辑 `.env`，填写实际域名、对应的 HTTPS 地址、管理员初始密码和服务器 API Key，再启动：

```bash
docker compose up -d --build
docker compose logs --tail=60 app web
```

域名需解析到服务器，80/443 端口需放通且未被其他服务占用。管理员在“设置 → 账号与安全”中创建成员，没有公开注册入口。

后续在服务器的仓库目录更新：

```bash
git pull --ff-only
docker compose up -d --build
```

`.env` 不受 Git 管理，账号、教材和任务存放在 Docker 命名卷中，上述更新会保留它们。不要使用 `docker compose down -v` 清理运行环境，否则会删除数据卷。

完整配置、资源调整与备份方法见 [部署说明](deploy/README.md)。

## 本地开发与测试

需要 Node.js 24 或更新的受支持版本：

```bash
npm ci
npm test
```

Windows 本地模式使用当前 Windows 用户的密钥保护书库：

```bash
npm start
```

浏览器访问 `http://127.0.0.1:4173`。网站模式使用 `npm run start:web`，需要提供 `.env.example` 中对应的环境变量；正式部署使用 Docker Compose 加载 `.env`。

Windows 免安装包由 `scripts/package-portable.ps1` 生成，需要 .NET SDK；网站部署包由 `npm run package:web` 生成。两种包均保留 `src` 目录，不包含真实书库或密钥。
