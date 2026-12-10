param(
    [Parameter(Mandatory = $true, Position = 0)]
    [ValidateSet('local')]
    [string]$Mode
)

$ErrorActionPreference = 'Stop'

function Invoke-Checked {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$([IO.Path]::GetFileName($Program)) $($Arguments[0]) failed (exit $LASTEXITCODE)."
    }
}

function New-RandomBytes {
    $bytes = New-Object byte[] 32
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $random.GetBytes($bytes) } finally { $random.Dispose() }
    return ,$bytes
}

function New-RandomHex {
    return [BitConverter]::ToString((New-RandomBytes)).Replace('-', '').ToLowerInvariant()
}

function Invoke-Npm {
    if (Test-Path -LiteralPath $npmCli) {
        Invoke-Checked $node (@($npmCli) + $args)
    } else {
        Invoke-Checked $npm $args
    }
}

try {
    $root = $PSScriptRoot
    $web = Join-Path $root 'apps\web'
    $runtime = Join-Path $root '.local-runtime'
    $pgData = Join-Path $runtime 'pgdata'
    $node = (Get-Command node.exe).Source
    $npm = (Get-Command npm.cmd).Source
    $npmCli = Join-Path (Split-Path -Parent $npm) 'node_modules\npm\bin\npm-cli.js'
    $requiredNode = [version](Get-Content -LiteralPath (Join-Path $web '.node-version') -Raw).Trim()
    $version = & $node --version

    if (([version]$version.TrimStart('v')).Major -ne $requiredNode.Major -or ([version]$version.TrimStart('v')) -lt $requiredNode) {
        $localNode = Join-Path $runtime 'node_modules\node\bin\node.exe'
        $localVersion = if (Test-Path -LiteralPath $localNode) { [version]((& $localNode --version).TrimStart('v')) } else { [version]'0.0.0' }
        if ($localVersion.Major -ne $requiredNode.Major -or $localVersion -lt $requiredNode) {
            Invoke-Checked $npm @('install', '--prefix', $runtime, '--no-save', '--no-package-lock', '--no-audit', '--no-fund', "node@$requiredNode")
        }
        $node = $localNode
        $version = & $node --version
        if (-not (Test-Path -LiteralPath $npmCli)) {
            throw "The bundled npm CLI could not be found. Install Node.js $requiredNode and rerun host local."
        }
    }
    $env:Path = "$(Split-Path -Parent $node);$env:Path"
    $env:NEXT_TELEMETRY_DISABLED = '1'
    Write-Host "Using Node.js $version"

    $postgresInstall = Join-Path $runtime 'postgres'
    $postgresBin = Join-Path $postgresInstall 'node_modules\@embedded-postgres\windows-x64\native\bin'
    $pgCtl = Join-Path $postgresBin 'pg_ctl.exe'
    if (-not (Test-Path -LiteralPath $pgCtl)) {
        Invoke-Npm 'install' '--prefix' $postgresInstall '--no-save' '--no-package-lock' '--no-audit' '--no-fund' '@embedded-postgres/windows-x64@16.16.0-beta.19'
    }

    $envFile = Join-Path $web '.env.local'
    if (-not (Test-Path -LiteralPath $envFile)) {
        if (Test-Path -LiteralPath (Join-Path $pgData 'PG_VERSION')) {
            throw 'Restore apps/web/.env.local for the existing local PostgreSQL data before starting TitanOS.'
        }
        $password = New-RandomHex
        $fernetKey = [Convert]::ToBase64String((New-RandomBytes)).Replace('+', '-').Replace('/', '_')
        $envLines = @(
            "DATABASE_URL=postgresql://titan:${password}@127.0.0.1:55432/postgres?sslmode=disable"
            "JWT_SECRET=$(New-RandomHex)"
            "FERNET_KEY=$fernetKey"
            'NEXT_PUBLIC_APP_URL=http://127.0.0.1:3000'
            'ENABLE_EXTERNAL_SCHEDULER=false'
        )
        $stream = [IO.File]::Open($envFile, [IO.FileMode]::CreateNew)
        try {
            $writer = [IO.StreamWriter]::new($stream)
            try { $writer.WriteLine(($envLines -join "`n")) } finally { $writer.Dispose() }
        } finally { $stream.Dispose() }
    }

    # Require the isolated database configuration before we run migrations.
    $dbLines = @(Get-Content -LiteralPath $envFile | Where-Object { $_ -match '^\s*(export\s+)?DATABASE_URL\s*=' })
    if ($dbLines.Count -ne 1 -or $dbLines[0] -cnotmatch '^DATABASE_URL=(postgresql://titan:([a-f0-9]{64})@127\.0\.0\.1:55432/postgres)(\?sslmode=disable)?$') {
        throw 'apps/web/.env.local does not use the host local database. Back up the file securely, then rerun to generate local settings.'
    }
    $env:DATABASE_URL = $Matches[1] + '?sslmode=disable'
    $env:DIRECT_URL = $env:DATABASE_URL
    $password = $Matches[2]
    $env:NEXT_PUBLIC_APP_URL = 'http://127.0.0.1:3000'
    $env:ENABLE_EXTERNAL_SCHEDULER = 'false'
    if (-not $env:SOCIAL_LOCAL_MEDIA_DIR) {
        $env:SOCIAL_LOCAL_MEDIA_DIR = Join-Path $runtime 'social-media'
    }
    $rosterFile = Join-Path $runtime 'social-roster.json'
    if (Test-Path -LiteralPath $rosterFile) {
        if (-not $env:SOCIAL_BOOTSTRAP_ROSTER_FILE) { $env:SOCIAL_BOOTSTRAP_ROSTER_FILE = $rosterFile }
        if (-not $env:SOCIAL_PUBLISH_ENABLED) { $env:SOCIAL_PUBLISH_ENABLED = 'true' }
        if (-not $env:NEXT_PUBLIC_SOCIAL_PUBLISH_ENABLED) { $env:NEXT_PUBLIC_SOCIAL_PUBLISH_ENABLED = 'true' }
    }

    Push-Location -LiteralPath $web
    try {
        $sha256 = [Security.Cryptography.SHA256]::Create()
        try {
            $lockBytes = [IO.File]::ReadAllBytes((Join-Path $web 'package-lock.json'))
            $lockHash = [BitConverter]::ToString($sha256.ComputeHash($lockBytes)).Replace('-', '')
        } finally {
            $sha256.Dispose()
        }
        $stamp = 'node_modules\.titanos-local-install'
        $expected = "$version $lockHash"
        if (-not (Test-Path -LiteralPath $stamp) -or (Get-Content -LiteralPath $stamp -Raw).Trim() -ne $expected) {
            Invoke-Npm 'ci' '--prefer-offline' '--no-audit' '--no-fund'
            Set-Content -LiteralPath $stamp -Value $expected -Encoding Ascii
        }
        $pgLog = Join-Path $runtime 'postgres.log'
        if (-not (Test-Path -LiteralPath (Join-Path $pgData 'PG_VERSION'))) {
            $passwordFile = Join-Path $runtime ("initdb-" + [guid]::NewGuid() + ".tmp")
            try {
                [IO.File]::WriteAllText($passwordFile, $password)
                Invoke-Checked (Join-Path $postgresBin 'initdb.exe') @('-D', $pgData, '-U', 'titan', '--auth=scram-sha-256', '--encoding=UTF8', '--locale=C', "--pwfile=$passwordFile")
            } finally {
                Remove-Item -LiteralPath $passwordFile -ErrorAction SilentlyContinue
            }
        }
        $startDatabase = $false
        try {
            & $pgCtl status -D $pgData | Out-Null
            if ($LASTEXITCODE -ne 0) {
                Invoke-Checked $pgCtl @('start', '-D', $pgData, '-l', $pgLog, '-w', '-t', '45', '-o', '-h 127.0.0.1 -p 55432')
                $startDatabase = $true
            }
            Invoke-Checked $node @('--env-file=.env.local', 'node_modules/prisma/build/index.js', 'generate')
            Invoke-Checked $node @('--env-file=.env.local', 'node_modules/prisma/build/index.js', 'migrate', 'deploy')
            Write-Host 'Open http://127.0.0.1:3000 after Next.js reports Ready. Press Ctrl+C to stop the app.'
            Invoke-Checked $node @('node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '--port', '3000')
        } finally {
            if ($startDatabase -and (Test-Path -LiteralPath (Join-Path $pgData 'postmaster.pid'))) {
                & $pgCtl stop -D $pgData -m fast -w -t 30
            }
        }
    } finally {
        Pop-Location
    }
} catch {
    Write-Error -ErrorAction Continue $_.Exception.Message
    exit 1
}
