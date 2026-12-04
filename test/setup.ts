// Die Tests laufen mit PGlite, es wird nie eine echte Verbindung aufgebaut. Der Wert verhindert nur den Abbruch
// durch fehlende Konfiguration.
process.env.DATABASE_URL ??= "postgres://test:test@127.0.0.1:1/test";
