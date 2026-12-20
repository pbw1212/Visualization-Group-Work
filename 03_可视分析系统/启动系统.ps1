$ErrorActionPreference = 'Stop'
$url = 'http://127.0.0.1:8768/'

function Test-Dashboard {
    try {
        $metadata = Invoke-RestMethod -Uri ($url + 'api/meta') -TimeoutSec 2
        return ($metadata.events.election -and $metadata.events.capitol -and $metadata.topics)
    } catch {
        return $false
    }
}

if (-not (Test-Dashboard)) {
    if (Get-NetTCPConnection -LocalPort 8768 -State Listen -ErrorAction SilentlyContinue) {
        throw 'Port 8768 is occupied by another service.'
    }

    $python = (Get-Command python -CommandType Application).Source
    $process = Start-Process -FilePath $python -ArgumentList @('-B', 'server.py') `
        -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru

    $ready = $false
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        if (Test-Dashboard) {
            $ready = $true
            break
        }
        if ($process.HasExited) { break }
        Start-Sleep -Milliseconds 500
    }
    if (-not $ready) {
        throw 'Dashboard did not start. Run python -B server.py in this folder to see the error.'
    }
}

Start-Process $url
Write-Output $url
