param([switch]$TestOnly)

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$dlg = New-Object System.Windows.Forms.OpenFileDialog
$dlg.Title = "Выберите видео для ASCII Studio"
$dlg.Filter = "Видеофайлы (*.mp4;*.webm;*.mov;*.mkv;*.avi;*.wmv;*.flv;*.m4v;*.gif)|*.mp4;*.webm;*.mov;*.mkv;*.avi;*.wmv;*.flv;*.m4v;*.gif|Все файлы (*.*)|*.*"
$dlg.CheckFileExists = $true
$dlg.Multiselect = $false
$dlg.RestoreDirectory = $true
# Disable Vista shell preview/indexing so Downloads never hangs on "Выполняется..."
$dlg.AutoUpgradeEnabled = $false

try {
    $dl = Join-Path $env:USERPROFILE "Downloads"
    if (Test-Path $dl -ErrorAction SilentlyContinue) {
        $dlg.InitialDirectory = $dl
    }
} catch {
}

if ($TestOnly) {
    Write-Output "READY"
    exit 0
}

$owner = New-Object System.Windows.Forms.Form
$owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
$owner.ShowInTaskbar = $false
$owner.TopMost = $true
$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
$owner.Size = New-Object System.Drawing.Size(1, 1)
$owner.Opacity = 0.01
$owner.Show()
$owner.Activate()
$owner.BringToFront()

$result = $dlg.ShowDialog($owner)
$owner.Close()
$owner.Dispose()

if ($result -eq [System.Windows.Forms.DialogResult]::OK -and $dlg.FileName) {
    [Console]::Out.Write($dlg.FileName)
}
