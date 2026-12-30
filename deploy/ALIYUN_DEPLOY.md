# 阿里云 99 元轻量 / ECS 服务器部署指南 (v4.0.0)

本文档用于将 TATA果物商店 本地经营工作台部署至阿里云 2核2G（如 99 元/年 ECS 或轻量应用服务器），实现手机 Safari / 安卓 Chrome / iPad / 电脑多端 HTTPS 安全访问与 PWA 添加到主屏幕。

## 一、服务器准备与安全基线

1. 操作系统建议选择 Ubuntu 22.04 LTS 或 24.04 LTS。
2. 安全组仅放行以下端口：
   - 22 (SSH，建议仅允许本人 IP)
   - 80 (HTTP，用于强制跳转 HTTPS 与证书续期)
   - 443 (HTTPS，多端安全访问入口)
   - **不要**对外网直接放行 8088 端口（`docker-compose.yml` 已默认仅绑定 `127.0.0.1:8088`）。
3. 配置 2GB Swap 交换分区，避免 2G 内存主机在构建镜像时波动：

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

## 二、安装 Docker 与启动服务

```bash
# 安装 Docker Compose 插件
sudo apt-get update && sudo apt-get install -y docker.io docker-compose-v2 nginx certbot python3-certbot-nginx

# 拉取代码并创建持久化目录
git clone https://github.com/Meacle/fruit-shop-workbench.git /opt/tata-workbench
cd /opt/tata-workbench
mkdir -p data/uploads/oa backups/auto

# 若需迁移本地历史数据，先上传 fruit_shop.db 至 /opt/tata-workbench/data/fruit_shop.db
# 启动容器
sudo docker compose up -d --build
sudo docker compose ps
```

检查健康接口：

```bash
curl -fsS http://127.0.0.1:8088/api/health
```

## 三、域名与 HTTPS 反向代理

手机摄像头扫码（`html5-qrcode`）和 PWA Service Worker 必须运行在 HTTPS 环境下。

1. 将域名 A 记录解析至阿里云服务器公网 IP。
2. 复制 `deploy/nginx_https.conf.example` 到 `/etc/nginx/sites-available/tata-workbench`，替换其中的 `your.domain.com`。
3. 签发免费 SSL 证书并重载 Nginx：

```bash
sudo certbot --nginx -d your.domain.com
sudo ln -sf /etc/nginx/sites-available/tata-workbench /etc/nginx/sites-enabled/tata-workbench
sudo nginx -t && sudo systemctl reload nginx
```

## 四、数据备份与版本升级

- 系统内置每日 03:00 自动在线备份至 `./backups/auto/`，自动清理超过 30 天的旧快照。
- 也可在「门店设置与备份 -> 系统健康监控」中随时点击「立即触发自动备份」。
- 建议每月将 `./data/fruit_shop.db` 与 `./backups/auto/` 同步下载到店长个人电脑留存异地副本。
- 版本升级流程：

```bash
cd /opt/tata-workbench
sudo cp data/fruit_shop.db backups/pre_upgrade_$(date +%Y%m%d_%H%M%S).db
git pull origin main
sudo docker compose up -d --build
```
