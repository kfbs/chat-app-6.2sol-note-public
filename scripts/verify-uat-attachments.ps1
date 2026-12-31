[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string]$ReceivedDir,

    [hashtable]$SavedNames = @{}
)

$expected = @(
    @{ Name = 'uat-image.png'; Bytes = 417; SHA256 = '6129cf5e07c41c58029efae2462154fcbec2a3a2c826c2a33cddb5b0504fa28b' }
    @{ Name = 'uat-silent.wav'; Bytes = 16044; SHA256 = '56d4af65701c26df20bd4021eda95b6e830348ce3a746086079fe89285548dc9' }
    @{ Name = 'uat-binary.bin'; Bytes = 262144; SHA256 = '5c34f691e37751b6f44d1c66b20fe7e3dc65f70530d6c58535aa58a5e7b1613c' }
)

$directory = Get-Item -LiteralPath $ReceivedDir -ErrorAction Stop
if ($directory -isnot [System.IO.DirectoryInfo]) {
    throw 'ReceivedDir must be a filesystem directory.'
}

$results = foreach ($reference in $expected) {
    $savedName = $reference.Name
    if ($SavedNames.ContainsKey($savedName)) {
        $savedName = [string]$SavedNames[$savedName]
    }
    if (-not $savedName -or $savedName -in '.', '..' -or $savedName -ne [IO.Path]::GetFileName($savedName)) {
        throw 'SavedNames values must be individual filenames.'
    }

    $path = Join-Path $directory.FullName $savedName
    $file = Get-Item -LiteralPath $path -ErrorAction SilentlyContinue
    $bytes = $null
    $hash = $null
    if ($file -is [System.IO.FileInfo]) {
        $savedName = $file.Name
        $bytes = $file.Length
        $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
    }

    [pscustomobject]@{
        ExpectedName = $reference.Name
        SavedName = $savedName
        Bytes = $bytes
        SHA256 = $hash
        Found = $null -ne $hash
        NameMatches = $null -ne $hash -and $savedName -ceq $reference.Name
        ContentMatches = $bytes -eq $reference.Bytes -and $hash -eq $reference.SHA256
    }
}

$results
if ($results | Where-Object { -not $_.NameMatches -or -not $_.ContentMatches }) {
    throw 'One or more attachments are missing or differ from the UAT kit. See the results above.'
}
