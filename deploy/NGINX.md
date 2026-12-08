# 使用服务器上已有的 Nginx

适用于 80/443 已由宿主机 Nginx 使用、同时还运行其他网站的 Ubuntu 服务器。保留现有 Nginx 和网站；本应用只绑定本机 `127.0.0.1:3000`，不再启动 Caddy。

以下用 `books.example.com` 举例，全部替换为教材网站实际域名。不要修改其他网站的域名配置、证书或应用端口。

## 1. 更新并启动应用

进入原来的仓库目录，不更换 Compose 项目名、不删除数据卷：

```bash
git pull --ff-only
# 确认 .env 中 TEXTBOOK_DOMAIN 和 TEXTBOOK_PUBLIC_URL 使用教材网站域名。
docker compose -f compose.yaml -f deploy/compose.nginx.yaml up -d --build app
docker compose -f compose.yaml -f deploy/compose.nginx.yaml ps
```

如果使用旧版 `docker-compose`，将命令里的 `docker compose` 换成 `docker-compose`（需支持 profiles 的 1.28 或更新版本）；没有 Docker 组权限时在 Docker 命令前加 `sudo`。

`app` 的端口应该显示 `127.0.0.1:3000->3000/tcp`。此前未成功启动的 `web` 容器不会被本命令启动。若之前另有该项目的 Caddy 运行，先只停止本项目的 `web` 服务，不要停止宿主机 Nginx。

本机检查无需登录，也不包含密钥：

```bash
curl -i -H 'Host: books.example.com' http://127.0.0.1:3000/auth/status
```

预期 HTTP 200 且 JSON 包含 `"web":true`、`"user":null`。不要把 3000 开放到公网。若 3000 已占用，需同时修改 overlay 的宿主机端口、nginx-proxy.conf 的 upstream 端口和检查命令。

## 2. 为新域名准备 HTTPS

先将教材域名的 DNS A 记录指向这台服务器；若有 AAAA 记录，也必须正确指向本机。云安全组允许 TCP 80/443。

先检查是否已有该域名的 Nginx 配置：

```bash
sudo nginx -T 2>/dev/null | grep -n 'books.example.com'
```

若已经配置该域名，应在原文件中更新，不重复创建 server 块。还要检查下面三个目标路径是否已存在；若存在，先确认用途并保留一份备份，不直接覆盖其他站点的文件。

```bash
sudo ls -l /etc/nginx/sites-available/jiaocaijingdu.conf /etc/nginx/sites-enabled/jiaocaijingdu.conf /etc/nginx/snippets/jiaocaijingdu-proxy.conf
```

以下命令仅用于**尚未配置该新域名且上述目标文件不存在**的标准 Ubuntu Nginx（`/etc/nginx/sites-enabled/*` 已在主配置中启用）。

```bash
sudo apt-get update
sudo apt-get install -y certbot
sudo mkdir -p /var/www/letsencrypt /etc/nginx/snippets
sudo cp deploy/nginx-proxy.conf /etc/nginx/snippets/jiaocaijingdu-proxy.conf

# 复制前将模板中的域名替换为教材域名。
sed 's/books.example.com/你的教材域名/g' deploy/nginx-acme.conf.example | sudo tee /etc/nginx/sites-available/jiaocaijingdu.conf > /dev/null
sudo ln -s /etc/nginx/sites-available/jiaocaijingdu.conf /etc/nginx/sites-enabled/jiaocaijingdu.conf
sudo nginx -t && sudo systemctl reload nginx

sudo certbot certonly --webroot -w /var/www/letsencrypt -d 你的教材域名
```

证书签发成功后，替换为正式 HTTPS 配置：

```bash
sed 's/books.example.com/你的教材域名/g' deploy/nginx-site.conf.example | sudo tee /etc/nginx/sites-available/jiaocaijingdu.conf > /dev/null
sudo nginx -t && sudo systemctl reload nginx
```

如果使用宝塔、自定义 Nginx 或未启用 sites-enabled，请将域名配置放到它实际加载的站点目录，不能直接套用上面的目录路径。

## 3. 续期与以后更新

Certbot 的 webroot 续期仍需保留 HTTP 的 `.well-known/acme-challenge/` 路由。创建续期后重载 Nginx 的钩子，不改变其他站点配置：

```bash
sudo mkdir -p /etc/letsencrypt/renewal-hooks/deploy
printf '#!/bin/sh\nnginx -t && systemctl reload nginx\n' | sudo tee /etc/letsencrypt/renewal-hooks/deploy/jiaocaijingdu-nginx.sh > /dev/null
sudo chmod 755 /etc/letsencrypt/renewal-hooks/deploy/jiaocaijingdu-nginx.sh
sudo certbot renew --dry-run
```

以后更新继续使用同一组 Compose 文件：

```bash
git pull --ff-only
docker compose -f compose.yaml -f deploy/compose.nginx.yaml up -d --build app
```

不要执行 `down -v`；账号与书库保存在原项目的数据卷。独立域名可共用 Nginx 的 80/443，由 `server_name` 分流，不需要停掉其他网站。

参考：[Docker 多配置文件合并](https://docs.docker.com/compose/how-tos/multiple-compose-files/merge/)、[Nginx 代理缓冲](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_buffering)。
