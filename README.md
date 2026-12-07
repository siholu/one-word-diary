# 一句话日记    全部代码由ChatGPT 6.2sol生成

手机和电脑均可使用的私人日记。每个账号拥有独立的日记簿。登录时，如果今天有记录，就打开日记簿，否则打开写作页。每天可写一行，最多 280 字、3 张图片。可随时通过顶部导航切换写作和浏览。

## 本机启动

安装 Python 3.11 或更新版本。在本目录执行：

```powershell
python server.py init
python server.py
```

第一条命令只需运行一次，用于设置用户名和密码。启动后打开 [http://localhost:8765](http://localhost:8765)。

日记以服务器的北京时间为准。当天可以修改或删除，北京时间零点之后，写入接口和数据库触发器都会拒绝改动旧日期。浏览器获得定位授权后，会自动查询附近市区和天气。定位被拒绝或超时后，会尝试按当前网络估算城市，并标记估算结果。编辑时，查询失败的字段会沿用先前保存的值。

浏览器仅发送四舍五入到小数点后两位的经纬度，日记数据库保存地名、天气和温度。VPS 从 [Open-Meteo](https://open-meteo.com/en/docs) 获取天气。浏览器向 [BigDataCloud](https://www.bigdatacloud.com/docs/free-api/free-reverse-geocode-to-city-api) 查询市区，手机无法连接该服务时，后端可用 [GeoNames 的城市数据](https://www.geonames.org/export/) 匹配附近城市。自托管时，将 [cities15000.zip](https://download.geonames.org/export/dump/cities15000.zip) 放入数据目录即可启用后端城市匹配。

## 手机访问和自托管

在具有域名和 HTTPS 反向代理的机器上运行程序。后端只监听回环地址。将 `DIARY_ORIGIN` 设为手机访问的 HTTPS 根地址，代理需保留原始 Host 请求头。以下以 Caddy 为例，把域名替换为自己的域名：

```caddyfile
diary.example.com {
    reverse_proxy 127.0.0.1:8765
}
```

在运行服务器的环境中设置变量。PowerShell 示例：

```powershell
$env:DIARY_ORIGIN = 'https://diary.example.com'
python server.py
```

可以用 `DIARY_PORT` 改监听端口，并同步修改代理的上游端口。可以用 `DIARY_DATA` 指定持久化数据目录，默认使用项目下的 `data`。用操作系统权限限制该目录和备份的读取范围。线上使用 HTTPS，浏览器才能启用安全 Cookie，并向用户请求地理位置权限。

密码使用带盐 PBKDF2-SHA256 保存。写入接口会检查 Origin、Host 和登录会话。登录失败达到限制后暂缓新尝试，会话在 12 小时后失效，重启服务也会结束已有会话。代理负责 TLS 和公网连接管理。

## 管理用户

用首次初始化的账号登录 `/admin`。后台可以创建用户，或将已有用户设为只读。只读用户依然可以登录、浏览和下载自己的备份。用户需在「今天」页面主动确认，并输入自己的当前密码，才能永久删除其账号、日记和图片。已下载的备份由下载者自行保管。

## 一键备份和迁移

1. 登录并打开「日记簿」，点击「下载备份」。下载的是当前账号的 SQLite 一致性快照，内含该账号已保存的文字、地点、天气和压缩后的图片。
2. 将项目复制到目标机器，停止目标机器上的日记服务。将备份重命名为 `diary.sqlite3`，放入目标的 `data` 目录或 `DIARY_DATA` 指定目录。若目标已有数据库，请先单独保存目标数据库。
3. 需要沿用原有账号时，将原数据目录的 `account.json` 单独安全复制过去。也可以在目标机运行 `python server.py init` 设置新账号。下载备份只携带日记数据。
4. 启动目标服务，登录后在「日记簿」检查历史记录和图片。
