
# Database Backup Configuration

$ContainerName = "rag-postgres"
$DatabaseName = "rag_db"
$DatabaseUser = "rag_user"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$BackupDirectory = Join-Path $ProjectRoot "backups"

# Create backup directory if it does not exist
New-Item -ItemType Directory -Force -Path $BackupDirectory | Out-Null

# Generate timestamp
$Timestamp = Get-Date -Format "yyyy-MM-dd_HH-mm-ss"

$BackupFile = "rag_db_$Timestamp.dump"
$BackupPath = Join-Path $BackupDirectory $BackupFile
$ContainerBackupPath = "/tmp/$BackupFile"

try {
    Write-Host "Starting database backup..."

    # Create PostgreSQL backup inside Docker container
    docker exec $ContainerName pg_dump `
        -U $DatabaseUser `
        -d $DatabaseName `
        -Fc `
        -f $ContainerBackupPath

    if ($LASTEXITCODE -ne 0) {
        throw "Database dump failed."
    }

    # Copy backup from container to local machine
    docker cp "${ContainerName}:$ContainerBackupPath" $BackupPath

    if ($LASTEXITCODE -ne 0) {
        throw "Backup copy failed."
    }

    # Verify backup archive
    docker exec $ContainerName pg_restore --list $ContainerBackupPath | Out-Null

    if ($LASTEXITCODE -ne 0) {
        throw "Backup verification failed."
    }
# Delete automated backups older than 7 days
$RetentionDays = 7
$CutoffDate = (Get-Date).AddDays(-$RetentionDays)

Get-ChildItem -Path $BackupDirectory -Filter "rag_db_*.dump" |
    Where-Object {
        $_.Name -match '^rag_db_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.dump$' -and
        $_.LastWriteTime -lt $CutoffDate
    } |
    Remove-Item -Force
    Write-Host "Backup completed successfully!"
    Write-Host "Backup file: $BackupPath"
}
catch {
    Write-Error "Backup failed: $_"
    exit 1
}
finally {
    # Remove temporary backup from container
    docker exec $ContainerName rm -f $ContainerBackupPath | Out-Null
}
