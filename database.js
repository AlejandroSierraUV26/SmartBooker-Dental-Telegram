const sqlite3 = require("sqlite3").verbose();
const db = new sqlite3.Database("smartbooker.db");

// 1. Ejecutar la creación de tablas de forma serial
db.serialize(() => {
    // 1. Crear la tabla de citas
    db.run(`
        CREATE TABLE IF NOT EXISTS citas (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            nombre TEXT,
            fecha TEXT,
            hora TEXT,
            servicio TEXT,
            estado TEXT DEFAULT 'CONFIRMADA'
        )
    `, (err) => {
        if (err) console.error("Error creando tabla citas:", err);
    });

    // 2. Crear la tabla de clients (Crucial para el formulario)
    db.run(`
        CREATE TABLE IF NOT EXISTS clients (
            chatId TEXT PRIMARY KEY NOT NULL,
            clientName TEXT,
            clientPhone TEXT,
            createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `, (err) => {
        if (err) console.error("Error creando tabla clients:", err);
        else console.log("Tablas inicializadas correctamente (citas y clients).");
    });
});

module.exports = db;  