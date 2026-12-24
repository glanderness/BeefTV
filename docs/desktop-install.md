# 安装 BeefTV

安装包不使用付费代码签名证书。Windows 可能显示“未知发布者”或 SmartScreen 提示；macOS 可能要求在“系统设置 → 隐私与安全性”中允许打开。受组织策略或 Smart App Control 限制的设备可能无法运行。请只从 BeefTV 官网或官方 GitHub Releases 下载。

- Windows：运行 `BeefTV-vX.Y.Z-windows-amd64-setup.exe`。电脑有可用空间 ≥ 10 GB 的内置 D 盘时，首次安装会默认把程序装到 `D:\BeefTV`、项目和素材放到 `D:\BeefTVData`；没有合适的 D 盘时会选其他可用空间最大的内置非系统盘（不含 U 盘/移动硬盘），都没有时退回 C 盘 `%LOCALAPPDATA%\Programs\BeefTV`。手动改选其他内置非系统盘目录（如 `D:\Apps`）且 C 盘没有旧数据时，数据也会自动放到同盘的 `<盘符>:\BeefTVData`；无论选盘符根目录还是文件夹，都会装入其下的 `BeefTV` 子目录（已以 `BeefTV` 结尾时不会重复套一层）。覆盖安装或卸载重装（C 盘仍有旧数据）都会沿用原位置并保留数据，不会自动搬迁；老用户可在「设置 → 存储设置」手动迁到 D 盘。安装时会自动关闭正在运行的旧版 BeefTV，默认创建开始菜单与桌面快捷方式，完成后可直接勾选启动。安装包以当前用户权限运行，无需管理员权限，因此不能写入 `Program Files` 等位置。WebView2 是运行依赖，缺失时应用会提示下载安装。（高级用户如需静默指定路径，可在命令行末尾追加 `/D=<目录>`。）
- macOS：打开对应芯片的 `.dmg`，将 `BeefTV.app` 拖到“Applications”，退出磁盘映像后从“应用程序”启动。已有版本时先退出 BeefTV，再替换应用。
- Ubuntu 24.04 x64：下载 `.deb` 后运行 `sudo apt install ./BeefTV-vX.Y.Z-linux-amd64.deb`，从应用菜单启动。下载新版 DEB 并再次安装即可升级；DEB 不使用应用内自动更新。

ZIP 仍供便携使用和应用内更新。Windows/macOS 安装后可继续使用应用内更新。旧 ZIP 用户先退出应用，安装新包后用同一系统账户启动；确认旧项目和素材正常，再删除旧程序目录。

应用内更新前会先保存工作区。如果保存失败，可以选择“返回处理”“重试保存”或“仍然更新”。“仍然更新”会关闭并重启应用，尚未保存的修改可能丢失；仍有写入进行时，需要等待保存结束后再更新。

Windows 覆盖安装时如果提示旧程序文件夹被其他程序占用，请关闭正在使用该目录的终端或外部程序，再点击“重试”。仍然失败可以取消安装；如果提示原程序未能恢复，请保留提示中的备份文件夹，不要手动删除。每次安装的日志位于 `%LOCALAPPDATA%\BeefTV\Installer\*.log`，可将本次日志交给客服，帮助确认失败的步骤和 Windows 错误码。日志包含本机安装路径，请只发给可信的支持人员。

项目、素材、草稿和设置：Windows 首次安装到内置非系统盘时默认位于 `<盘符>:\BeefTVData`（如 `D:\BeefTVData`）；否则及历史升级用户默认存放在 `%AppData%\BeefTV`（在文件资源管理器地址栏粘贴 `%AppData%\BeefTV` 即可打开）。macOS 为 `~/Library/Application Support/BeefTV`；Linux 为 `~/.config/BeefTV`（遵循 `XDG_CONFIG_HOME`）。安装、覆盖安装和卸载不删除这些目录。老用户迁移数据到 D 盘后，C 盘仍会保留以下内容，请留意：

- `%AppData%\BeefTV\storage-location.json`：用于记住新数据盘位置的定位文件，**请勿手动删除或用清理工具删掉，否则下次打开会找不到 D 盘数据**。
- `%AppData%\BeefTV.exe`：系统界面组件（WebView2）的缓存文件夹，不是程序本体或病毒，会继续留在系统盘。
- 老用户原本安装在 C 盘的软件本体（如有），可在后续重装到 D 盘时调整。

如果曾通过 `CANVAS_DESKTOP_DATA_DIR` 或 `--data-dir` 指定目录，安装后仍需使用同一目录；不要把工作数据放进程序安装目录。安装包不会搬迁自定义目录，也不会自动找回已经丢失的文件。
