# Start FinAlly in Docker (Windows PowerShell).
# Usage: start_windows.ps1 [-Build] [-NoOpen]
[CmdletBinding()]
param(
    [switch]$Build,
    [switch]$NoOpen
)

# Native commands report failure through $LASTEXITCODE, which is checked explicitly.
$ErrorActionPreference = 'Continue'

$Image = 'finally'
$Container = 'finally'
$Volume = 'finally-data'
$Port = 8000
$Url = "http://localhost:$Port"
$StartTimeout = 90
$Root = Split-Path -Parent $PSScriptRoot

function Fail([string]$Message) {
    Write-Host "Error: $Message" -ForegroundColor Red
    exit 1
}

function Get-ContainerState([string]$Field) {
    docker container inspect -f "{{$Field}}" $Container 2>$null
}

function Test-PortInUse {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $client.Connect('127.0.0.1', $Port)
        return $true
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Fail 'Docker is not installed. See https://docs.docker.com/get-docker/'
}
docker info 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) { Fail 'Docker is not running. Start Docker Desktop and try again.' }

docker image inspect $Image 2>$null | Out-Null
if ($Build -or $LASTEXITCODE -ne 0) {
    Write-Host 'Building the image (the first build takes a few minutes)...'
    docker build -t $Image $Root
    if ($LASTEXITCODE -ne 0) { Fail 'the image build failed.' }
}

if (-not $Build -and (Get-ContainerState '.State.Running') -eq 'true') {
    Write-Host 'FinAlly is already running. To apply .env changes, stop it first; to apply code changes, use -Build.'
} else {
    docker rm -f $Container 2>$null | Out-Null

    if (Test-PortInUse) { Fail "port $Port is already in use. Stop the program using it and try again." }

    $runArgs = @('-d', '--name', $Container, '-p', "127.0.0.1:${Port}:8000", '-v', "${Volume}:/app/db")
    $envFile = Join-Path $Root '.env'
    if (Test-Path $envFile) {
        $runArgs += @('--env-file', $envFile)
    } else {
        Write-Host 'No .env file found: starting without AI chat. To enable it, copy .env.example to .env and add your key.'
    }
    docker run @runArgs $Image | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail 'the container could not be started.' }
}

Write-Host 'Waiting for FinAlly to become healthy...'
$deadline = (Get-Date).AddSeconds($StartTimeout)
while ((Get-ContainerState '.State.Health.Status') -ne 'healthy') {
    if ((Get-ContainerState '.State.Running') -ne 'true' -or (Get-Date) -ge $deadline) {
        docker logs --tail 30 $Container
        Fail 'FinAlly did not become healthy (container logs above).'
    }
    Start-Sleep -Seconds 1
}
Write-Host "FinAlly is running at $Url"

if (-not $NoOpen) { Start-Process $Url }
