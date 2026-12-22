# Stop and remove the FinAlly container (Windows PowerShell). The data volume is kept.

# Native commands report failure through $LASTEXITCODE, which is checked explicitly.
$ErrorActionPreference = 'Continue'

$Container = 'finally'

function Fail([string]$Message) {
    Write-Host "Error: $Message" -ForegroundColor Red
    exit 1
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { Fail 'Docker is not installed.' }
docker info 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) { Fail 'Docker is not running.' }

docker container inspect $Container 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
    Write-Host 'FinAlly is not running.'
    exit 0
}

docker stop $Container | Out-Null
if ($LASTEXITCODE -ne 0) { Fail 'the container could not be stopped.' }
docker rm $Container | Out-Null
if ($LASTEXITCODE -ne 0) { Fail 'the container could not be removed.' }
Write-Host 'FinAlly stopped. Your data is kept in the finally-data volume.'
