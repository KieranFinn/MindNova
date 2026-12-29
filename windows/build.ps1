# 把界面、引擎和 Python 装进一个 Windows 应用，再做成安装包。在 Windows 上运行：
#   powershell windows/build.ps1
# 需要 Python 3.14、Node.js、.NET SDK 和 Inno Setup 6。
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Set-Location (Join-Path $PSScriptRoot '..')
$out = 'build/windows'
Remove-Item $out -Recurse -Force -ErrorAction Ignore
New-Item $out -ItemType Directory | Out-Null

Push-Location frontend; npm run --silent build; Pop-Location
python scripts/package_common.py $out --python-packages

# python.org 官方的精简版，不装进系统
$version = python -c "import platform; print(platform.python_version())"
Invoke-WebRequest "https://www.python.org/ftp/python/$version/python-$version-embed-amd64.zip" -OutFile build/python.zip
Expand-Archive build/python.zip "$out/python" -Force
$name = python -c "import sys; print(f'python{sys.version_info.major}{sys.version_info.minor}')"
"$name.zip", '.', '../packages', '../backend' | Set-Content "$out/python/$name._pth" -Encoding ascii

# 净安装只使用 VERSION。避免 SDK 读取不支持的 Git 对象格式或把工作目录写入构建元数据。
dotnet build windows/DeepMindQuery.csproj -p:EnableSourceControlManagerQueries=false -p:EnableSourceLink=false -c Release -o build/shell
Copy-Item VERSION $out
Copy-Item build/shell/* $out -Recurse -Exclude '*.pdb', '*.xml'

$inno = @("$env:ProgramFiles\Inno Setup 6", "${env:ProgramFiles(x86)}\Inno Setup 6") | Where-Object { Test-Path "$_\ISCC.exe" } | Select-Object -First 1
& "$inno\ISCC.exe" /Qp /Obuild "/DAppVersion=$((Get-Content VERSION).Trim())" windows/installer.iss
