#!/bin/sh
# Täglicher Dump der Datenbank ttr (Owner Rolle) ins Volume /backups.
# Aufbewahrung: 7 tägliche und 4 wöchentliche Dumps. Läuft als Dauerprozess im Dienst `backup`.
#
# Einstellungen (Umgebung): BACKUP_DIR (Standard /backups), BACKUP_CHECK_SECONDS (Standard 3600),
# BACKUP_KEEP_DAILY (7), BACKUP_KEEP_WEEKLY (4). Verbindung über PGHOST, PGUSER, PGPASSWORD, PGDATABASE.
set -eu

DIR="${BACKUP_DIR:-/backups}"
CHECK="${BACKUP_CHECK_SECONDS:-3600}"
KEEP_DAILY="${BACKUP_KEEP_DAILY:-7}"
KEEP_WEEKLY="${BACKUP_KEEP_WEEKLY:-4}"

# Dumps enthalten Passwort Hashes: nur der Besitzer darf sie lesen.
umask 077
mkdir -p "$DIR"

# Behält die neuesten $2 Dateien zu Muster $1 und löscht den Rest.
prune() {
    ls -1t "$DIR"/$1 2>/dev/null | tail -n +"$(($2 + 1))" | while read -r old; do
        rm -f -- "$old"
    done
}

dump_once() {
    today="$(date +%Y%m%d)"
    daily="$DIR/daily-$today.dump"

    if [ -s "$daily" ]; then
        return 0
    fi

    # Erst in eine Temp Datei schreiben: Ein Abbruch hinterlässt keinen halben Dump unter dem echten Namen.
    tmp="$DIR/.tmp-$today.dump"

    echo "Backup: pg_dump nach $daily"

    if ! pg_dump --format=custom --schema=ttr --file="$tmp"; then
        rm -f -- "$tmp"
        echo "Backup FEHLGESCHLAGEN, nächster Versuch in ${CHECK} s" >&2
        return 1
    fi

    mv -- "$tmp" "$daily"

    # Sonntags zusätzlich als Wochen Dump.
    if [ "$(date +%u)" = "7" ]; then
        cp -- "$daily" "$DIR/weekly-$today.dump"
    fi

    prune "daily-*.dump" "$KEEP_DAILY"
    prune "weekly-*.dump" "$KEEP_WEEKLY"

    echo "Backup fertig: $(ls -1 "$DIR" | wc -l) Dateien in $DIR"
}

# Bei SIGTERM sofort beenden (sleep läuft im Hintergrund, sonst wartet Docker die ganze Pause ab).
trap 'echo "Backup Dienst beendet"; exit 0' TERM INT

while :; do
    dump_once || true
    sleep "$CHECK" &
    wait $!
done
