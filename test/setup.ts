// The tests run with PGlite, a real connection is never opened. The value only prevents the startup abort
// caused by missing configuration.
process.env.DATABASE_URL ??= "postgres://test:test@127.0.0.1:1/test";
