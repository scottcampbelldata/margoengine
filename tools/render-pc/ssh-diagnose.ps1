# Read-only: why are SSH logins to this PC reset at the login step? Writes its findings next to this script
# (ssh-diagnose-result.txt on the NAS) so Claude can read them. Run by "SSH diagnose.cmd" as administrator.
$out = 'C:\MargoRenders\ssh-diagnose-result.txt'
$r = New-Object System.Collections.Generic.List[string]
function Add($s) { $r.Add([string]$s) }
Add "== $(Get-Date -Format s) on $env:COMPUTERNAME, booted $((Get-CimInstance Win32_OperatingSystem).LastBootUpTime)"

Add "`n== sshd service"
Get-Service sshd, ssh-agent -EA SilentlyContinue | ForEach-Object { Add "$($_.Name): $($_.Status), start $($_.StartType)" }
Add ("sshd.exe processes: " + @(Get-Process sshd -EA SilentlyContinue).Count)

Add "`n== OpenSSH log (newest 40)"
Get-WinEvent -LogName 'OpenSSH/Operational' -MaxEvents 40 -EA SilentlyContinue | ForEach-Object { Add ("{0:HH:mm:ss} {1} {2}" -f $_.TimeCreated, $_.LevelDisplayName, ($_.Message -replace '\s+', ' ')) }
Add "`n== Application log errors from sshd (last 2 h)"
Get-WinEvent -FilterHashtable @{ LogName = 'Application'; StartTime = (Get-Date).AddHours(-2) } -EA SilentlyContinue | Where-Object { $_.Message -match 'sshd|OpenSSH' -or $_.ProviderName -match 'sshd' } | Select-Object -First 15 | ForEach-Object { Add ("{0:HH:mm:ss} {1} {2}" -f $_.TimeCreated, $_.ProviderName, ($_.Message -replace '\s+', ' ').Substring(0, [math]::Min(300, $_.Message.Length))) }

Add "`n== account 'scott'"
try { $u = Get-LocalUser scott -EA Stop; Add "enabled $($u.Enabled), password expires $($u.PasswordExpires), last logon $($u.LastLogon), lockout: $((net user scott | Select-String 'Account active|Account expires|Password expires') -join ' / ')" } catch { Add "Get-LocalUser: $($_.Exception.Message)" }
Add ("member of: " + ((Get-LocalGroup | Where-Object { (Get-LocalGroupMember $_ -EA SilentlyContinue).Name -match '\\scott$' }).Name -join ', '))

Add "`n== sshd_config (non-comment lines)"
$cfg = "$env:ProgramData\ssh\sshd_config"
if (Test-Path $cfg) { Get-Content $cfg | Where-Object { $_ -match '\S' -and $_ -notmatch '^\s*#' } | ForEach-Object { Add "  $_" } } else { Add "missing: $cfg" }

Add "`n== key files and their permissions"
foreach ($f in "$env:ProgramData\ssh\administrators_authorized_keys", "$env:SystemDrive\Users\scott\.ssh\authorized_keys", "$env:ProgramData\ssh\ssh_host_ed25519_key") {
  if (Test-Path $f) {
    Add "$f ($((Get-Content $f -EA SilentlyContinue | Measure-Object -Line).Lines) lines)"
    (Get-Acl $f).Access | ForEach-Object { Add "    $($_.IdentityReference) $($_.FileSystemRights) $($_.AccessControlType)" }
  } else { Add "$f : not present" }
}

Add "`n== session-0 desktop heap"
Add ((Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\SubSystems').Windows -split ' ' | Where-Object { $_ -like 'SharedSection*' })

Add "`n== test login as scott from this PC (key auth over localhost)"
Add ((& "$env:WINDIR\System32\OpenSSH\ssh.exe" -o BatchMode=yes -o StrictHostKeyChecking=no -o ConnectTimeout=10 scott@localhost hostname 2>&1) -join ' | ')

$r | Set-Content $out -Encoding utf8
Write-Host "Written to $out" -ForegroundColor Green
# Queue a copy for the NAS (the "Margo copy to NAS" task delivers it within 5 minutes), so Claude can read it.
$copy = "C:\MargoRenders\ssh-diagnose-$(Get-Date -Format HHmm).txt"
Copy-Item $out $copy -Force
& C:\MargoRenders\tools\send-to-nas.ps1 $copy 'Margo Engine\tools'
Write-Host 'Queued for the NAS (Margo Engine\tools), arriving within 5 minutes.' -ForegroundColor Green
Read-Host 'Press Enter to close'
